/**
 * Sarvam AI Threat Explainer with Labelled Built-in Fallback
 *
 * Calls Sarvam AI Chat Completions v2 (`sarvam-105b`) when `SARVAM_API_KEY`
 * is present. If no key is configured or the upstream request fails/times out,
 * returns a deterministic forensic explanation clearly labelled as `built-in-fallback`.
 */

import { getLanguageName } from './sarvamSuite.mjs';

const SARVAM_ENDPOINT = 'https://api.sarvam.ai/v2/chat/completions';
const SARVAM_MODEL = 'sarvam-105b';

export function buildFallbackExplanation(incident, fallbackReason) {
  const bytesStr = incident.evidenceBytes.join(' ');
  const baselineStr = incident.baselineBytes ? incident.baselineBytes.join(' ') : 'Unavailable (no prior clean baseline)';
  const durationSec = Math.max(0.1, (incident.lastSeen - incident.firstSeen) / 1000).toFixed(1);

  const playbooks = {
    FLOODING: {
      mechanism: `High-rate arbitration flooding on ${incident.canId} peaked at ${incident.peakFreqHz} Hz (vs ${incident.nominalFreqHz || 0} Hz nominal), starving lower-priority ECUs of CAN bus access over ${durationSec}s (${incident.hitCount} flagged frames).`,
      impact:
        incident.canId === '0x000'
          ? 'Arbitration ID 0x000 holds highest bus priority (all dominant bits), inducing immediate Denial-of-Service across steering, braking, and ADAS ECUs.'
          : 'Sustained frame burst degrades real-time determinism and risks ECU receive-buffer overflow or missed safety deadlines.',
      remediation: [
        `Enable gateway rate-limiting / token-bucket policing on ${incident.canId} ingress port.`,
        'Isolate compromised OBD-II or telematics bridge segment into Bus-Off / Silent mode.',
        'Verify ECU error-active / passive counters (TEC/REC) after burst termination.',
      ],
    },
    ID_SPOOFING: {
      mechanism: `Masquerade frames on ${incident.canId} (${incident.ecuName}) violated SecOC/protocol invariants: ${incident.summary}. Observed bytes [${bytesStr}] diverged from baseline [${baselineStr}].`,
      impact: `Downstream consumers of ${incident.ecuName} may accept forged powertrain/steering state, causing torque surges, false instrument readings, or safety state confusion.`,
      remediation: [
        `Enforce SecOC MAC / rolling-counter validation on ${incident.canId} receivers and discard out-of-sequence frames.`,
        'Inspect central gateway routing tables for unauthorized forwarding of internal powertrain IDs.',
        'Correlate physical clock-skew / voltage fingerprint to pinpoint rogue transceiver.',
      ],
    },
    REPLAY: {
      mechanism: `Captured payload [${bytesStr}] on ${incident.canId} (${incident.ecuName}) was re-transmitted ${incident.hitCount} times with a frozen alive counter (${incident.byteAnnotations[0] || 'counter stale'}).`,
      impact: `Replaying stale sensor/command state masks live vehicle dynamics and can override current ADAS or chassis decisions during transient maneuvers.`,
      remediation: [
        'Reject frames whose alive counter fails strict monotonic (n + 1 mod 16) progression.',
        'Require freshness-value synchronization across central SDV compute and zonal gateways.',
        'Audit diagnostic/telematics capture interfaces for unauthorized bus tap.',
      ],
    },
    ABNORMAL_INJECTION: {
      mechanism: `Anomalous frame injection detected on ${incident.canId} (${incident.ecuName}) with payload [${bytesStr}]: ${incident.summary}.`,
      impact:
        incident.canId === '0x7DF'
          ? 'Unauthorized UDS diagnostic session or ECU reset command issued while vehicle is operational risks sudden subsystem reboot or security unlock.'
          : 'Physically implausible command/sensor values conflict with corroborated cross-ECU kinematics and can trigger unintended actuation.',
      remediation: [
        `Block ${incident.canId} diagnostic/unregistered traffic across central gateway when vehicle speed > 0 km/h.`,
        'Require security-access seed/key authentication (UDS 0x27) before session transitions.',
        'Cross-check ADAS/ABS commands against independent wheel-speed & IMU plausibility guards.',
      ],
    },
  };

  const p = playbooks[incident.attackType] || playbooks.ABNORMAL_INJECTION;

  return {
    source: 'built-in-fallback',
    model: 'anvesh-forensic-rules-v1',
    fallbackReason,
    generatedAt: Date.now(),
    headline: `${incident.severity} ${incident.attackType.replace('_', ' ')} on ${incident.canId} (${incident.ecuName})`,
    mechanism: p.mechanism,
    vehicleImpact: p.impact,
    evidenceSummary: `Observed [${bytesStr}] · Baseline [${baselineStr}] · ${incident.hitCount} hits over ${durationSec}s · Peak ${incident.peakFreqHz} Hz`,
    remediation: p.remediation,
  };
}

