import React, { useState } from 'react';
import { CheckCircle2, Cpu, KeyRound, ShieldAlert, AlertTriangle, Loader2, Volume2 } from 'lucide-react';
import type { Incident, Severity } from '../types';
import type { UiStrings } from '../i18n/strings';
import { formatClockMs, formatNumber } from '../utils/format';
import { speakWithSarvamTts } from '../utils/audio';

interface InvestigationViewProps {
  ui: UiStrings;
  targetLanguage: string;
  incidents: Incident[];
  selectedIncidentId: string | null;
  severityFilter: Severity | 'ALL';
  openOnly: boolean;
  sarvamConfiguredOnServer: boolean;
  onSelectIncident: (id: string) => void;
  onSeverityFilterChange: (sev: Severity | 'ALL') => void;
  onToggleOpenOnly: () => void;
  onMarkInvestigated: (id: string, investigated: boolean) => Promise<void>;
  onExplainThreat: (id: string, customApiKey?: string) => Promise<void>;
}

const SEVERITIES: Array<Severity | 'ALL'> = ['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

export const InvestigationView: React.FC<InvestigationViewProps> = ({
  ui,
  targetLanguage,
  incidents,
  selectedIncidentId,
  severityFilter,
  openOnly,
  sarvamConfiguredOnServer,
  onSelectIncident,
  onSeverityFilterChange,
  onToggleOpenOnly,
  onMarkInvestigated,
  onExplainThreat,
}) => {
  const [explainingId, setExplainingId] = useState<string | null>(null);
  const [explainError, setExplainError] = useState<string | null>(null);
  const [investigatePendingId, setInvestigatePendingId] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [customKey, setCustomKey] = useState('');

  const filteredIncidents = incidents.filter((inc) => {
    if (severityFilter !== 'ALL' && inc.severity !== severityFilter) return false;
    if (openOnly && inc.investigated) return false;
    return true;
  });

  const selected =
    filteredIncidents.find((i) => i.id === selectedIncidentId) ||
    incidents.find((i) => i.id === selectedIncidentId) ||
    filteredIncidents[0] ||
    null;

  const handleExplain = async (incidentId: string) => {
    setExplainError(null);
    setExplainingId(incidentId);
    try {
      await onExplainThreat(incidentId, customKey.trim() || undefined);
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : 'Failed to explain threat');
    } finally {
      setExplainingId(null);
    }
  };

  const handleInvestigate = async (inc: Incident) => {
    setInvestigatePendingId(inc.id);
    try {
      await onMarkInvestigated(inc.id, !inc.investigated);
    } finally {
      setInvestigatePendingId(null);
    }
  };

  const handleSpeakExplanation = async (inc: Incident) => {
    if (!inc.explanation) return;
    setSpeaking(true);
    try {
      await speakWithSarvamTts(
        `${inc.explanation.headline}. ${inc.explanation.mechanism} ${inc.explanation.vehicleImpact}`,
        targetLanguage,
        customKey.trim() || undefined
      );
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : 'TTS playback failed');
    } finally {
      setSpeaking(false);
    }
  };

  return (
    <section className="instrument-section" aria-label="Investigation View">
      <div className="section-header">
        <div className="section-title-group">
          <h2 className="section-title">{ui.investigationTitle}</h2>
          <span className="section-meta">
            {filteredIncidents.length} of {incidents.length}
          </span>
        </div>

        <div className="filter-bar">
          {SEVERITIES.map((sev) => {
            const active = severityFilter === sev;
            return (
              <button
                key={sev}
                type="button"
                className={`filter-pill mono ${active ? (sev === 'ALL' ? 'active' : 'active-threat') : ''}`}
                onClick={() => onSeverityFilterChange(sev)}
              >
                {sev}
              </button>
            );
          })}
          <button
            type="button"
            className={`filter-pill ${openOnly ? 'active' : ''}`}
            onClick={onToggleOpenOnly}
          >
            {ui.openOnly}
          </button>
          <button
            type="button"
            className="filter-pill"
            onClick={() => setShowKeyInput((v) => !v)}
            title="Optional Sarvam AI API Key"
          >
            <KeyRound size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />
            Sarvam Key
          </button>
        </div>
      </div>

      {showKeyInput && (
        <div
          style={{
            padding: '10px 20px',
            background: 'var(--bg-surface)',
            borderBottom: '1px solid var(--border-hairline)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '10px',
            fontSize: '12px',
          }}
        >
          <span style={{ color: 'var(--text-secondary)' }}>
            {sarvamConfiguredOnServer
              ? 'Server SARVAM_API_KEY is active. Optional override:'
              : 'No server SARVAM_API_KEY set (Built-in Fallback active). Optional session key:'}
          </span>
          <input
            type="password"
            value={customKey}
            onChange={(e) => setCustomKey(e.target.value)}
            placeholder="sk_... (kept in session memory only)"
            className="target-select"
            style={{ maxWidth: '280px' }}
          />
        </div>
      )}

      {incidents.length === 0 ? (
        <div className="surface-card inline-empty">
          <ShieldAlert size={22} color="var(--cyan)" />
          <div className="state-title">{ui.noIntrusionsTitle}</div>
          <div className="state-desc">{ui.noIntrusionsDesc}</div>
        </div>
      ) : filteredIncidents.length === 0 ? (
        <div className="surface-card inline-empty">
          <div className="state-title">{ui.noMatchingTitle}</div>
          <div className="state-desc">
            No incidents match severity filter <strong>{severityFilter}</strong>
            {openOnly ? ' with Open Only enabled' : ''}.
          </div>
          <button
            type="button"
            className="btn btn-cyan"
            onClick={() => {
              onSeverityFilterChange('ALL');
              if (openOnly) onToggleOpenOnly();
            }}
          >
            {ui.resetFilters}
          </button>
        </div>
      ) : (
        <div className="surface-card investigation-grid">
          {/* Left: Incident List */}
          <div className="incident-list-pane" role="listbox" aria-label="Detected incidents">
            {filteredIncidents.map((inc) => {
              const isSelected = selected?.id === inc.id;
              return (
                <button
                  key={inc.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`incident-row ${isSelected ? 'selected' : ''} ${inc.investigated ? 'investigated' : ''}`}
                  onClick={() => {
                    setExplainError(null);
                    onSelectIncident(inc.id);
                  }}
                >
                  <div className="incident-row-top">
                    <span className="incident-row-title">{inc.title}</span>
                    <span className={`sev-tag ${inc.investigated ? 'investigated' : 'threat'}`}>
                      {inc.investigated ? 'INVESTIGATED' : inc.severity}
                    </span>
                  </div>
                  <div className="incident-row-meta mono">
                    <span>
                      {inc.id} · {inc.canId} · {inc.attackType}
                    </span>
                    <span>
                      ×{formatNumber(inc.hitCount)} · {formatClockMs(inc.lastSeen)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Forensic Evidence & Threat Explanation */}
          {selected && (
            <div className="forensic-pane">
              <div className="forensic-head">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {selected.id}
                    </span>
                    <span className={`sev-tag ${selected.investigated ? 'investigated' : 'threat'}`}>
                      {selected.severity}
                    </span>
                    {selected.investigated && (
                      <span className="sev-tag investigated">INVESTIGATED</span>
                    )}
                  </div>
                  <h3 style={{ margin: '6px 0 4px', fontSize: 16, fontWeight: 600 }}>
                    {selected.title}
                  </h3>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {selected.summary}
                  </div>
                </div>

                <div className="forensic-actions">
                  <button
                    type="button"
                    className={`btn ${selected.investigated ? 'btn-cyan' : ''}`}
                    disabled={investigatePendingId === selected.id}
                    onClick={() => handleInvestigate(selected)}
                  >
                    <CheckCircle2 size={14} />
                    {selected.investigated ? ui.investigatedReopen : ui.markInvestigated}
                  </button>
                  <button
                    type="button"
                    className="btn btn-cyan"
                    disabled={explainingId === selected.id}
                    onClick={() => handleExplain(selected.id)}
                  >
                    {explainingId === selected.id ? (
                      <>
                        <Loader2 size={14} className="spin" /> Analyzing...
                      </>
                    ) : (
                      <>
                        <Cpu size={14} /> {ui.explainThreat}
                      </>
                    )}
                  </button>
                  {selected.explanation && (
                    <button
                      type="button"
                      className="btn"
                      disabled={speaking}
                      onClick={() => handleSpeakExplanation(selected)}
                    >
                      <Volume2 size={14} /> {speaking ? ui.speaking : ui.speakBrief}
                    </button>
                  )}
                </div>
              </div>

              <div className="forensic-metrics mono">
                <div>
                  <div className="f-metric-label">{ui.hitCount}</div>
                  <div
                    className="f-metric-val"
                    style={{ color: selected.investigated ? 'var(--text-primary)' : 'var(--red)' }}
                  >
                    {formatNumber(selected.hitCount)} frames
                  </div>
                </div>
                <div>
                  <div className="f-metric-label">{ui.firstSeen}</div>
                  <div className="f-metric-val">{formatClockMs(selected.firstSeen)}</div>
                </div>
                <div>
                  <div className="f-metric-label">{ui.lastSeen}</div>
                  <div className="f-metric-val">{formatClockMs(selected.lastSeen)}</div>
                </div>
                <div>
                  <div className="f-metric-label">{ui.peakNominal}</div>
                  <div className="f-metric-val">
                    {selected.peakFreqHz} / {selected.nominalFreqHz || 0} Hz
                  </div>
                </div>
              </div>

              {/* Evidence Bytes */}
              <div className="evidence-block">
                <div className="byte-row-wrap">
                  <div className="byte-row-label mono">
                    <span>{ui.evidenceBytesLabel} ({selected.canId} · {selected.ecuName})</span>
                    <span>{ui.anomalousBytesHint}</span>
                  </div>
                  <div className="byte-grid">
                    {selected.evidenceBytes.map((hex, idx) => {
                      const isChanged = selected.changedByteIndices.includes(idx);
                      return (
                        <div key={idx} className={`byte-cell ${isChanged ? 'changed' : ''}`}>
                          <span className="byte-idx">B{idx}</span>
                          <span>{hex}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {selected.baselineBytes && (
                  <div className="byte-row-wrap" style={{ marginTop: 4 }}>
                    <div className="byte-row-label mono">
                      <span>{ui.cleanBaselineLabel}</span>
                    </div>
                    <div className="byte-grid">
                      {selected.baselineBytes.map((hex, idx) => (
                        <div key={idx} className="byte-cell baseline">
                          <span className="byte-idx">B{idx}</span>
                          <span>{hex}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selected.byteAnnotations.length > 0 && (
                  <ul className="annotations-list" style={{ marginTop: 4 }}>
                    {selected.byteAnnotations.map((note, idx) => (
                      <li key={idx} className="annotation-chip">
                        {note}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Sarvam AI Explanation Panel */}
              {explainingId === selected.id && (
                <div className="explain-panel">
                  <div className="explain-header">
                    <span className="mono" style={{ fontSize: 12, color: 'var(--cyan)' }}>
                      Running forensic analysis via Sarvam AI...
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    Sending live evidence bytes, timing delta, and baseline diff for {selected.id}.
                  </div>
                </div>
              )}

              {explainError && (
                <div className="error-banner" style={{ borderRadius: 4 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AlertTriangle size={15} /> {explainError}
                  </span>
                  <button
                    type="button"
                    className="btn btn-threat"
                    onClick={() => handleExplain(selected.id)}
                  >
                    Retry
                  </button>
                </div>
              )}

              {explainingId !== selected.id && selected.explanation && (
                <div className="explain-panel">
                  <div className="explain-header">
                    <strong style={{ fontSize: 13 }}>{selected.explanation.headline}</strong>
                    <span
                      className={`source-badge ${
                        selected.explanation.source === 'sarvam-ai' ? 'sarvam' : 'fallback'
                      }`}
                    >
                      {selected.explanation.source === 'sarvam-ai'
                        ? `Sarvam AI · ${selected.explanation.model}`
                        : `Built-in Fallback · ${selected.explanation.model}`}
                    </span>
                  </div>

                  {selected.explanation.fallbackReason && (
                    <div className="fallback-notice mono">
                      Fallback active: {selected.explanation.fallbackReason}
                    </div>
                  )}

                  <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                    <strong style={{ color: 'var(--text-secondary)' }}>{ui.mechanism}: </strong>
                    {selected.explanation.mechanism}
                  </div>

                  <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                    <strong style={{ color: 'var(--text-secondary)' }}>{ui.vehicleImpact}: </strong>
                    {selected.explanation.vehicleImpact}
                  </div>

                  <div className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    {selected.explanation.evidenceSummary}
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {ui.containment}
                    </div>
                    <ul className="remediation-list">
                      {selected.explanation.remediation.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {explainingId !== selected.id && !selected.explanation && !explainError && (
                <div
                  className="explain-panel"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {ui.explainPrompt}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
