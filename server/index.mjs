import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CanIdsEngine } from './canEngine.mjs';
import { explainIncidentWithSarvam } from './sarvamExplainer.mjs';
import {
  SUPPORTED_LANGUAGES,
  analyzeBusWithSarvam,
  chatWithSarvamCopilot,
  speechToTextWithSarvam,
  textToSpeechWithSarvam,
  translateDictionaryWithSarvam,
} from './sarvamSuite.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');
const ENV_PATH = path.resolve(__dirname, '../.env');

// Load .env values into process.env without overriding already-set env vars or printing secrets
export function loadEnvFile(envFile = ENV_PATH) {
  if (!fs.existsSync(envFile)) return;
  const lines = fs.readFileSync(envFile, 'utf-8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eqIdx = line.indexOf('=');
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 6 * 1024 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function createAppServer({ engine = new CanIdsEngine(), autoStart = true } = {}) {
  if (autoStart) {
    engine.start();
  }

  const sseClients = new Set();

  engine.subscribe((event) => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    // Health & capabilities
    if (pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end();
      }
      return sendJson(res, 200, {
        ok: true,
        sarvamConfigured: Boolean((process.env.SARVAM_API_KEY || '').trim()),
        aiCapabilities: {
          llmAnalysis: 'sarvam-105b',
          copilotChat: 'sarvam-105b-conversations',
          translation: 'sarvam-translate:v1',
          speechToText: 'saaras:v4',
          textToSpeech: 'bulbul:v3',
        },
        languages: SUPPORTED_LANGUAGES,
        status: engine.getStatus(),
      });
    }

    if (pathname === '/api/snapshot' && req.method === 'GET') {
      return sendJson(res, 200, engine.getSnapshot());
    }

    if (pathname === '/api/stream' && req.method === 'GET') {
      req.setTimeout?.(0);
      res.setTimeout?.(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      res.write(`data: ${JSON.stringify({ type: 'init', snapshot: engine.getSnapshot() })}\n\n`);
      sseClients.add(res);

      const keepAlive = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          clearInterval(keepAlive);
        }
      }, 15000);

      req.on('close', () => {
        clearInterval(keepAlive);
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/api/control/start' && req.method === 'POST') {
      engine.start();
      return sendJson(res, 200, { ok: true, status: engine.getStatus() });
    }

    if (pathname === '/api/control/stop' && req.method === 'POST') {
      engine.stop();
      return sendJson(res, 200, { ok: true, status: engine.getStatus() });
    }

    if (pathname === '/api/control/reset' && req.method === 'POST') {
      engine.reset();
      return sendJson(res, 200, { ok: true, snapshot: engine.getSnapshot() });
    }

    if (pathname === '/api/control/demo' && req.method === 'POST') {
      engine.startGuidedDemo();
      return sendJson(res, 200, { ok: true, status: engine.getStatus() });
    }

    if (pathname === '/api/attack' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (body.action === 'stop') {
          engine.stopAttack(body.attackType);
          return sendJson(res, 200, { ok: true, status: engine.getStatus() });
        }
        const active = engine.triggerAttack(body.attackType, {
          canId: body.canId,
          durationMs: body.durationMs,
        });
        return sendJson(res, 200, { ok: true, active, status: engine.getStatus() });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    const investigateMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/investigate$/);
    if (investigateMatch && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const incidentId = decodeURIComponent(investigateMatch[1]);
        const updated = engine.markInvestigated(incidentId, body.investigated !== false);
        if (!updated) {
          return sendJson(res, 404, { ok: false, error: `Incident ${incidentId} not found` });
        }
        return sendJson(res, 200, { ok: true, incident: updated });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message });
      }
    }

    const explainMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/explain$/);
    if (explainMatch && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const incidentId = decodeURIComponent(explainMatch[1]);
        const incident = engine.incidents.find((inc) => inc.id === incidentId);
        if (!incident) {
          return sendJson(res, 404, { ok: false, error: `Incident ${incidentId} not found` });
        }
        const explanation = await explainIncidentWithSarvam(incident, {
          apiKey: body.apiKey,
          forceFallback: body.forceFallback,
          targetLanguage: body.targetLanguage,
        });
        engine.setIncidentExplanation(incidentId, explanation);
        return sendJson(res, 200, { ok: true, explanation, incidentId });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    // --- Sarvam AI Full Suite Routes ---

    if (pathname === '/api/ai/translate' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await translateDictionaryWithSarvam(body.texts || {}, body.targetLanguage || 'en-IN', {
          apiKey: body.apiKey,
          forceFallback: body.forceFallback,
          sourceLanguage: body.sourceLanguage || 'en-IN',
        });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/api/ai/analyze-bus' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const analysis = await analyzeBusWithSarvam(engine.getSnapshot(), {
          apiKey: body.apiKey,
          forceFallback: body.forceFallback,
          targetLanguage: body.targetLanguage || 'en-IN',
        });
        return sendJson(res, 200, { ok: true, analysis });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/api/ai/chat' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!body.message || !String(body.message).trim()) {
          return sendJson(res, 400, { ok: false, error: 'Message is required' });
        }
        const chatRes = await chatWithSarvamCopilot(
          body.message,
          body.history || [],
          engine.getSnapshot(),
          {
            apiKey: body.apiKey,
            forceFallback: body.forceFallback,
            targetLanguage: body.targetLanguage || 'en-IN',
          }
        );
        return sendJson(res, 200, { ok: true, ...chatRes });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/api/ai/stt' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!body.audioBase64) {
          return sendJson(res, 400, { ok: false, error: 'audioBase64 is required' });
        }
        const sttRes = await speechToTextWithSarvam(body.audioBase64, body.mimeType || 'audio/webm', {
          apiKey: body.apiKey,
          forceFallback: body.forceFallback,
          mode: body.mode || 'transcribe',
          languageCode: body.languageCode || 'auto',
        });
        return sendJson(res, 200, { ok: true, ...sttRes });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/api/ai/tts' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const ttsRes = await textToSpeechWithSarvam(body.text, body.targetLanguageCode || 'en-IN', {
          apiKey: body.apiKey,
          forceFallback: body.forceFallback,
          speaker: body.speaker,
          pace: body.pace,
        });
        return sendJson(res, 200, { ok: true, ...ttsRes });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }

    // Serve built frontend static assets in production/preview mode
    if (fs.existsSync(DIST_DIR) && (req.method === 'GET' || req.method === 'HEAD')) {
      let decodedPath = '/';
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch {
        decodedPath = '/';
      }
      const relPath = decodedPath.replace(/^\/+/, '');
      const target = path.resolve(DIST_DIR, relPath || 'index.html');
      const isInsideDist = target === DIST_DIR || target.startsWith(DIST_DIR + path.sep);

      if (isInsideDist && fs.existsSync(target) && fs.statSync(target).isFile()) {
        const ext = path.extname(target);
        const isImmutableAsset = relPath.startsWith('assets/');
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(target).pipe(res);
        return;
      }
      const indexFile = path.join(DIST_DIR, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(indexFile).pipe(res);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend build not found. Run `npm run build` or `npm run dev`.');
  });

  return { server, engine };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createAppServer({ autoStart: true });
  server.listen(port, host, () => {
    console.log(`ANVESH CAN IDS server listening on http://${host}:${port}`);
  });
}
