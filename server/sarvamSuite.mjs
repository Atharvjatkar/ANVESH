/**
 * ANVESH — Full Sarvam AI Suite
 * Integrates Sarvam Translate, Token Factory LLMs (sarvam-105b & sarvam-105b-conversations),
 * Saaras Speech-to-Text, and Bulbul Text-to-Speech, each with labelled built-in fallbacks.
 */

const CHAT_ENDPOINT = 'https://api.sarvam.ai/v2/chat/completions';
const TRANSLATE_ENDPOINT = 'https://api.sarvam.ai/translate';
const STT_ENDPOINT = 'https://api.sarvam.ai/speech-to-text';
const TTS_ENDPOINT = 'https://api.sarvam.ai/text-to-speech';

export const SUPPORTED_LANGUAGES = [
  { code: 'en-IN', label: 'English', nativeLabel: 'English' },
  { code: 'hi-IN', label: 'Hindi', nativeLabel: 'हिन्दी' },
  { code: 'mr-IN', label: 'Marathi', nativeLabel: 'मराठी' },
  { code: 'ta-IN', label: 'Tamil', nativeLabel: 'தமிழ்' },
  { code: 'te-IN', label: 'Telugu', nativeLabel: 'తెలుగు' },
  { code: 'kn-IN', label: 'Kannada', nativeLabel: 'ಕನ್ನಡ' },
  { code: 'ml-IN', label: 'Malayalam', nativeLabel: 'മലയാളം' },
  { code: 'bn-IN', label: 'Bengali', nativeLabel: 'বাংলা' },
  { code: 'gu-IN', label: 'Gujarati', nativeLabel: 'ગુજરાતી' },
  { code: 'pa-IN', label: 'Punjabi', nativeLabel: 'ਪੰਜਾਬੀ' },
  { code: 'od-IN', label: 'Odia', nativeLabel: 'ଓଡ଼ିଆ' },
];

const translationCache = new Map(); // `${targetLang}::${text}` -> translatedString

export function resolveApiKey(overrideKey) {
  return String(overrideKey || process.env.SARVAM_API_KEY || '').trim();
}

export function getLanguageName(code) {
  const found = SUPPORTED_LANGUAGES.find((l) => l.code === code);
  return found ? `${found.label} (${found.code})` : code;
}

