import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  buildConversationRelayTwiml,
  escapeXml,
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

function maskCallerId(raw) {
  const s = String(raw || '');
  if (!/\d{5,}/.test(s)) return s;
  return s.replace(/\d(?=\d{4})/g, '*');
}

function sanitizeSessionForBroadcast(session) {
  if (!session) return null;
  return {
    ...session,
    from: maskCallerId(session.from),
    transcript: Array.isArray(session.transcript) ? session.transcript.slice(-25) : [],
  };
}

export function createSignal47Server(options = {}) {
  const authToken = options.twilioAuthToken ?? process.env.TWILIO_AUTH_TOKEN ?? '';
  const origin = options.publicOrigin ?? process.env.SIGNAL47_PUBLIC_ORIGIN;
  let phoneUrls;
  if (authToken) {
    const base = new URL(origin || 'about:blank');
    if (base.protocol !== 'https:' || base.href !== base.origin + '/') {
      throw new Error('Set SIGNAL47_PUBLIC_ORIGIN to the public HTTPS origin for phone mode');
    }
    phoneUrls = { httpBase: base.origin, wsUrl: 'wss://' + base.host + '/ws/conversation-relay' };
  }
  const voice = options.voice ?? process.env.CONVERSATION_RELAY_VOICE ?? 'en-US-Journey-F';
  const ttsProvider = options.ttsProvider ?? process.env.CONVERSATION_RELAY_TTS_PROVIDER ?? 'Google';

  const sessions = new Map();
  const cockpitClients = new Set();
  // Per-tab capability negotiated as a WebSocket subprotocol, never in a URL.
  const rooms = new WeakMap();
  function roomFor(ws) {
    return !authToken && /^s47-[0-9a-f]{32}$/.test(ws.protocol) ? ws.protocol : null;
  }

  // Periodic TTL sweep to prevent unbounded session Map growth on Cloud Run
  const gcTimer = setInterval(() => {
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [k, s] of sessions.entries()) {
      if (Date.parse(s.updatedAt || '') < cutoff) {
        sessions.delete(k);
      }
    }
  }, 60_000);
  gcTimer.unref?.();

  function sendToRoom(room, eventType, payload) {
    // The public spectator UI is for simulator sessions only. Raw relay
    // frames can contain phone numbers, transcripts and call identifiers.
    if (!room || authToken) return;
    const safePayload = { ...payload };
    if (safePayload.session) {
      safePayload.session = sanitizeSessionForBroadcast(safePayload.session);
    }
    const frame = JSON.stringify({
      type: eventType,
      at: new Date().toISOString(),
      ...safePayload,
    });
    for (const client of cockpitClients) {
      if (roomFor(client) === room && client.readyState === 1) {
        client.send(frame);
      }
    }
  }

  function snapshotSessions(room) {
    if (!room || authToken) return [];
    return Array.from(sessions.values())
      .filter(session => rooms.get(session) === room)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 12)
      .map(sanitizeSessionForBroadcast);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;

      if (req.method === 'GET' && pathname === '/api/health') {
        const { httpBase, wsUrl } = phoneUrls ?? getPublicBaseUrls(req);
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
        const { httpBase, wsUrl } = phoneUrls ?? getPublicBaseUrls(req);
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
          ttsProvider,
          voice,
          language: 'en-US',
          actionUrl: `${httpBase}/twiml/handoff`,
        });

        res.writeHead(200, {
          'Content-Type': 'text/xml; charset=utf-8',
          'X-Signal47-Signature-Mode': verification.mode,
        });
        res.end(twiml);
        return;
      }

      if (req.method === 'POST' && pathname === '/twiml/handoff') {
        const rawBody = await readRequestBody(req);
        const params = Object.fromEntries(new URLSearchParams(rawBody));
        const { httpBase } = phoneUrls ?? getPublicBaseUrls(req);
        const verification = verifyTwilioSignature({
          authToken,
          signature: req.headers['x-twilio-signature'],
          url: `${httpBase}${pathname}${urlObj.search}`,
          params,
        });
        if (!verification.valid) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Invalid Twilio signature' }));
          return;
        }
        let handoff = {};
        try {
          handoff = JSON.parse(params.HandoffData || '{}');
        } catch {}
        const endingLabel = escapeXml(handoff.ending || 'MISSION_COMPLETE');
        const digest = escapeXml(String(handoff.missionHash || '').slice(0, 12));
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?>\n<Response><Say>Orbital Relay 47 debrief logged. Ending: ${endingLabel}. Verification digest ${digest}. Thank you for playing Signal 47.</Say></Response>`
        );
        return;
      }

      if (req.method === 'GET') {
        const cleanPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, cleanPath);
        if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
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

  const relayWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const cockpitWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname === '/ws/conversation-relay') {
      if (phoneUrls) {
        // Only the exact route generated by our TwiML is used. Accommodate
        // the upgrade's HTTPS form and Twilio's documented slash variant.
        const urls = [phoneUrls.wsUrl, phoneUrls.httpBase + '/ws/conversation-relay'];
        const valid = req.url === '/ws/conversation-relay' &&
          urls.flatMap(url => [url, url + '/']).some(url => verifyTwilioSignature({
            authToken, signature: req.headers['x-twilio-signature'], url, params: {},
          }).valid);
        if (!valid) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          return;
        }
      }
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
        sessions: snapshotSessions(roomFor(ws)),
        cluesCatalog: CLUE_META,
      })
    );
    ws.on('close', () => cockpitClients.delete(ws));
    ws.on('error', () => cockpitClients.delete(ws));
  });

  relayWss.on('connection', (ws) => {
    const room = roomFor(ws);
    const broadcastCockpit = (type, payload) => sendToRoom(room, type, payload);
    function remember(session) {
      if (room) rooms.set(session, room);
      sessions.set(room ? Symbol('simulator') : session.callSid, session);
    }
    let activeSession = null;
    let messageChain = Promise.resolve();
    let speech = new AbortController();

    function emitSpeechAndMaybeEnd(result) {
      if (result.text) {
        const frames = chunkSpeechForRelay(result.text);
        for (const frame of frames) {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify(result.shouldEnd ? { ...frame, interruptible: false } : frame));
          }
        }
      }
      broadcastCockpit('session_update', {
        session: activeSession,
        lastSpeech: result.text || '',
        ending: result.shouldEnd ? activeSession?.ending ?? null : null,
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

    async function handleRelayFrame(msg, signal) {
      if (ws.readyState !== 1 || (signal.aborted && msg.type === 'prompt')) return;

      // Interim recognition can change. Only the completed utterance
      // should spend oxygen. Simulator prompts may omit the last flag.
      if (msg.type === 'prompt' && (msg.last === false || !msg.voicePrompt?.trim?.())) return;

      if (msg.type === 'setup') {
        const sid = msg.callSid || `S47-${Date.now()}`;
        activeSession = createSession(sid, { from: msg.from || 'TWILIO-PSTN' });
        remember(activeSession);
        broadcastCockpit('session_started', {
          session: activeSession,
          wireEvent: { dir: 'in', frame: msg },
        });
        return;
      }

      if (!activeSession) {
        activeSession = createSession(`S47-AUTO-${Date.now()}`, { from: 'AUTO-ATTACH' });
        remember(activeSession);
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
        const result = await handleVoicePrompt(activeSession, msg.voicePrompt, signal);
        if (!signal.aborted) emitSpeechAndMaybeEnd(result);
        return;
      }

      if (msg.type === 'error') {
        activeSession.transcript.push({
          at: new Date().toISOString(),
          speaker: 'system',
          kind: 'error',
          text: `Twilio Relay Error: ${msg.description || 'Unknown'}`,
        });
        if (activeSession.transcript.length > 60) {
          activeSession.transcript = activeSession.transcript.slice(-60);
        }
        broadcastCockpit('session_update', { session: activeSession });
      }
    }

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      // Cancel network work immediately, while keeping game mutations ordered.
      if (msg.type === 'interrupt') {
        speech.abort();
        speech = new AbortController();
      }
      const signal = speech.signal;
      messageChain = messageChain.then(() => handleRelayFrame(msg, signal)).catch((err) => {
        console.error('[Signal 47] Relay frame error:', err?.message || err);
      });
    });

    ws.on('error', () => {});

    ws.on('close', () => {
      speech.abort();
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
