import test from 'node:test';
import assert from 'node:assert/strict';
import { CanIdsEngine, computeChecksum } from '../server/canEngine.mjs';
import { explainIncidentWithSarvam } from '../server/sarvamExplainer.mjs';
import { createAppServer } from '../server/index.mjs';
import { inferVoiceCommand } from '../server/sarvamSuite.mjs';

function makeValidFrame(canId, counter, bytesPrefix, timestamp) {
  const b = [...bytesPrefix, counter & 0x0f, 0];
  b[7] = computeChecksum(canId, b);
  return { canId, bytes: b, timestamp };
}

test('nominal frames are processed without false positives and populate 60s activity', () => {
  const engine = new CanIdsEngine();
  const baseTs = 1700000000000;

  for (let i = 0; i < 24; i++) {
    const f = engine.processFrame(
      makeValidFrame('0x220', i, [0x30, 0x00, 0x00, 0x01, 0x14, 0x00], baseTs + i * 140)
    );
    assert.equal(f.flagged, false);
    assert.equal(f.attackType, null);
  }

  assert.equal(engine.framesProcessed, 24);
  assert.equal(engine.threatsDetected, 0);
  assert.equal(engine.incidents.length, 0);

  const buckets = engine.getActivity60s(baseTs + 24 * 140);
  assert.equal(buckets.length, 60);
  const totalNormal = buckets.reduce((acc, b) => acc + b.normal, 0);
  assert.equal(totalNormal, 24);
});

test('detects flooding on 0x000 and high-rate ECU burst', () => {
  const engine = new CanIdsEngine();
  const baseTs = 1700000010000;

  const floodFrame = engine.processFrame({
    canId: '0x000',
    bytes: [0xff, 0xff, 0, 0, 0xde, 0xad, 0xbe, 0xef],
    timestamp: baseTs,
  });

  assert.equal(floodFrame.flagged, true);
  assert.equal(floodFrame.attackType, 'FLOODING');
  assert.equal(floodFrame.severity, 'CRITICAL');
  assert.equal(engine.incidents.length, 1);
  assert.equal(engine.incidents[0].hitCount, 1);
});

test('detects ID spoofing via CRC mismatch and alive counter jump', () => {
  const engine = new CanIdsEngine();
  const baseTs = 1700000020000;

  engine.processFrame(makeValidFrame('0x110', 1, [0x09, 0x10, 0x1c, 0x58, 0x42, 0x01], baseTs));
  const spoofed = engine.processFrame({
    canId: '0x110',
    bytes: [0x1c, 0x20, 0x64, 0x7f, 0x99, 0x02, 0x29, 0x00],
    timestamp: baseTs + 20,
  });

  assert.equal(spoofed.flagged, true);
  assert.equal(spoofed.attackType, 'ID_SPOOFING');
  assert.equal(spoofed.severity, 'HIGH');
  assert.ok(engine.incidents[0].byteAnnotations.some((line) => line.includes('CRC')));
});

test('detects replay attack with stale counter and repeated payload', () => {
  const engine = new CanIdsEngine();
  const baseTs = 1700000030000;

  const original = makeValidFrame('0x220', 3, [0x30, 0x00, 0x00, 0x01, 0x14, 0x00], baseTs);
  const f1 = engine.processFrame(original);
  assert.equal(f1.flagged, false);

  const replayed = engine.processFrame({
    canId: '0x220',
    bytes: [...original.bytes],
    timestamp: baseTs + 140,
  });

  assert.equal(replayed.flagged, true);
  assert.equal(replayed.attackType, 'REPLAY');
  assert.equal(replayed.severity, 'HIGH');
});

test('detects abnormal injection for unauthorized ID and phantom AEB brake', () => {
  const engine = new CanIdsEngine();
  const baseTs = 1700000040000;

  const diag = engine.processFrame({
    canId: '0x7DF',
    bytes: [0x02, 0x11, 0x01, 0, 0, 0, 0, 0xaa],
    timestamp: baseTs,
  });
  assert.equal(diag.flagged, true);
  assert.equal(diag.attackType, 'ABNORMAL_INJECTION');

  const aeb = engine.processFrame(
    makeValidFrame('0x220', 4, [0x34, 0x01, 0xe8, 0xff, 0x14, 0x00], baseTs + 120)
  );
  assert.equal(aeb.flagged, true);
  assert.equal(aeb.attackType, 'ABNORMAL_INJECTION');
  assert.equal(aeb.severity, 'CRITICAL');
});

