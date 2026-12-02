import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  buildConversationRelayTwiml,
  verifyTwilioSignature,
} from './twilio-crypto.mjs';
import {
  WELCOME_GREETING,
  CLUE_META,
  createSession,
  handleDtmf,
  handleInterrupt,
  handleVoicePrompt,
  chunkSpeechForRelay,
} from './npc-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function getPublicBaseUrls(req) {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:8080')
    .split(',')[0]
    .trim();
  const wsProto = proto === 'https' ? 'wss' : 'ws';
  return {
    httpBase: `${proto}://${host}`,
    wsUrl: `${wsProto}://${host}/ws/conversation-relay`,
  };
}

async function readRequestBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 256 * 1024) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createSignal47Server(options = {}) {
  const authToken = options.twilioAuthToken ?? process.env.TWILIO_AUTH_TOKEN ?? '';
  const voice = options.voice ?? process.env.CONVERSATION_RELAY_VOICE ?? 'Google.en-US-Journey-F';

  const sessions = new Map();
  const cockpitClients = new Set();

  function broadcastCockpit(eventType, payload) {
    const frame = JSON.stringify({
      type: eventType,
      at: new Date().toISOString(),
      ...payload,
    });
    for (const client of cockpitClients) {
      if (client.readyState === 1) {
        client.send(frame);
      }
    }
  }

  function snapshotSessions() {
    return Array.from(sessions.values())
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 12);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;

      if (req.method === 'GET' && pathname === '/api/health') {
        const { httpBase, wsUrl } = getPublicBaseUrls(req);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            status: 'ok',
            service: 'signal47-voice-npc',
            npc: 'Commander Mara Vance (Orbital Relay 47)',
            activeSessions: Array.from(sessions.values()).filter((s) => s.status === 'active').length,
            totalSessions: sessions.size,
            signatureMode: authToken ? 'strict-hmac-sha1' : 'demo-unsigned',
            llmMode: process.env.GEMINI_API_KEY ? 'gemini-2.5-flash-enriched' : 'deterministic-zero-key',
            endpoints: {
              twimlInbound: `${httpBase}/twiml/inbound`,
              conversationRelayWs: wsUrl,
              cockpitWs: wsUrl.replace('/ws/conversation-relay', '/ws/cockpit'),
            },
          })
        );
        return;
      }

      if (req.method === 'GET' && pathname === '/api/sessions') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ sessions: snapshotSessions(), cluesCatalog: CLUE_META }));
        return;
      }

      if (req.method === 'POST' && pathname === '/twiml/inbound') {
        const rawBody = await readRequestBody(req);
        const contentType = String(req.headers['content-type'] || '');
        const params = {};
        if (contentType.includes('application/x-www-form-urlencoded')) {
          const parsed = new URLSearchParams(rawBody);
          for (const [k, v] of parsed.entries()) {
            params[k] = v;
          }
        }
        const { httpBase, wsUrl } = getPublicBaseUrls(req);
        const fullWebhookUrl = `${httpBase}${pathname}${urlObj.search}`;
        const verification = verifyTwilioSignature({
          authToken,
          signature: req.headers['x-twilio-signature'],
          url: fullWebhookUrl,
          params,
        });

        if (!verification.valid) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Invalid Twilio signature', reason: verification.reason }));
          return;
        }

        const twiml = buildConversationRelayTwiml({
          wsUrl,
          welcomeGreeting: WELCOME_GREETING,
          voice,
          language: 'en-US',
        });

        res.writeHead(200, {
          'Content-Type': 'text/xml; charset=utf-8',
          'X-Signal47-Signature-Mode': verification.mode,
        });
        res.end(twiml);
        return;
      }

      if (req.method === 'GET') {
        const cleanPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, cleanPath);
        if (!resolved.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        try {
          const data = await fs.readFile(resolved);
          const ext = path.extname(resolved).toLowerCase();
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          res.end(data);
          return;
        } catch {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
      }

      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message || 'Internal Server Error' }));
    }
  });

  const relayWss = new WebSocketServer({ noServer: true });
  const cockpitWss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname === '/ws/conversation-relay') {
      relayWss.handleUpgrade(req, socket, head, (ws) => {
        relayWss.emit('connection', ws, req);
      });
    } else if (urlObj.pathname === '/ws/cockpit') {
      cockpitWss.handleUpgrade(req, socket, head, (ws) => {
        cockpitWss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  cockpitWss.on('connection', (ws) => {
    cockpitClients.add(ws);
    ws.send(
      JSON.stringify({
        type: 'init',
        sessions: snapshotSessions(),
        cluesCatalog: CLUE_META,
      })
    );
    ws.on('close', () => cockpitClients.delete(ws));
  });

  relayWss.on('connection', (ws) => {
    let activeSession = null;

    function emitSpeechAndMaybeEnd(result) {
      if (result.text) {
        const frames = chunkSpeechForRelay(result.text);
        for (const frame of frames) {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify(frame));
          }
        }
      }
      broadcastCockpit('session_update', {
        session: activeSession,
        lastSpeech: result.text || '',
        ending: result.shouldEnd ? activeSession.ending : null,
      });
      if (result.shouldEnd && ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            type: 'end',
            handoffData: JSON.stringify(result.handoffData),
          })
        );
      }
    }

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (msg.type === 'setup') {
        const sid = msg.callSid || `S47-${Date.now()}`;
        activeSession = createSession(sid, { from: msg.from || 'TWILIO-PSTN' });
        sessions.set(activeSession.callSid, activeSession);
        broadcastCockpit('session_started', {
          session: activeSession,
          wireEvent: { dir: 'in', frame: msg },
        });
        return;
      }

      if (!activeSession) {
        activeSession = createSession(`S47-AUTO-${Date.now()}`, { from: 'AUTO-ATTACH' });
        sessions.set(activeSession.callSid, activeSession);
      }

      broadcastCockpit('wire_frame', {
        callSid: activeSession.callSid,
        dir: 'in',
        frame: msg,
      });

      if (msg.type === 'interrupt') {
        handleInterrupt(activeSession, msg);
        broadcastCockpit('session_update', {
          session: activeSession,
          interrupted: true,
        });
        return;
      }

      if (msg.type === 'dtmf') {
        const result = handleDtmf(activeSession, msg.digit);
        emitSpeechAndMaybeEnd(result);
        return;
      }

      if (msg.type === 'prompt') {
        const result = await handleVoicePrompt(activeSession, msg.voicePrompt);
        emitSpeechAndMaybeEnd(result);
        return;
      }

      if (msg.type === 'error') {
        activeSession.transcript.push({
          at: new Date().toISOString(),
          speaker: 'system',
          kind: 'error',
          text: `Twilio Relay Error: ${msg.description || 'Unknown'}`,
        });
        broadcastCockpit('session_update', { session: activeSession });
      }
    });

    ws.on('close', () => {
      if (activeSession && activeSession.status === 'active') {
        activeSession.status = 'disconnected';
        activeSession.updatedAt = new Date().toISOString();
        broadcastCockpit('session_update', { session: activeSession });
      }
    });
  });

  return { server, sessions };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const { server } = createSignal47Server();
  server.listen(port, '0.0.0.0', () => {
    console.log(`[Signal 47] Orbital Relay Voice NPC listening on :${port}`);
  });
}
