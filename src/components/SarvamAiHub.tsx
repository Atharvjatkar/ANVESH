import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Loader2,
  Mic,
  Send,
  ShieldCheck,
  Square,
  Volume2,
  Zap,
} from 'lucide-react';
import type {
  BusPostureAnalysis,
  CopilotMessage,
  CopilotSuggestedCommand,
} from '../types';
import type { UiStrings } from '../i18n/strings';
import { blobToBase64, speakWithSarvamTts } from '../utils/audio';

interface SarvamAiHubProps {
  ui: UiStrings;
  targetLanguage: string;
  busAnalysis: BusPostureAnalysis | null;
  busAnalyzing: boolean;
  busAnalysisError: string | null;
  onAnalyzeBus: () => Promise<void>;
  onExecuteCommand: (cmd: CopilotSuggestedCommand) => Promise<void>;
}

const QUICK_PROMPTS = [
  'Summarize active threats on the CAN bus',
  'Are steering (0x0C0) or braking (0x1A0/0x220) affected?',
  'Which incident has the highest risk and why?',
];

export const SarvamAiHub: React.FC<SarvamAiHubProps> = ({
  ui,
  targetLanguage,
  busAnalysis,
  busAnalyzing,
  busAnalysisError,
  onAnalyzeBus,
  onExecuteCommand,
}) => {
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [chatPending, setChatPending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [ttsNotice, setTtsNotice] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const sendCopilotQuery = async (text: string) => {
    const clean = text.trim();
    if (!clean || chatPending) return;

    setChatError(null);
    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: clean,
      ts: Date.now(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInputText('');
    setChatPending(true);

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: clean,
          history: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          targetLanguage,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Chat failed (${res.status})`);
      }

      const assistantMsg: CopilotMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        source: data.source,
        model: data.model,
        fallbackReason: data.fallbackReason || null,
        suggestedCommand: data.suggestedCommand || null,
        ts: Date.now(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Copilot query failed');
    } finally {
      setChatPending(false);
    }
  };

  const toggleVoiceRecording = async () => {
    setChatError(null);
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setChatError('Browser microphone API is unavailable in this context.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size < 200) return;

        setTranscribing(true);
        try {
          const audioBase64 = await blobToBase64(blob);
          const res = await fetch('/api/ai/stt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              audioBase64,
              mimeType,
              mode: 'transcribe',
              languageCode: targetLanguage === 'en-IN' ? 'auto' : targetLanguage,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || `STT failed (${res.status})`);
          }
          if (data.transcript) {
            await sendCopilotQuery(data.transcript);
          } else {
            setChatError(
              data.fallbackReason || 'No speech detected in audio clip. Try speaking closer to the mic.'
            );
          }
        } catch (err) {
          setChatError(err instanceof Error ? err.message : 'Speech-to-Text failed');
        } finally {
          setTranscribing(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      setChatError(
        err instanceof Error ? `Mic permission/error: ${err.message}` : 'Could not access microphone'
      );
    }
  };

  const handleSpeak = async (id: string, text: string) => {
    setSpeakingId(id);
    setTtsNotice(null);
    try {
      const result = await speakWithSarvamTts(text, targetLanguage);
      if (result.fallbackReason) {
        setTtsNotice(`TTS fallback: ${result.fallbackReason}`);
      }
    } catch (err) {
      setTtsNotice(err instanceof Error ? err.message : 'Speech synthesis failed');
    } finally {
      setSpeakingId(null);
    }
  };

  const isThreatPosture =
    busAnalysis &&
    (busAnalysis.riskLevel === 'CRITICAL' ||
      busAnalysis.riskLevel === 'ELEVATED' ||
      busAnalysis.riskLevel === 'MODERATE');

  return (
    <section className="instrument-section" aria-label="Sarvam AI Command and Analysis">
      <div className="section-header">
        <div className="section-title-group">
          <h2 className="section-title">{ui.aiHubTitle}</h2>
          <span className="section-meta">{ui.aiHubMeta}</span>
        </div>
        {ttsNotice && (
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {ttsNotice}
          </span>
        )}
      </div>

      <div className="ai-hub-grid">
        {/* Left: Full-Bus AI Security Posture (sarvam-105b) */}
        <div className="ai-pane">
          <div className="ai-pane-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={16} color="var(--cyan)" />
              <strong style={{ fontSize: 13 }}>Full-Bus AI Threat Posture</strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {busAnalysis && (
                <button
                  type="button"
                  className="btn"
                  disabled={speakingId === 'bus-posture'}
                  onClick={() =>
                    handleSpeak(
                      'bus-posture',
                      `${busAnalysis.executiveSummary} ${busAnalysis.attackChainCorrelation}`
                    )
                  }
                >
                  <Volume2 size={13} />
                  {speakingId === 'bus-posture' ? ui.speaking : ui.speakBrief}
                </button>
              )}
              <button
                type="button"
                className="btn btn-cyan"
                disabled={busAnalyzing}
                onClick={onAnalyzeBus}
              >
                {busAnalyzing ? (
                  <>
                    <Loader2 size={13} className="spin" /> {ui.analyzingBus}
                  </>
                ) : (
                  <>
                    <Zap size={13} /> {ui.analyzeBusBtn}
                  </>
                )}
              </button>
            </div>
          </div>

          {busAnalysisError && (
            <div className="error-banner" style={{ borderRadius: 4 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={14} /> {busAnalysisError}
              </span>
            </div>
          )}

          {!busAnalysis && !busAnalyzing && (
            <div className="explain-panel">
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {ui.busPostureEmpty}
              </div>
            </div>
          )}

          {busAnalysis && (
            <div className="explain-panel">
              <div className="explain-header">
                <span className={`sev-tag ${isThreatPosture ? 'threat' : 'investigated'}`}>
                  RISK: {busAnalysis.riskLevel}
                </span>
                <span
                  className={`source-badge ${
                    busAnalysis.source === 'sarvam-ai' ? 'sarvam' : 'fallback'
                  }`}
                >
                  {busAnalysis.source === 'sarvam-ai'
                    ? `Sarvam AI · ${busAnalysis.model}`
                    : `Built-in Fallback · ${busAnalysis.model}`}
                </span>
              </div>

              {busAnalysis.fallbackReason && (
                <div className="fallback-notice mono">{busAnalysis.fallbackReason}</div>
              )}

              <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                {busAnalysis.executiveSummary}
              </div>

              {busAnalysis.attackChainCorrelation && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>Correlation: </strong>
                  {busAnalysis.attackChainCorrelation}
                </div>
              )}

              {busAnalysis.subsystemImpact.length > 0 && (
                <div className="subsystem-grid">
                  {busAnalysis.subsystemImpact.map((sub, idx) => (
                    <div
                      key={idx}
                      className={`subsystem-item ${
                        sub.status === 'COMPROMISED' ? 'compromised' : ''
                      }`}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                        }}
                      >
                        <span className="mono" style={{ fontSize: 11, fontWeight: 600 }}>
                          {sub.subsystem}
                        </span>
                        <span
                          className="mono"
                          style={{
                            fontSize: 10,
                            color: sub.status === 'COMPROMISED' ? 'var(--red)' : 'var(--cyan)',
                          }}
                        >
                          {sub.status}
                        </span>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {sub.detail}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {busAnalysis.priorityActions.length > 0 && (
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
                    {busAnalysis.priorityActions.map((act, i) => (
                      <li key={i}>{act}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: AI Security Copilot & Voice Console (sarvam-105b-conversations + saaras STT + bulbul TTS) */}
        <div className="ai-pane">
          <div className="ai-pane-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={16} color="var(--cyan)" />
              <strong style={{ fontSize: 13 }}>{ui.copilotTitle}</strong>
            </div>
            <button
              type="button"
              className={`btn ${recording ? 'btn-threat' : 'btn-cyan'}`}
              disabled={transcribing || chatPending}
              onClick={toggleVoiceRecording}
            >
              {transcribing ? (
                <>
                  <Loader2 size={13} className="spin" /> {ui.transcribing}
                </>
              ) : recording ? (
                <>
                  <Square size={12} /> {ui.voiceCmdStop}
                </>
              ) : (
                <>
                  <Mic size={13} /> {ui.voiceCmdStart}
                </>
              )}
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                className="filter-pill"
                disabled={chatPending}
                onClick={() => sendCopilotQuery(q)}
              >
                {q}
              </button>
            ))}
          </div>

          <div className="copilot-log" aria-live="polite">
            {messages.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--text-muted)', margin: 'auto 0' }}>
                Ask ANVESH Copilot via text or voice (Saaras STT + Sarvam 105B Conversations). All replies stay grounded in live CAN frames and incidents.
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className={`chat-msg ${m.role}`}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      {m.role === 'user' ? 'ANALYST' : `ANVESH · ${m.model || 'sarvam-105b-conversations'}`}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {m.role === 'assistant' && m.source && (
                        <span
                          className={`source-badge ${m.source === 'sarvam-ai' ? 'sarvam' : 'fallback'}`}
                        >
                          {m.source === 'sarvam-ai' ? 'Sarvam AI' : 'Fallback'}
                        </span>
                      )}
                      {m.role === 'assistant' && (
                        <button
                          type="button"
                          className="filter-pill"
                          onClick={() => handleSpeak(m.id, m.content)}
                          title="Speak with Sarvam Bulbul TTS"
                        >
                          <Volume2 size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                          {speakingId === m.id ? ui.speaking : ui.listenBtn}
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
                  {m.suggestedCommand && (
                    <div style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn btn-cyan"
                        onClick={() => onExecuteCommand(m.suggestedCommand!)}
                      >
                        <Zap size={12} /> {ui.executeCmd}: {m.suggestedCommand.label}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
            {chatPending && (
              <div className="mono" style={{ fontSize: 11, color: 'var(--cyan)' }}>
                Querying Sarvam 105B Conversations...
              </div>
            )}
          </div>

          {chatError && (
            <div className="error-banner" style={{ borderRadius: 4 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={14} /> {chatError}
              </span>
            </div>
          )}

          <form
            className="chat-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              sendCopilotQuery(inputText);
            }}
          >
            <input
              type="text"
              className="chat-input"
              placeholder={ui.copilotPlaceholder}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              disabled={chatPending}
            />
            <button
              type="submit"
              className="btn btn-cyan"
              disabled={chatPending || !inputText.trim()}
            >
              <Send size={13} /> {ui.send}
            </button>
          </form>
        </div>
      </div>
    </section>
  );
};
