import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Languages,
  Loader2,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { BusAnalyzer } from './components/BusAnalyzer';
import { InvestigationView } from './components/InvestigationView';
import { AttackLab } from './components/AttackLab';
import { ActivityChart60s } from './components/ActivityChart60s';
import { LiveFrameTable } from './components/LiveFrameTable';
import { SarvamAiHub } from './components/SarvamAiHub';
import { BASE_UI_STRINGS, DEFAULT_LANGUAGES, type UiStrings } from './i18n/strings';
import { speakWithSarvamTts } from './utils/audio';
import type {
  ActivityBucket,
  AttackType,
  BusPostureAnalysis,
  CanFrame,
  CanLane,
  ConnectionState,
  CopilotSuggestedCommand,
  EngineStatus,
  Incident,
  LanguageOption,
  Severity,
  SnapshotPayload,
  TimelineFrame,
} from './types';
import { formatNumber } from './utils/format';

const EMPTY_STATUS: EngineStatus = {
  running: false,
  demoState: {
    active: false,
    stepIndex: 0,
    totalSteps: 5,
    stepLabel: '',
    completed: false,
  },
  activeAttacks: {
    FLOODING: null,
    ID_SPOOFING: null,
    REPLAY: null,
    ABNORMAL_INJECTION: null,
  },
  framesProcessed: 0,
  threatsDetected: 0,
  severityDistribution: {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
  },
};