async function fetchWithTimeout(url, init, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. Sarvam Translate (`sarvam-translate:v1`)
 */
export async function translateTextWithSarvam(text, targetLanguage, options = {}) {
  const trimmed = String(text || '').trim();
  if (!trimmed || targetLanguage === 'en-IN') {
    return { text: trimmed, source: 'identity' };
  }

  const cacheKey = `${targetLanguage}::${trimmed}`;
  if (translationCache.has(cacheKey)) {
    return { text: translationCache.get(cacheKey), source: 'sarvam-ai-cache' };
  }

  const apiKey = resolveApiKey(options.apiKey);
  if (!apiKey || options.forceFallback) {
    return { text: trimmed, source: 'built-in-fallback' };
  }

  const res = await fetchWithTimeout(
    TRANSLATE_ENDPOINT,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify({
        input: trimmed.slice(0, 1950),
        source_language_code: options.sourceLanguage || 'en-IN',
        target_language_code: targetLanguage,
        model: 'sarvam-translate:v1',
      }),
    },
    12000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Sarvam Translate HTTP ${res.status}${errText ? `: ${errText.slice(0, 100)}` : ''}`);
  }

  const data = await res.json();
  const out = data?.translated_text || trimmed;
  translationCache.set(cacheKey, out);
  return { text: out, source: 'sarvam-ai' };
}

export async function translateDictionaryWithSarvam(texts, targetLanguage, options = {}) {
  const entries = Object.entries(texts || {});
  if (targetLanguage === 'en-IN') {
    return {
      source: 'sarvam-ai',
      model: 'sarvam-translate:v1',
      targetLanguage,
      fallbackReason: null,
      translations: { ...texts },
    };
  }

  const apiKey = resolveApiKey(options.apiKey);
  if (!apiKey || options.forceFallback) {
    return {
      source: 'built-in-fallback',
      model: 'identity-en-fallback',
      targetLanguage,
      fallbackReason: options.forceFallback
        ? 'Fallback simulation requested'
        : 'SARVAM_API_KEY not configured',
      translations: { ...texts },
    };
  }

  const translations = {};
  let usedSarvam = false;
  let failureReason = null;
  const CONCURRENCY = 6;

  for (let i = 0; i < entries.length; i += CONCURRENCY) {
    const batch = entries.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async ([key, val]) => {
        try {
          const result = await translateTextWithSarvam(val, targetLanguage, options);
          translations[key] = result.text;
          if (result.source === 'sarvam-ai' || result.source === 'sarvam-ai-cache') {
            usedSarvam = true;
          }
        } catch (err) {
          translations[key] = val;
          failureReason = err?.message || 'Translation request failed';
        }
      })
    );
  }

  return {
    source: usedSarvam ? 'sarvam-ai' : 'built-in-fallback',
    model: usedSarvam ? 'sarvam-translate:v1' : 'identity-en-fallback',
    targetLanguage,
    fallbackReason: usedSarvam ? failureReason : failureReason || 'Translation service unavailable',
    translations,
  };
}

/**
 * 2. Full-Bus AI Posture & Multi-Incident Correlation (`sarvam-105b`)
 */
export function buildBusAnalysisFallback(snapshot, fallbackReason, targetLanguage = 'en-IN') {
  const { status, incidents, lanes } = snapshot;
  const openIncidents = incidents.filter((i) => !i.investigated);
  const critCount = openIncidents.filter((i) => i.severity === 'CRITICAL').length;
  const highCount = openIncidents.filter((i) => i.severity === 'HIGH').length;
  const attackTypes = Array.from(new Set(incidents.map((i) => i.attackType)));

  const riskLevel =
    critCount > 0
      ? 'CRITICAL'
      : highCount > 0
        ? 'ELEVATED'
        : openIncidents.length > 0
          ? 'MODERATE'
          : status.framesProcessed === 0
            ? 'IDLE'
            : 'NOMINAL';

  const executiveSummary =
    status.framesProcessed === 0
      ? 'CAN bus capture is currently idle with 0 frames processed. Start live capture or run the Guided Demo to evaluate vehicle bus security.'
      : openIncidents.length === 0
        ? `Monitored ${status.framesProcessed} frames across ${lanes.length} CAN arbitration lanes with zero unresolved intrusions.`
        : `Detected ${openIncidents.length} open intrusion episode(s) across ${status.framesProcessed} frames (${status.threatsDetected} flagged frames). Active threat classes: ${attackTypes.join(', ')}.`;

  const attackChainCorrelation =
    attackTypes.length > 1
      ? `Multi-vector intrusion pattern observed (${attackTypes.join(' → ')}): an attacker may be combining bus saturation or diagnostic access with spoofed/replayed actuation frames.`
      : attackTypes.length === 1
        ? `Isolated ${attackTypes[0]} activity focused on ${incidents[0]?.canId || 'bus'}. No cross-vector chaining observed yet.`
        : 'No correlated attack chain detected.';

  const affectedIds = new Set(openIncidents.map((i) => i.canId));
  const subsystemImpact = lanes.slice(0, 6).map((lane) => {
    const matching = openIncidents.filter((i) => i.canId === lane.canId);
    return {
      subsystem: `${lane.canId} ${lane.ecuName}`,
      status: matching.length > 0 ? 'COMPROMISED' : 'NOMINAL',
      detail:
        matching.length > 0
          ? `${matching.map((m) => m.attackType).join(', ')} (${matching.reduce((s, m) => s + m.hitCount, 0)} hits)`
          : `Timing & payload invariants intact (${lane.nominalHz} Hz baseline)`,
    };
  });

  if (affectedIds.has('0x000') || affectedIds.has('0x7DF')) {
    for (const id of ['0x000', '0x7DF']) {
      if (affectedIds.has(id)) {
        const match = openIncidents.find((i) => i.canId === id);
        subsystemImpact.unshift({
          subsystem: `${id} ${match?.ecuName || 'EXTERNAL'}`,
          status: 'COMPROMISED',
          detail: `${match?.attackType} (${match?.hitCount || 0} hits)`,
        });
      }
    }
  }

  const priorityActions =
    openIncidents.length === 0
      ? [
          'Maintain continuous timing & alive-counter monitoring across all 6 nominal ECU lanes.',
          'Use Attack Lab or Guided Demo to validate IDS sensitivity to flooding, spoofing, replay, and abnormal injection.',
        ]
      : [
          `Contain highest-severity open incident ${openIncidents[0].id} (${openIncidents[0].canId} ${openIncidents[0].attackType}).`,
          'Enforce central gateway filtering for diagnostic IDs (0x7DF) and rate-limiting on dominant IDs (0x000).',
          'Verify SecOC rolling alive counters and XOR-CRC integrity across powertrain, steering, and ADAS receivers.',
        ];

  return {
    source: 'built-in-fallback',
    model: 'anvesh-posture-rules-v1',
    fallbackReason,
    targetLanguage,
    generatedAt: Date.now(),
    riskLevel,
    executiveSummary,
    attackChainCorrelation,
    subsystemImpact: subsystemImpact.slice(0, 6),
    priorityActions,
  };
}

export async function analyzeBusWithSarvam(snapshot, options = {}) {
  const targetLanguage = options.targetLanguage || 'en-IN';
  const apiKey = resolveApiKey(options.apiKey);

  if (!apiKey || options.forceFallback) {
    return buildBusAnalysisFallback(
      snapshot,
      options.forceFallback ? 'Simulated fallback requested' : 'SARVAM_API_KEY not configured',
      targetLanguage
    );
  }

  const { status, incidents, lanes } = snapshot;
  const telemetryDigest = {
    running: status.running,
    framesProcessed: status.framesProcessed,
    threatsDetected: status.threatsDetected,
    severityDistribution: status.severityDistribution,
    activeAttacks: Object.entries(status.activeAttacks)
      .filter(([, v]) => Boolean(v))
      .map(([k, v]) => ({ type: k, canId: v.canId })),
    lanes: lanes.map((l) => `${l.canId} (${l.ecuName}, nominal ${l.nominalHz}Hz)`),
    incidents: incidents.slice(0, 10).map((i) => ({
      id: i.id,
      type: i.attackType,
      severity: i.severity,
      canId: i.canId,
      ecu: i.ecuName,
      hits: i.hitCount,
      peakHz: i.peakFreqHz,
      investigated: i.investigated,
      summary: i.summary,
      evidenceBytes: i.evidenceBytes.join(' '),
    })),
  };

  const langInstruction =
    targetLanguage && targetLanguage !== 'en-IN'
      ? `Write all human-readable string values (executiveSummary, attackChainCorrelation, subsystemImpact[].detail, priorityActions) in ${getLanguageName(targetLanguage)}, keeping technical IDs like 0x110 and INC-001 in ASCII.`
      : 'Write clearly in concise technical English.';

  try {
    const res = await fetchWithTimeout(
      CHAT_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': apiKey,
        },
        body: JSON.stringify({
          model: 'sarvam-105b-conversations',
          temperature: 0.2,
          max_tokens: 1200,
          messages: [
            {
              role: 'system',
              content:
                'You are ANVESH, an automotive cybersecurity diagnostic AI analyzing real-time CAN bus telemetry. Output strict valid JSON only with keys: riskLevel ("IDLE"|"NOMINAL"|"MODERATE"|"ELEVATED"|"CRITICAL"), executiveSummary (string), attackChainCorrelation (string), subsystemImpact (array of up to 6 objects {subsystem, status: "NOMINAL"|"COMPROMISED", detail}), priorityActions (array of 3 concise strings). Use ONLY numbers and facts present in the telemetry.',
            },
            {
              role: 'user',
              content: `${langInstruction}\n\nLive CAN Telemetry:\n${JSON.stringify(telemetryDigest)}`,
            },
          ],
        }),
      },
      25000
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return buildBusAnalysisFallback(
        snapshot,
        `Sarvam AI HTTP ${res.status}${errText ? `: ${errText.slice(0, 100)}` : ''}`,
        targetLanguage
      );
    }

    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content?.trim() || '';
    const match = raw.match(/\{[\s\S]*\}/);
    const parsed = match ? JSON.parse(match[0]) : null;
    if (!parsed || !parsed.executiveSummary || !Array.isArray(parsed.priorityActions)) {
      return buildBusAnalysisFallback(
        snapshot,
        'Sarvam AI returned non-structured posture output',
        targetLanguage
      );
    }

    return {
      source: 'sarvam-ai',
      model: 'sarvam-105b-conversations',
      fallbackReason: null,
      targetLanguage,
      generatedAt: Date.now(),
      riskLevel: String(parsed.riskLevel || 'NOMINAL'),
      executiveSummary: String(parsed.executiveSummary),
      attackChainCorrelation: String(parsed.attackChainCorrelation || ''),
      subsystemImpact: Array.isArray(parsed.subsystemImpact)
        ? parsed.subsystemImpact.slice(0, 6).map((s) =>
            typeof s === 'string'
              ? { subsystem: s, status: 'COMPROMISED', detail: 'Flagged by AI posture audit' }
              : {
                  subsystem: String(s.subsystem || ''),
                  status: s.status === 'COMPROMISED' ? 'COMPROMISED' : 'NOMINAL',
                  detail: String(s.detail || ''),
                }
          )
        : [],
      priorityActions: parsed.priorityActions.slice(0, 4).map(String),
    };
  } catch (err) {
    return buildBusAnalysisFallback(
      snapshot,
      err?.name === 'AbortError' ? 'Sarvam AI timed out' : `Sarvam AI unreachable: ${err?.message || 'error'}`,
      targetLanguage
    );
  }
}

/**
 * 3. Conversational AI Security Copilot (`sarvam-105b-conversations`)
 * Grounded strictly in real live CAN telemetry + supports voice/text queries in any language.
 */
export function buildChatFallback(message, snapshot, fallbackReason, targetLanguage = 'en-IN') {
  const { status, incidents } = snapshot;
  const open = incidents.filter((i) => !i.investigated);
  const top = open[0] || incidents[0];
  let reply = `Bus status: ${status.running ? 'LIVE' : 'STANDBY'}, ${status.framesProcessed} frames processed, ${status.threatsDetected} flagged threat frames across ${incidents.length} incident(s).`;

  if (top) {
    reply += ` Latest incident ${top.id}: ${top.title} on ${top.canId} (${top.hitCount} hits, peak ${top.peakFreqHz} Hz, bytes [${top.evidenceBytes.join(' ')}]).`;
  } else {
    reply += ' No active threats detected on the CAN bus.';
  }

  return {
    source: 'built-in-fallback',
    model: 'anvesh-copilot-rules-v1',
    fallbackReason,
    targetLanguage,
    reply,
    suggestedCommand: inferVoiceCommand(message),
    generatedAt: Date.now(),
  };
}

export function inferVoiceCommand(text) {
  const q = String(text || '').toLowerCase();
  if (/(guided demo|run demo|start demo)/.test(q)) return { action: 'START_DEMO', label: 'Guided Demo' };
  if (/(start capture|start bus|resume bus)/.test(q)) return { action: 'START_BUS', label: 'Start Capture' };
  if (/(stop capture|stop bus|pause bus)/.test(q)) return { action: 'STOP_BUS', label: 'Stop Capture' };
  if (/(reset bus|clear bus|reset capture)/.test(q)) return { action: 'RESET_BUS', label: 'Reset Bus' };
  if (/(inject|trigger|launch).*(flood)/.test(q)) return { action: 'INJECT_FLOODING', label: 'Inject Flooding' };
  if (/(inject|trigger|launch).*(spoof)/.test(q)) return { action: 'INJECT_SPOOFING', label: 'Inject ID Spoofing' };
  if (/(inject|trigger|launch).*(replay)/.test(q)) return { action: 'INJECT_REPLAY', label: 'Inject Replay' };
  if (/(inject|trigger|launch).*(abnormal|diagnostic|7df|aeb)/.test(q)) {
    return { action: 'INJECT_ABNORMAL', label: 'Inject Abnormal Frame' };
  }
  if (/(analyze|scan|audit).*(bus|posture|overall)/.test(q)) {
    return { action: 'ANALYZE_BUS', label: 'Analyze Live Bus' };
  }
  return null;
}

export async function chatWithSarvamCopilot(message, history, snapshot, options = {}) {
  const targetLanguage = options.targetLanguage || 'en-IN';
  const apiKey = resolveApiKey(options.apiKey);
  const suggestedCommand = inferVoiceCommand(message);

  if (!apiKey || options.forceFallback) {
    return buildChatFallback(
      message,
      snapshot,
      options.forceFallback ? 'Simulated fallback requested' : 'SARVAM_API_KEY not configured',
      targetLanguage
    );
  }

  const contextSummary = {
    running: snapshot.status.running,
    framesProcessed: snapshot.status.framesProcessed,
    threatsDetected: snapshot.status.threatsDetected,
    severityDistribution: snapshot.status.severityDistribution,
    lanes: snapshot.lanes.map((l) => `${l.canId}:${l.ecuName}`),
    incidents: snapshot.incidents.slice(0, 8).map((i) => ({
      id: i.id,
      attackType: i.attackType,
      severity: i.severity,
      canId: i.canId,
      ecuName: i.ecuName,
      hitCount: i.hitCount,
      peakFreqHz: i.peakFreqHz,
      investigated: i.investigated,
      summary: i.summary,
      evidenceBytes: i.evidenceBytes.join(' '),
      baselineBytes: i.baselineBytes ? i.baselineBytes.join(' ') : null,
    })),
    latestFramesSample: snapshot.recentFrames.slice(0, 8).map((f) => ({
      canId: f.canId,
      bytes: f.bytes.join(' '),
      freqHz: f.freqHz,
      flagged: f.flagged,
      attackType: f.attackType,
    })),
  };

  const langNote =
    targetLanguage && targetLanguage !== 'en-IN'
      ? `Reply in ${getLanguageName(targetLanguage)} unless the user explicitly writes in another language.`
      : 'Reply concisely as a vehicle CAN bus security engineer.';

  const priorTurns = Array.isArray(history)
    ? history
        .slice(-6)
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
        .map((m) => ({ role: m.role, content: String(m.content).slice(0, 600) }))
    : [];

  try {
    const res = await fetchWithTimeout(
      CHAT_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': apiKey,
        },
        body: JSON.stringify({
          model: 'sarvam-105b-conversations',
          temperature: 0.3,
          max_tokens: 700,
          messages: [
            {
              role: 'system',
              content: `You are ANVESH Copilot, an embedded CAN bus intrusion analyst for a software-defined vehicle. ${langNote} Answer strictly from the live telemetry snapshot below—never invent frames, IDs, or incidents not present in the snapshot.\n\nLIVE_TELEMETRY:\n${JSON.stringify(contextSummary)}`,
            },
            ...priorTurns,
            { role: 'user', content: String(message || '').slice(0, 1000) },
          ],
        }),
      },
      14000
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return buildChatFallback(
        message,
        snapshot,
        `Sarvam AI HTTP ${res.status}${errText ? `: ${errText.slice(0, 100)}` : ''}`,
        targetLanguage
      );
    }

    const data = await res.json();
    const reply = data?.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      return buildChatFallback(message, snapshot, 'Empty reply from Sarvam AI', targetLanguage);
    }

    return {
      source: 'sarvam-ai',
      model: 'sarvam-105b-conversations',
      fallbackReason: null,
      targetLanguage,
      reply,
      suggestedCommand,
      generatedAt: Date.now(),
    };
  } catch (err) {
    return buildChatFallback(
      message,
      snapshot,
      err?.name === 'AbortError' ? 'Sarvam AI timed out' : `Sarvam AI unreachable: ${err?.message || 'error'}`,
      targetLanguage
    );
  }
}

/**
 * 4. Sarvam Speech-to-Text (`saaras:v4` with automatic `saaras:v3` retry if needed)
 */
export async function speechToTextWithSarvam(audioBase64, mimeType = 'audio/webm', options = {}) {
  const apiKey = resolveApiKey(options.apiKey);
  if (!apiKey || options.forceFallback) {
    return {
      source: 'built-in-fallback',
      model: 'none',
      fallbackReason: options.forceFallback
        ? 'Fallback simulation requested'
        : 'SARVAM_API_KEY not configured for Speech-to-Text',
      transcript: '',
      languageCode: options.languageCode || 'en-IN',
    };
  }

  const cleanBase64 = String(audioBase64 || '').replace(/^data:[^;]+;base64,/, '');
  const buffer = Buffer.from(cleanBase64, 'base64');
  const ext = mimeType.includes('wav') ? 'wav' : mimeType.includes('ogg') ? 'ogg' : 'webm';

  for (const model of ['saaras:v4', 'saaras:v3']) {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mimeType }), `voice.${ext}`);
    form.append('model', model);
    form.append('mode', options.mode || 'transcribe');
    if (options.languageCode && options.languageCode !== 'auto') {
      form.append('language_code', options.languageCode);
    }

    const res = await fetchWithTimeout(
      STT_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'api-subscription-key': apiKey,
        },
        body: form,
      },
      18000
    );

    if (res.ok) {
      const data = await res.json();
      return {
        source: 'sarvam-ai',
        model,
        fallbackReason: null,
        transcript: String(data?.transcript || '').trim(),
        languageCode: data?.language_code || options.languageCode || 'en-IN',
      };
    }

    // If saaras:v4 isn't supported for this key/plan, try saaras:v3 next
    if (model === 'saaras:v4' && res.status === 400) {
      continue;
    }

    const errText = await res.text().catch(() => '');
    throw new Error(`Sarvam STT HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`);
  }

  throw new Error('Sarvam Speech-to-Text failed across available Saaras models');
}

/**
 * 5. Sarvam Text-to-Speech (`bulbul:v3`)
 */
export async function textToSpeechWithSarvam(text, targetLanguageCode = 'en-IN', options = {}) {
  const apiKey = resolveApiKey(options.apiKey);
  const cleanText = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1400);

  if (!cleanText) {
    throw new Error('No text provided for speech synthesis');
  }

  if (!apiKey || options.forceFallback) {
    return {
      source: 'built-in-fallback',
      model: 'browser-speech-fallback',
      fallbackReason: options.forceFallback
        ? 'Fallback simulation requested'
        : 'SARVAM_API_KEY not configured for Text-to-Speech',
      audioBase64: null,
      mimeType: null,
      text: cleanText,
    };
  }

  const res = await fetchWithTimeout(
    TTS_ENDPOINT,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify({
        text: cleanText,
        target_language_code: targetLanguageCode || 'en-IN',
        model: 'bulbul:v3',
        speaker: options.speaker || 'shubh',
        pace: Number(options.pace) || 1.05,
        speech_sample_rate: 22050,
        output_audio_codec: 'wav',
      }),
    },
    18000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Sarvam TTS HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`);
  }

  const data = await res.json();
  const audioBase64 = Array.isArray(data?.audios) ? data.audios[0] : data?.audio || null;
  if (!audioBase64) {
    throw new Error('Sarvam TTS returned no audio payload');
  }

  return {
    source: 'sarvam-ai',
    model: 'bulbul:v3',
    fallbackReason: null,
    audioBase64,
    mimeType: 'audio/wav',
    text: cleanText,
  };
}
