import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createSession, handleVoicePrompt } from '../src/npc-engine.mjs';
import { createSignal47Server } from '../src/server.mjs';
import { computeTwilioSignature, verifyTwilioSignature } from '../src/twilio-crypto.mjs';

async function startTestServer(options = {}) {
  const { server, sessions } = createSignal47Server({ publicOrigin: 'https://voice.example', ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    sessions,
    baseHttp: `http://127.0.0.1:${port}`,
    baseWs: `ws://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function connectWs(url, headers = {}, protocols = []) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols, { headers });
    const inbox = [];
    const waiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString('utf8'));
      if (waiters.length > 0) {
        const waiter = waiters.shift();
        waiter(parsed);
      } else {
        inbox.push(parsed);
      }
    });

    ws.once('open', () => {
      resolve({
        ws,
        send: (obj) => ws.send(JSON.stringify(obj)),
        nextFrame: (timeoutMs = 3000) =>
          new Promise((res, rej) => {
            if (inbox.length > 0) return res(inbox.shift());
            const timer = setTimeout(() => rej(new Error('Timed out waiting for WS frame')), timeoutMs);
            waiters.push((frame) => {
              clearTimeout(timer);
              res(frame);
            });
          }),
        collectTurn: async () => {
          const tokens = [];
          let endFrame = null;
          while (true) {
            const frame = await new Promise((res, rej) => {
              if (inbox.length > 0) return res(inbox.shift());
              const timer = setTimeout(() => rej(new Error('Turn timeout')), 3000);
              waiters.push((f) => {
                clearTimeout(timer);
                res(f);
              });
            });
            if (frame.type === 'text') {
              tokens.push(frame.token);
              if (frame.last) break;
            } else if (frame.type === 'end') {
              endFrame = frame;
              break;
            }
          }
          // Briefly check if an immediate `end` frame follows `last: true`
          await new Promise((r) => setTimeout(r, 40));
          while (inbox.length > 0) {
            const extra = inbox.shift();
            if (extra.type === 'end') endFrame = extra;
          }
          return { text: tokens.join(''), endFrame };
        },
        close: () =>
          new Promise((resolve) => {
            if (ws.readyState === WebSocket.CLOSED) return resolve();
            ws.once('close', resolve);
            ws.close();
          }),
      });
    });

    ws.once('error', reject);
  });
}

test('Ready systems still require an affirmative ending order', async () => {
  process.env.SIGNAL47_DISABLE_LLM = '1';
  for (const prompt of ['Do not dock', 'Don’t transmit yet', 'Is Helios ready to dock?',
    'Stop the oxygen leak', 'Report docking status', 'What did Fleet Oversight say',
    'Hold off on extraction', 'Never broadcast the evidence', 'Do we have clearance to dock']) {
    const s = createSession('hold');
    Object.assign(s.breakers, { coolantLoop: true, airlockSeal: true, emergencyBeacon: true, blackboxDecrypted: true });
    const reply = await handleVoicePrompt(s, prompt);
    assert.ok(!reply.shouldEnd, prompt);
  }
});

test('Oxygen questions and negative orders preserve the current seal state', async () => {
  process.env.SIGNAL47_DISABLE_LLM = '1';
  for (const question of ['How much oxygen have you got left?', 'Check O2 level', 'Do not seal the airlock']) {
    const session = createSession('air-check');
    const report = await handleVoicePrompt(session, question);
    assert.equal(session.breakers.airlockSeal, false);
    assert.ok(report.text.includes(session.telemetry.oxygenPct + ' percent'));
    await handleVoicePrompt(session, 'Seal airlock B');
    assert.equal(session.breakers.airlockSeal, true);
    const after = await handleVoicePrompt(session, question);
    assert.match(after.text, /is sealed/);
  }
});

test('Partial speech does not consume a turn or issue a command', async () => {
  process.env.SIGNAL47_DISABLE_LLM = '1';
  const srv = await startTestServer({ twilioAuthToken: '' });
  const relay = await connectWs(srv.baseWs + '/ws/conversation-relay');
  try {
    relay.send({ type: 'setup', callSid: 'partial-test' });
    relay.send({ type: 'prompt', voicePrompt: 'wait', last: false });
    relay.send({ type: 'prompt', voicePrompt: 'wait for', last: false });
    relay.send({ type: 'prompt', voicePrompt: '  ', last: true });
    relay.send({ type: 'dtmf', digit: '1' });
    await relay.collectTurn();
    assert.equal(srv.sessions.get('partial-test').turnCount, 1);
    relay.send({ type: 'prompt', voicePrompt: 'What is our status?', last: true });
    await relay.collectTurn();
    assert.equal(srv.sessions.get('partial-test').turnCount, 2);
  } finally {
    await relay.close();
    await srv.close();
  }
});

function simulateSlowModel(t) {
  const env = { ...process.env };
  t.after(() => {
    for (const key of ['GEMINI_API_KEY', 'SIGNAL47_DISABLE_LLM']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });
  process.env.GEMINI_API_KEY = 'offline-fixture';
  process.env.SIGNAL47_DISABLE_LLM = '0';
  const started = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve, reject) => {
    started.resolve(signal);
    const timer = setTimeout(() => resolve({
      ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Obsolete radio reply' }] } }] }),
    }), 600);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }));
  return started.promise;
}

test('Disconnect aborts pending speech and leaves no phantom reply', {timeout: 5000}, async t => {
  const started = simulateSlowModel(t);
  const srv = await startTestServer({ twilioAuthToken: '' });
  const relay = await connectWs(srv.baseWs + '/ws/conversation-relay');
  try {
    relay.send({ type: 'setup', callSid: 'hangup' });
    relay.send({ type: 'prompt', voicePrompt: 'What is our status?', last: true });
    const signal = await started;
    const aborted = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await relay.close();
    await aborted;
    await new Promise(resolve => setImmediate(resolve));
    const session = srv.sessions.get('hangup');
    assert.equal(session.status, 'disconnected');
    assert.equal(session.transcript.some(row => row.kind === 'reply' && row.speaker === 'mara'), false);
  } finally {
    await relay.close();
    await srv.close();
  }
});

test('Interruption cancels pending model speech before processing the next key', {timeout: 5000}, async t => {
  const started = simulateSlowModel(t);
  const srv = await startTestServer({ twilioAuthToken: '' });
  const relay = await connectWs(srv.baseWs + '/ws/conversation-relay');
  try {
    relay.send({ type: 'setup', callSid: 'slow-model' });
    relay.send({ type: 'prompt', voicePrompt: 'What is our status?', last: true });
    const signal = await started;
    relay.send({ type: 'interrupt', utteranceUntilInterrupt: 'Stand by' });
    relay.send({ type: 'dtmf', digit: '1' });
    const turn = await relay.collectTurn();
    assert.ok(signal.aborted);
    assert.ok(turn.text.length > 0);
    assert.doesNotMatch(turn.text, /Obsolete/);
    const session = srv.sessions.get('slow-model');
    assert.equal(session.npc.interruptionsCount, 1);
    const replies = session.transcript.filter(row => row.kind === 'reply' && row.speaker === 'mara');
    assert.equal(replies.length, 1);
    assert.equal(session.breakers.coolantLoop, true);
    assert.equal(replies[0].text, turn.text.trim());
  } finally {
    await relay.close();
    await srv.close();
  }
});

test('Phone mode requires a fixed HTTPS origin', () => {
  for (const publicOrigin of ['', 'http://voice.example', 'https://voice.example/path']) {
    assert.throws(() => createSignal47Server({ twilioAuthToken: 'fixture-token', publicOrigin }), /PUBLIC_ORIGIN/);
  }
});

test('Only signed upgrades for the configured relay are accepted in phone mode', async () => {
  const token = 'fixture-token';
  const srv = await startTestServer({ twilioAuthToken: token });
  const path = '/ws/conversation-relay';
  const headers = url => ({ 'X-Twilio-Signature': computeTwilioSignature(token, url) });
  try {
    for (const h of [{}, headers('https://voice.example/twiml/inbound'),
      { ...headers('wss://other.example' + path), 'X-Forwarded-Host': 'other.example' }]) {
      await assert.rejects(connectWs(srv.baseWs + path, h), /403/);
    }
    await assert.rejects(connectWs(srv.baseWs + path + '?extra=1', headers('wss://voice.example' + path)), /403/);
    assert.equal(srv.sessions.size, 0);
    for (const scheme of ['https:', 'wss:']) {
      for (const suffix of ['', '/']) {
        const client = await connectWs(srv.baseWs + path, headers(scheme + '//voice.example' + path + suffix));
        await client.close();
      }
    }
  } finally {
    await srv.close();
  }
});

test('Phone mode keeps call metadata out of public snapshots and live events', async () => {
  const srv = await startTestServer({ twilioAuthToken: 'fixture-token' });
  const cockpit = await connectWs(srv.baseWs + '/ws/cockpit');
  const relay = await connectWs(srv.baseWs + '/ws/conversation-relay', {
    'X-Twilio-Signature': computeTwilioSignature('fixture-token', 'wss://voice.example/ws/conversation-relay'),
  });
  try {
    await cockpit.nextFrame();
    const events = [];
    cockpit.ws.on('message', data => events.push(data.toString()));
    relay.send({ type: 'setup', callSid: 'private-test', from: 'private-caller' });
    relay.send({ type: 'dtmf', digit: '1' });
    await relay.collectTurn();
    assert.ok(srv.sessions.has('private-test'));
    const snapshot = await (await fetch(srv.baseHttp + '/api/sessions')).json();
    assert.deepEqual(snapshot.sessions, []);
    assert.equal(events.length, 0);
  } finally {
    await relay.close();
    await cockpit.close();
    await srv.close();
  }
});

test('1. Constant-time X-Twilio-Signature HMAC-SHA1 verification', () => {
  const token = 'test_auth_token_signal47';
  const url = 'https://signal47.example.run.app/twiml/inbound';
  const params = { CallSid: 'CA123456', From: '+14155550199', To: '+14155550100' };
  const sig = computeTwilioSignature(token, url, params);

  assert.equal(verifyTwilioSignature({ authToken: token, signature: sig, url, params }).valid, true);
  assert.equal(verifyTwilioSignature({ authToken: token, signature: `${sig}X`, url, params }).valid, false);
  assert.equal(verifyTwilioSignature({ authToken: token, signature: '', url, params }).valid, false);
  assert.equal(verifyTwilioSignature({ authToken: '', signature: '', url, params }).mode, 'demo-unsigned');
});

test('2. POST /twiml/inbound returns valid ConversationRelay TwiML & enforces signature when configured', async () => {
  const authToken = 'secret_s47_token';
  const srv = await startTestServer({ twilioAuthToken: authToken });
  try {
    const webhookUrl = `${srv.baseHttp}/twiml/inbound`;
    const bodyParams = { CallSid: 'CA998877', From: '+15550001111' };
    const encoded = new URLSearchParams(bodyParams).toString();

    // Reject unsigned request in strict mode
    const badRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: encoded,
    });
    assert.equal(badRes.status, 403);

    // Accept valid HMAC-SHA1 signature
    const sig = computeTwilioSignature(authToken, 'https://voice.example/twiml/inbound', bodyParams);
    const okRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Twilio-Signature': sig,
      },
      body: encoded,
    });
    assert.equal(okRes.status, 200);
    const xml = await okRes.text();
    assert.match(xml, /<ConversationRelay /);
    assert.ok(xml.includes('wss://voice.example/ws/conversation-relay'));
    assert.match(xml, /dtmfDetection="true"/);
    assert.match(xml, /interruptible="true"/);
    assert.match(xml, /\/ws\/conversation-relay/);
  } finally {
    await srv.close();
  }
});

test('3. Ending A (RESCUE_EXTRACTION): DTMF ship panel 1-2-3-9 + voice dock order + cockpit live sync', async () => {
  process.env.SIGNAL47_DISABLE_LLM = '1';
  const srv = await startTestServer({ twilioAuthToken: '' });
  const room = 's47-' + 'a'.repeat(32);
  const cockpit = await connectWs(srv.baseWs + '/ws/cockpit', {}, room);
  const relay = await connectWs(srv.baseWs + '/ws/conversation-relay', {}, room);
  try {
    const initFrame = await cockpit.nextFrame();
    assert.equal(initFrame.type, 'init');

    relay.send({ type: 'setup', callSid: 'CA-RESCUE-001', from: '+14155550147' });
    const started = await cockpit.nextFrame();
    assert.equal(started.type, 'session_started');
    assert.equal(started.session.callSid, 'CA-RESCUE-001');

    relay.send({ type: 'dtmf', digit: '1' });
    const t1 = await relay.collectTurn();
    assert.match(t1.text, /coolant/i);

    relay.send({ type: 'dtmf', digit: '2' });
    const t2 = await relay.collectTurn();
    assert.match(t2.text, /Airlock B/i);

    relay.send({ type: 'dtmf', digit: '3' });
    const t3 = await relay.collectTurn();
    assert.match(t3.text, /Helios-9/i);

    relay.send({ type: 'dtmf', digit: '9' });
    const t4 = await relay.collectTurn();
    assert.match(t4.text, /thrusters/i);

    relay.send({ type: 'prompt', voicePrompt: 'Clear to dock and extract now, Commander!' });
    const finalTurn = await relay.collectTurn();
    assert.match(finalTurn.text, /Hard dock confirmed/i);
    assert.ok(finalTurn.endFrame, 'Expected ConversationRelay end frame');
    const handoff = JSON.parse(finalTurn.endFrame.handoffData);
    assert.equal(handoff.ending, 'RESCUE_EXTRACTION');
    assert.match(handoff.missionHash, /^S47-[A-F0-9]{12}$/);
  } finally {
    await relay.close();
    await cockpit.close();
    await srv.close();
  }
});

test('4. Ending B (SABOTAGE_EXPOSED): Barge-in interrupt reaction + multi-digit DTMF 7-4-9 override + evidence broadcast', async () => {
  process.env.SIGNAL47_DISABLE_LLM = '1';
  const srv = await startTestServer({ twilioAuthToken: '' });
  const relay = await connectWs(`${srv.baseWs}/ws/conversation-relay`);
  try {
    relay.send({ type: 'setup', callSid: 'CA-SABOTAGE-002', from: '+14155550247' });

    // Caller interrupts Commander Mara mid-sentence
    relay.send({
      type: 'interrupt',
      utteranceUntilInterrupt: 'my reactor is spiking past 860',
      durationUntilInterruptMs: 1840,
    });

    // Punch hidden cipher 7 -> 4 -> 9
    relay.send({ type: 'dtmf', digit: '7' });
    const d7 = await relay.collectTurn();
    assert.match(d7.text, /cutting my readout|channel/i);

    relay.send({ type: 'dtmf', digit: '4' });
    await relay.collectTurn();

    relay.send({ type: 'dtmf', digit: '9' });
    const d9 = await relay.collectTurn();
    assert.match(d9.text, /7-4-9|Director Kael|Valve B-7/i);

    relay.send({ type: 'prompt', voicePrompt: 'Transmit the sabotage evidence to Fleet Oversight right now!' });
    const finalTurn = await relay.collectTurn();
    assert.match(finalTurn.text, /Fleet Oversight/i);
    assert.ok(finalTurn.endFrame);
    const handoff = JSON.parse(finalTurn.endFrame.handoffData);
    assert.equal(handoff.ending, 'SABOTAGE_EXPOSED');
    assert.equal(handoff.interruptionsCount, 1);
    assert.ok(handoff.cluesDiscovered.length >= 2);
  } finally {
    await relay.close();
    await srv.close();
  }
});

test('5. Ending C (SIGNAL_LOST): Unsealed hypoxia depletion triggers dramatic sign-off & end frame', async () => {
  process.env.SIGNAL47_DISABLE_LLM = '1';
  const srv = await startTestServer({ twilioAuthToken: '' });
  const relay = await connectWs(`${srv.baseWs}/ws/conversation-relay`);
  try {
    relay.send({ type: 'setup', callSid: 'CA-LOST-003', from: '+14155550347' });

    let endFrame = null;
    for (let i = 0; i < 10; i++) {
      relay.send({ type: 'prompt', voicePrompt: 'Wait, hold on, let me check another manual first.' });
      const turn = await relay.collectTurn();
      if (turn.endFrame) {
        endFrame = turn.endFrame;
        break;
      }
    }
    assert.ok(endFrame, 'Expected SIGNAL_LOST end frame after oxygen exhaustion');
    const handoff = JSON.parse(endFrame.handoffData);
    assert.equal(handoff.ending, 'SIGNAL_LOST');
    assert.equal(handoff.telemetry.oxygenPct, 0);
  } finally {
    await relay.close();
    await srv.close();
  }
});

test('simulator: private live events, reconnect history and identical call IDs in separate tabs', async () => {
  const srv = await startTestServer({ twilioAuthToken: '' });
  const sockets = [];
  async function open(path, id) {
    const conn = await connectWs(srv.baseWs + '/ws/' + path, {}, id ? 's47-' + id.repeat(32) : []);
    sockets.push(conn);
    return conn;
  }
  try {
    const a = await open('cockpit', 'a');
    const b = await open('cockpit', 'b');
    const guest = await open('cockpit');
    for (const c of [a,b,guest]) assert.deepEqual((await c.nextFrame()).sessions, []);
    const first = await open('conversation-relay', 'a');
    first.send({ type: 'setup', callSid: 'shared-id', from: '1111' });
    assert.equal((await a.nextFrame()).type, 'session_started');
    const second = await open('conversation-relay', 'b');
    second.send({ type: 'setup', callSid: 'shared-id', from: '2222' });
    const own = await b.nextFrame();
    assert.equal(own.type, 'session_started');
    assert.match(own.session.from, /2222$/);
    const reconnect = await open('cockpit', 'a');
    const history = (await reconnect.nextFrame()).sessions;
    assert.equal(history.length, 1);
    assert.match(history[0].from, /1111$/);
    const fresh = await open('cockpit', 'c');
    assert.deepEqual((await fresh.nextFrame()).sessions, []);
    assert.deepEqual((await (await fetch(srv.baseHttp + '/api/sessions')).json()).sessions, []);
    await assert.rejects(guest.nextFrame(150), /Timed out/);
  } finally {
    await Promise.all(sockets.map(s => s.close()));
    await srv.close();
  }
});