export async function explainIncidentWithSarvam(incident, options = {}) {
  const apiKey = (options.apiKey || process.env.SARVAM_API_KEY || '').trim();
  const forceFallback = Boolean(options.forceFallback);
  const targetLanguage = options.targetLanguage || 'en-IN';

  if (forceFallback) {
    return buildFallbackExplanation(incident, 'Simulated fallback test requested');
  }

  if (!apiKey) {
    return buildFallbackExplanation(
      incident,
      'SARVAM_API_KEY not configured on server — using built-in deterministic forensic analyzer'
    );
  }

  const langPrompt =
    targetLanguage && targetLanguage !== 'en-IN'
      ? `Write all explanation text fields (headline, mechanism, vehicleImpact, evidenceSummary, remediation) in ${getLanguageName(targetLanguage)}, keeping hex bytes and CAN IDs in ASCII.`
      : 'Write clearly in concise technical English.';

  const prompt = [
    'You are an automotive cybersecurity analyst investigating a live CAN bus intrusion on a software-defined vehicle.',
    'Analyze ONLY the real telemetry below and reply strictly as valid JSON with keys: headline, mechanism, vehicleImpact, evidenceSummary, remediation (array of 3 concise action strings).',
    langPrompt,
    '',
    `Incident ID: ${incident.id}`,
    `Attack Classification: ${incident.attackType}`,
    `Severity: ${incident.severity}`,
    `CAN ID: ${incident.canId} (${incident.ecuName})`,
    `Trigger Reason: ${incident.summary}`,
    `Hit Count: ${incident.hitCount}`,
    `First Seen: ${new Date(incident.firstSeen).toISOString()}`,
    `Last Seen: ${new Date(incident.lastSeen).toISOString()}`,
    `Peak Frequency: ${incident.peakFreqHz} Hz (Nominal: ${incident.nominalFreqHz} Hz)`,
    `Evidence Bytes (hex): ${incident.evidenceBytes.join(' ')}`,
    `Baseline Bytes (hex): ${incident.baselineBytes ? incident.baselineBytes.join(' ') : 'None'}`,
    `Byte Annotations: ${incident.byteAnnotations.join(' | ')}`,
  ].join('\n');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const res = await fetch(SARVAM_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify({
        model: SARVAM_MODEL,
        reasoning_effort: 'low',
        temperature: 0.2,
        max_tokens: 3000,
        messages: [
          {
            role: 'system',
            content: 'You are a concise vehicle CAN bus security forensic engine. Output raw JSON only.',
          },
          { role: 'user', content: prompt },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return buildFallbackExplanation(
        incident,
        `Sarvam AI HTTP ${res.status}${errText ? `: ${errText.slice(0, 100)}` : ''}`
      );
    }

    const data = await res.json();
    const rawContent = data?.choices?.[0]?.message?.content?.trim() || '';
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    const parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : null;

    if (!parsed || !parsed.mechanism || !Array.isArray(parsed.remediation)) {
      return buildFallbackExplanation(incident, 'Sarvam AI returned non-structured response — fell back to deterministic analyzer');
    }

    return {
      source: 'sarvam-ai',
      model: SARVAM_MODEL,
      fallbackReason: null,
      generatedAt: Date.now(),
      headline: String(parsed.headline || incident.title),
      mechanism: String(parsed.mechanism),
      vehicleImpact: String(parsed.vehicleImpact || ''),
      evidenceSummary: String(parsed.evidenceSummary || incident.evidenceBytes.join(' ')),
      remediation: parsed.remediation.slice(0, 4).map(String),
    };
  } catch (err) {
    const reason = err?.name === 'AbortError' ? 'Sarvam AI request timed out (12s)' : `Sarvam AI unreachable: ${err?.message || 'network error'}`;
    return buildFallbackExplanation(incident, reason);
  } finally {
    clearTimeout(timeout);
  }
}
