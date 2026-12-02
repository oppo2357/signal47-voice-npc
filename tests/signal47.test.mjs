import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createSignal47Server } from '../src/server.mjs';
import { computeTwilioSignature, verifyTwilioSignature } from '../src/twilio-crypto.mjs';

async function startTestServer(options = {}) {
  const { server } = createSignal47Server(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    baseHttp: `http://127.0.0.1:${port}`,
    baseWs: `ws://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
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
    const sig = computeTwilioSignature(authToken, webhookUrl, bodyParams);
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
  const cockpit = await connectWs(`${srv.baseWs}/ws/cockpit`);
  const relay = await connectWs(`${srv.baseWs}/ws/conversation-relay`);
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