test('incident markInvestigated and Sarvam labelled built-in fallback work end-to-end', async () => {
  const engine = new CanIdsEngine();
  const baseTs = 1700000050000;

  engine.processFrame({
    canId: '0x7DF',
    bytes: [0x02, 0x11, 0x01, 0, 0, 0, 0, 0xaa],
    timestamp: baseTs,
  });

  const inc = engine.incidents[0];
  assert.equal(inc.investigated, false);

  const updated = engine.markInvestigated(inc.id, true);
  assert.equal(updated.investigated, true);

  const explanation = await explainIncidentWithSarvam(updated, { forceFallback: true });
  assert.equal(explanation.source, 'built-in-fallback');
  assert.ok(explanation.fallbackReason.length > 0);
  assert.ok(explanation.remediation.length >= 3);
});

test('HTTP server API routes handle snapshot, attack, investigate, explain, and reset', async () => {
  const engine = new CanIdsEngine();
  const { server } = createAppServer({ engine, autoStart: false });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const attackRes = await fetch(`${baseUrl}/api/attack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attackType: 'ID_SPOOFING', canId: '0x110', durationMs: 1000 }),
    });
    assert.equal(attackRes.status, 200);

    const snapRes = await fetch(`${baseUrl}/api/snapshot`);
    const snap = await snapRes.json();
    assert.ok(snap.incidents.length >= 1);

    const incId = snap.incidents[0].id;
    const explainRes = await fetch(`${baseUrl}/api/incidents/${incId}/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceFallback: true }),
    });
    assert.equal(explainRes.status, 200);
    const explained = await explainRes.json();
    assert.equal(explained.explanation.source, 'built-in-fallback');

    const resetRes = await fetch(`${baseUrl}/api/control/reset`, { method: 'POST' });
    assert.equal(resetRes.status, 200);
    const resetBody = await resetRes.json();
    assert.equal(resetBody.snapshot.status.framesProcessed, 0);
    assert.equal(resetBody.snapshot.incidents.length, 0);

    // Verify SSE stream delivers init and live frames on start
    const streamController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/stream`, { signal: streamController.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    assert.ok(firstText.includes('"type":"init"'));

    await fetch(`${baseUrl}/api/control/start`, { method: 'POST' });
    const nextChunk = await reader.read();
    const nextText = new TextDecoder().decode(nextChunk.value);
    assert.ok(nextText.includes('"type":"status"') || nextText.includes('"type":"frames"'));
    streamController.abort();

    // Verify Sarvam AI suite routes in deterministic fallback mode
    const translateRes = await fetch(`${baseUrl}/api/ai/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        texts: { busAnalyzerTitle: 'Bus Analyzer' },
        targetLanguage: 'hi-IN',
        forceFallback: true,
      }),
    });
    assert.equal(translateRes.status, 200);
    const translateBody = await translateRes.json();
    assert.equal(translateBody.source, 'built-in-fallback');

    const analyzeRes = await fetch(`${baseUrl}/api/ai/analyze-bus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceFallback: true }),
    });
    assert.equal(analyzeRes.status, 200);
    const analyzeBody = await analyzeRes.json();
    assert.equal(analyzeBody.analysis.source, 'built-in-fallback');

    const chatRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Run guided demo and summarize threats',
        forceFallback: true,
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatBody = await chatRes.json();
    assert.equal(chatBody.source, 'built-in-fallback');
    assert.equal(chatBody.suggestedCommand.action, 'START_DEMO');

    const ttsRes = await fetch(`${baseUrl}/api/ai/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Alert on 0x110',
        targetLanguageCode: 'en-IN',
        forceFallback: true,
      }),
    });
    assert.equal(ttsRes.status, 200);
    const ttsBody = await ttsRes.json();
    assert.equal(ttsBody.source, 'built-in-fallback');

    const sttRes = await fetch(`${baseUrl}/api/ai/stt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64: 'AAAA',
        mimeType: 'audio/webm',
        forceFallback: true,
      }),
    });
    assert.equal(sttRes.status, 200);
    const sttBody = await sttRes.json();
    assert.equal(sttBody.source, 'built-in-fallback');
  } finally {
    engine.stop();
    server.close();
  }
});

test('inferVoiceCommand recognizes CAN IDS actions cleanly', () => {
  assert.equal(inferVoiceCommand('Please inject flooding attack').action, 'INJECT_FLOODING');
  assert.equal(inferVoiceCommand('Analyze the bus posture').action, 'ANALYZE_BUS');
  assert.equal(inferVoiceCommand('What is the steering angle?'), null);
});