export function App() {
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [sarvamConfiguredOnServer, setSarvamConfiguredOnServer] = useState(false);

  const [languages, setLanguages] = useState<LanguageOption[]>(DEFAULT_LANGUAGES);
  const [targetLanguage, setTargetLanguage] = useState<string>('en-IN');
  const [uiTranslations, setUiTranslations] = useState<Record<string, UiStrings>>({
    'en-IN': BASE_UI_STRINGS,
  });
  const [translatingUi, setTranslatingUi] = useState(false);
  const [translateNotice, setTranslateNotice] = useState<string | null>(null);
  const [voiceAlertsEnabled, setVoiceAlertsEnabled] = useState(false);

  const [status, setStatus] = useState<EngineStatus>(EMPTY_STATUS);
  const [lanes, setLanes] = useState<CanLane[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [recentFrames, setRecentFrames] = useState<CanFrame[]>([]);
  const [timelineFrames, setTimelineFrames] = useState<TimelineFrame[]>([]);
  const [activity60s, setActivity60s] = useState<ActivityBucket[]>([]);

  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<Severity | 'ALL'>('ALL');
  const [openOnly, setOpenOnly] = useState(false);
  const [streamGeneration, setStreamGeneration] = useState(0);

  const [busAnalysis, setBusAnalysis] = useState<BusPostureAnalysis | null>(null);
  const [busAnalyzing, setBusAnalyzing] = useState(false);
  const [busAnalysisError, setBusAnalysisError] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const spokenIncidentIdsRef = useRef<Set<string>>(new Set());
  const voiceAlertsRef = useRef(false);
  const targetLangRef = useRef('en-IN');

  useEffect(() => {
    voiceAlertsRef.current = voiceAlertsEnabled;
  }, [voiceAlertsEnabled]);

  useEffect(() => {
    targetLangRef.current = targetLanguage;
  }, [targetLanguage]);

  const ui: UiStrings = uiTranslations[targetLanguage] || BASE_UI_STRINGS;

  const applySnapshot = useCallback((snap: SnapshotPayload) => {
    setStatus(snap.status);
    setLanes(snap.lanes);
    setIncidents(snap.incidents);
    setRecentFrames(snap.recentFrames);
    setTimelineFrames(snap.timelineFrames);
    setActivity60s(snap.activity60s);
    if (snap.incidents.length === 0) {
      setSelectedIncidentId(null);
      spokenIncidentIdsRef.current.clear();
      setBusAnalysis(null);
    }
  }, []);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.sarvamConfigured === 'boolean') {
          setSarvamConfiguredOnServer(data.sarvamConfigured);
        }
        if (data && Array.isArray(data.languages)) {
          setLanguages(data.languages);
        }
      })
      .catch(() => {
        // Handled by stream connection state
      });
  }, []);

  useEffect(() => {
    setConnectionState('connecting');
    setConnectionError(null);

    const es = new EventSource('/api/stream');
    eventSourceRef.current = es;

    es.onopen = () => {
      setConnectionState('connected');
      setConnectionError(null);
    };

    es.onmessage = (msg) => {
      try {
        const event = JSON.parse(msg.data);
        setConnectionState('connected');
        setConnectionError(null);

        if (event.type === 'init' || event.type === 'reset') {
          applySnapshot(event.snapshot);
        } else if (event.type === 'status') {
          setStatus(event.status);
        } else if (event.type === 'incident_updated') {
          setIncidents((prev) =>
            prev.map((inc) => (inc.id === event.incident.id ? event.incident : inc))
          );
        } else if (event.type === 'frames') {
          setStatus(event.status);
          setLanes(event.lanes);
          setActivity60s(event.activity60s);

          const incoming: CanFrame[] = event.frames || [];
          if (incoming.length > 0) {
            setRecentFrames((prev) => {
              const reversed = [...incoming].reverse();
              return [...reversed, ...prev].slice(0, 80);
            });

            const tlAdd: TimelineFrame[] = incoming.map((f) => ({
              seq: f.seq,
              ts: f.ts,
              canId: f.canId,
              flagged: f.flagged,
              attackType: f.attackType,
              severity: f.severity,
              freqHz: f.freqHz,
              bytes: f.bytes,
              reason: f.reason,
            }));

            setTimelineFrames((prev) => {
              const cutoff = (event.serverTime || Date.now()) - 14000;
              const merged = [...prev, ...tlAdd];
              const pruned = merged.filter((item) => item.ts >= cutoff);
              return pruned.length > 2200 ? pruned.slice(pruned.length - 2200) : pruned;
            });
          }

          const updatedIncs: Incident[] = event.incidents || [];
          if (updatedIncs.length > 0) {
            // Optional voice alert for newly discovered incidents
            if (voiceAlertsRef.current) {
              for (const inc of updatedIncs) {
                if (!spokenIncidentIdsRef.current.has(inc.id)) {
                  spokenIncidentIdsRef.current.add(inc.id);
                  speakWithSarvamTts(
                    `Alert: ${inc.severity} ${inc.attackType.replace('_', ' ')} detected on CAN ID ${inc.canId}`,
                    targetLangRef.current
                  ).catch(() => {
                    // Ignore non-fatal audio alert failures
                  });
                  break;
                }
              }
            }

            setIncidents((prev) => {
              const map = new Map(prev.map((i) => [i.id, i]));
              for (const u of updatedIncs) {
                map.set(u.id, u);
              }
              return Array.from(map.values()).sort((a, b) => b.lastSeen - a.lastSeen);
            });
          }
        }
      } catch {
        // Ignore malformed frame
      }
    };

    es.onerror = () => {
      setConnectionState('error');
      setConnectionError('Telemetry stream disconnected from ANVESH CAN IDS backend.');
    };

    return () => {
      es.close();
      eventSourceRef.current = null;
    };
  }, [applySnapshot, streamGeneration]);

  // Auto-select newest uninvestigated incident when none selected
  useEffect(() => {
    if (!selectedIncidentId && incidents.length > 0) {
      setSelectedIncidentId(incidents[0].id);
    }
  }, [incidents, selectedIncidentId]);

  const handleLanguageChange = async (langCode: string) => {
    setTargetLanguage(langCode);
    setTranslateNotice(null);

    if (langCode === 'en-IN' || uiTranslations[langCode]) {
      return;
    }

    setTranslatingUi(true);
    try {
      const res = await fetch('/api/ai/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          texts: BASE_UI_STRINGS,
          sourceLanguage: 'en-IN',
          targetLanguage: langCode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Translate failed (${res.status})`);
      }
      if (data.translations) {
        setUiTranslations((prev) => ({
          ...prev,
          [langCode]: { ...BASE_UI_STRINGS, ...data.translations },
        }));
      }
      if (data.source === 'built-in-fallback' && data.fallbackReason) {
        setTranslateNotice(`Translation fallback: ${data.fallbackReason}`);
      }
    } catch (err) {
      setTranslateNotice(err instanceof Error ? err.message : 'Translation failed');
    } finally {
      setTranslatingUi(false);
    }
  };

  const postAction = async (url: string, body?: object) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  };

  const handleStartStop = async () => {
    try {
      await postAction(status.running ? '/api/control/stop' : '/api/control/start');
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'Control command failed');
    }
  };

  const handleGuidedDemo = async () => {
    try {
      setSeverityFilter('ALL');
      setOpenOnly(false);
      await postAction('/api/control/demo');
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'Failed to start guided demo');
    }
  };

  const handleReset = async () => {
    try {
      const data = await postAction('/api/control/reset');
      if (data.snapshot) applySnapshot(data.snapshot);
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'Reset failed');
    }
  };

  const handleTriggerAttack = async (attackType: AttackType, canId: string) => {
    await postAction('/api/attack', { attackType, canId, durationMs: 4500 });
  };

  const handleStopAttack = async (attackType: AttackType) => {
    await postAction('/api/attack', { action: 'stop', attackType });
  };

  const handleMarkInvestigated = async (id: string, investigated: boolean) => {
    const data = await postAction(`/api/incidents/${encodeURIComponent(id)}/investigate`, {
      investigated,
    });
    if (data.incident) {
      setIncidents((prev) => prev.map((i) => (i.id === id ? data.incident : i)));
    }
  };

  const handleExplainThreat = async (id: string, customApiKey?: string) => {
    const data = await postAction(`/api/incidents/${encodeURIComponent(id)}/explain`, {
      apiKey: customApiKey,
      targetLanguage,
    });
    if (data.explanation) {
      setIncidents((prev) =>
        prev.map((i) => (i.id === id ? { ...i, explanation: data.explanation } : i))
      );
    }
  };

  const handleAnalyzeBus = async () => {
    setBusAnalysisError(null);
    setBusAnalyzing(true);
    try {
      const data = await postAction('/api/ai/analyze-bus', { targetLanguage });
      if (data.analysis) {
        setBusAnalysis(data.analysis);
      }
    } catch (err) {
      setBusAnalysisError(err instanceof Error ? err.message : 'Full-bus AI analysis failed');
    } finally {
      setBusAnalyzing(false);
    }
  };

  const handleCopilotCommand = async (cmd: CopilotSuggestedCommand) => {
    switch (cmd.action) {
      case 'START_DEMO':
        await handleGuidedDemo();
        break;
      case 'START_BUS':
        await postAction('/api/control/start');
        break;
      case 'STOP_BUS':
        await postAction('/api/control/stop');
        break;
      case 'RESET_BUS':
        await handleReset();
        break;
      case 'INJECT_FLOODING':
        await handleTriggerAttack('FLOODING', '0x000');
        break;
      case 'INJECT_SPOOFING':
        await handleTriggerAttack('ID_SPOOFING', '0x110');
        break;
      case 'INJECT_REPLAY':
        await handleTriggerAttack('REPLAY', '0x220');
        break;
      case 'INJECT_ABNORMAL':
        await handleTriggerAttack('ABNORMAL_INJECTION', '0x7DF');
        break;
      case 'ANALYZE_BUS':
        await handleAnalyzeBus();
        break;
    }
  };

  const handleSelectCanId = (canId: string) => {
    const match = incidents.find((i) => i.canId === canId);
    if (match) {
      setSeverityFilter('ALL');
      setSelectedIncidentId(match.id);
    }
  };

  const currentFps = useMemo(() => {
    if (activity60s.length === 0) return 0;
    const latest = activity60s[activity60s.length - 1];
    return latest.normal + latest.threat;
  }, [activity60s]);

  const totalIncidents = incidents.length;
  const openIncidentsCount = incidents.filter((i) => !i.investigated).length;

  const sevTotal =
    status.severityDistribution.CRITICAL +
    status.severityDistribution.HIGH +
    status.severityDistribution.MEDIUM +
    status.severityDistribution.LOW;

  const statusLabel =
    connectionState === 'error'
      ? ui.statusFault
      : connectionState === 'connecting'
        ? ui.statusConnecting
        : status.running
          ? ui.statusLive
          : ui.statusStandby;

  return (
    <div className="app-shell">
      {/* Header */}
      <header className="top-bar">
        <div className="brand-group">
          <div className="brand-title-row">
            <Activity size={20} color="var(--cyan)" />
            <h1 className="brand-title">ANVESH</h1>
            <span className="brand-devanagari">अन्वेषण</span>
          </div>
          <span className="brand-tagline">{ui.tagline}</span>
        </div>

        <div className="controls-group">
          <label
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            title="Translate Website via Sarvam AI"
          >
            {translatingUi ? (
              <Loader2 size={14} className="spin" color="var(--cyan)" />
            ) : (
              <Languages size={14} color="var(--cyan)" />
            )}
            <select
              aria-label="Translate website language"
              className="lang-select"
              value={targetLanguage}
              disabled={translatingUi}
              onChange={(e) => handleLanguageChange(e.target.value)}
            >
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.nativeLabel} ({lang.label})
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className={`btn ${voiceAlertsEnabled ? 'btn-cyan' : 'btn-ghost'}`}
            onClick={() => setVoiceAlertsEnabled((v) => !v)}
            title="Toggle automatic Sarvam Bulbul TTS voice alerts on new threats"
          >
            {voiceAlertsEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
            {ui.voiceAlerts}
          </button>

          <button
            type="button"
            className={`btn ${status.running ? '' : 'btn-cyan'}`}
            onClick={handleStartStop}
            disabled={connectionState === 'error'}
          >
            {status.running ? (
              <>
                <Square size={13} /> {ui.stop}
              </>
            ) : (
              <>
                <Play size={13} /> {ui.start}
              </>
            )}
          </button>
          <button
            type="button"
            className="btn btn-cyan"
            onClick={handleGuidedDemo}
            disabled={connectionState === 'error'}
          >
            <Sparkles size={13} /> {ui.guidedDemo}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={handleReset}
            disabled={connectionState === 'error'}
          >
            <RotateCcw size={13} /> {ui.reset}
          </button>
        </div>
      </header>

      {(translatingUi || translateNotice) && (
        <div className="demo-banner">
          <span className="mono" style={{ color: 'var(--cyan)' }}>
            {translatingUi ? ui.translatingUi : translateNotice}
          </span>
          {translateNotice && !translatingUi && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setTranslateNotice(null)}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Connection Error Banner */}
      {connectionState === 'error' && connectionError && (
        <div className="error-banner" role="alert">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={15} /> {connectionError}
          </span>
          <button
            type="button"
            className="btn btn-threat"
            onClick={() => setStreamGeneration((g) => g + 1)}
          >
            Reconnect Stream
          </button>
        </div>
      )}

      {/* Guided Demo Banner */}
      {(status.demoState.active || status.demoState.completed) && (
        <div className="demo-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="mono" style={{ color: 'var(--cyan)', fontWeight: 600 }}>
              GUIDED DEMO [{status.demoState.stepIndex}/{status.demoState.totalSteps}]
            </span>
            <span>{status.demoState.stepLabel}</span>
          </div>
          <div className="demo-progress-track">
            <div
              className="demo-progress-fill"
              style={{
                width: `${(status.demoState.stepIndex / status.demoState.totalSteps) * 100}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Telemetry Rail */}
      <div className="telemetry-rail">
        <div className="rail-cell">
          <div className="rail-label">{ui.liveStatus}</div>
          <div className="status-pill mono">
            <span
              className={`pulse-dot ${
                connectionState === 'error' ? 'error' : status.running ? 'live' : ''
              }`}
            />
            <span
              style={{
                color:
                  connectionState === 'error'
                    ? 'var(--red)'
                    : status.running
                      ? 'var(--cyan)'
                      : 'var(--text-secondary)',
              }}
            >
              {statusLabel}
            </span>
          </div>
          <div className="rail-sub mono">
            {status.running ? `${currentFps} fps live · 500 kbps CAN` : ui.interfaceIdle}
          </div>
        </div>

        <div className="rail-cell">
          <div className="rail-label">{ui.framesProcessed}</div>
          <div className="rail-value mono">{formatNumber(status.framesProcessed)}</div>
          <div className="rail-sub mono">
            {lanes.length} {ui.monitoredIds}
          </div>
        </div>

        <div className="rail-cell">
          <div className="rail-label">{ui.threatsDetected}</div>
          <div className={`rail-value mono ${status.threatsDetected > 0 ? 'threat-active' : ''}`}>
            {formatNumber(status.threatsDetected)}
          </div>
          <div className="rail-sub mono">
            {openIncidentsCount} open · {totalIncidents - openIncidentsCount} investigated
          </div>
        </div>

        <div className="rail-cell">
          <div className="rail-label">
            <span>{ui.severityDistribution}</span>
            <span className="mono">{sevTotal} incidents</span>
          </div>
          <div className="sev-bar-track" aria-label="Incident severity distribution">
            {sevTotal > 0 ? (
              <>
                <div
                  className="sev-bar-seg"
                  style={{
                    width: `${(status.severityDistribution.CRITICAL / sevTotal) * 100}%`,
                    background: '#f43f5e',
                  }}
                />
                <div
                  className="sev-bar-seg"
                  style={{
                    width: `${(status.severityDistribution.HIGH / sevTotal) * 100}%`,
                    background: '#ef4444',
                  }}
                />
                <div
                  className="sev-bar-seg"
                  style={{
                    width: `${(status.severityDistribution.MEDIUM / sevTotal) * 100}%`,
                    background: '#b91c1c',
                  }}
                />
                <div
                  className="sev-bar-seg"
                  style={{
                    width: `${(status.severityDistribution.LOW / sevTotal) * 100}%`,
                    background: '#7f1d1d',
                  }}
                />
              </>
            ) : (
              <div className="sev-bar-seg" style={{ width: '100%', background: '#e5e7eb' }} />
            )}
          </div>
          <div className="sev-counts-row mono">
            {(
              [
                { sev: 'CRITICAL', color: '#f43f5e', label: 'CRIT' },
                { sev: 'HIGH', color: '#ef4444', label: 'HIGH' },
                { sev: 'MEDIUM', color: '#b91c1c', label: 'MED' },
                { sev: 'LOW', color: '#7f1d1d', label: 'LOW' },
              ] as const
            ).map((item) => (
              <button
                key={item.sev}
                type="button"
                className={`sev-chip mono ${severityFilter === item.sev ? 'active' : ''}`}
                onClick={() =>
                  setSeverityFilter((curr) => (curr === item.sev ? 'ALL' : item.sev))
                }
              >
                <span className="sev-dot" style={{ background: item.color }} />
                {item.label} {status.severityDistribution[item.sev]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 1. BUS ANALYZER */}
      <BusAnalyzer
        ui={ui}
        lanes={lanes}
        timelineFrames={timelineFrames}
        running={status.running}
        framesProcessed={status.framesProcessed}
        connectionState={connectionState}
        onStart={handleStartStop}
        onStartDemo={handleGuidedDemo}
        onSelectCanId={handleSelectCanId}
      />

      {/* 2. INVESTIGATION VIEW */}
      <InvestigationView
        ui={ui}
        targetLanguage={targetLanguage}
        incidents={incidents}
        selectedIncidentId={selectedIncidentId}
        severityFilter={severityFilter}
        openOnly={openOnly}
        sarvamConfiguredOnServer={sarvamConfiguredOnServer}
        onSelectIncident={setSelectedIncidentId}
        onSeverityFilterChange={setSeverityFilter}
        onToggleOpenOnly={() => setOpenOnly((v) => !v)}
        onMarkInvestigated={handleMarkInvestigated}
        onExplainThreat={handleExplainThreat}
      />

      {/* 3. ATTACK LAB */}
      <AttackLab
        ui={ui}
        activeAttacks={status.activeAttacks}
        onTriggerAttack={handleTriggerAttack}
        onStopAttack={handleStopAttack}
      />

      {/* 4 & 5. 60s ACTIVITY CHART + LIVE FRAME TABLE */}
      <div className="lower-grid">
        <ActivityChart60s ui={ui} buckets={activity60s} />
        <LiveFrameTable
          ui={ui}
          frames={recentFrames}
          onSelectFrame={(frame) => {
            if (frame.flagged) {
              handleSelectCanId(frame.canId);
            }
          }}
        />
      </div>

      {/* 6. SARVAM AI COMMAND & ANALYSIS HUB */}
      <SarvamAiHub
        ui={ui}
        targetLanguage={targetLanguage}
        busAnalysis={busAnalysis}
        busAnalyzing={busAnalyzing}
        busAnalysisError={busAnalysisError}
        onAnalyzeBus={handleAnalyzeBus}
        onExecuteCommand={handleCopilotCommand}
      />
    </div>
  );
}

export default App;
