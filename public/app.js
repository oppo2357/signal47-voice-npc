const $ = (id) => document.getElementById(id);

const DTMF_FREQS = {
  '1': [697, 1209],
  '2': [697, 1336],
  '3': [697, 1477],
  '4': [770, 1209],
  '5': [770, 1336],
  '6': [770, 1477],
  '7': [852, 1209],
  '8': [852, 1336],
  '9': [852, 1477],
  '*': [941, 1209],
  '0': [941, 1336],
  '#': [941, 1477],
};

let relayWs = null;
let cockpitWs = null;
let currentCallSid = null;
let currentSession = null;
let cluesCatalog = {};
let speakingBuffer = '';
let isSpeaking = false;
let lastSpokenUtterance = '';
let audioCtx = null;

function wsUrlFor(pathName) {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${pathName}`;
}

function playDtmfTone(digit) {
  const pair = DTMF_FREQS[digit];
  if (!pair) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    gain.connect(audioCtx.destination);
    for (const freq of pair) {
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(gain);
      osc.start(now);
      osc.stop(now + 0.15);
    }
  } catch {
    // Audio playback optional in headless/muted browsers
  }
}

function speakMara(text, session) {
  lastSpokenUtterance = text;
  if (!$('tts-toggle').checked || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = session?.npc?.voiceRate || 1.05;
    utter.pitch = session?.npc?.voicePitch || 1.02;
    utter.onstart = () => {
      isSpeaking = true;
      $('voice-state-label').textContent = 'TRANSMITTING';
    };
    utter.onend = () => {
      isSpeaking = false;
      $('voice-state-label').textContent = 'LISTENING';
    };
    utter.onerror = () => {
      isSpeaking = false;
      $('voice-state-label').textContent = 'LISTENING';
    };
    window.speechSynthesis.speak(utter);
  } catch {
    // Ignore TTS errors in restricted environments
  }
}

function logWire(dir, frame) {
  const el = $('wire-log');
  const line = `[${new Date().toISOString().slice(11, 19)}] ${dir.toUpperCase()} ${JSON.stringify(frame)}`;
  const prev = el.textContent.startsWith('//') ? [] : el.textContent.split('\n');
  prev.push(line);
  el.textContent = prev.slice(-28).join('\n');
  el.scrollTop = el.scrollHeight;
}

function renderSession(session) {
  if (!session) return;
  currentSession = session;

  $('call-sid-badge').textContent = `${session.callSid} · ${session.status.toUpperCase()}`;
  $('call-sid-badge').className =
    session.status === 'active'
      ? 'badge badge-ok'
      : session.ending === 'SIGNAL_LOST'
        ? 'badge badge-danger'
        : 'badge badge-cyan';

  const t = session.telemetry;
  $('val-o2').textContent = `${t.oxygenPct}%`;
  $('bar-o2').style.width = `${t.oxygenPct}%`;
  $('bar-o2').className = `bar-fill ${t.oxygenPct <= 22 ? 'bar-danger' : t.oxygenPct <= 40 ? 'bar-warn' : 'bar-ok'}`;

  $('val-temp').textContent = `${t.reactorTempK} K`;
  const tempPct = Math.min(100, Math.max(8, Math.round(((t.reactorTempK - 400) / 700) * 100)));
  $('bar-temp').style.width = `${tempPct}%`;
  $('bar-temp').className = `bar-fill ${t.reactorTempK >= 880 ? 'bar-danger' : t.reactorTempK >= 700 ? 'bar-warn' : 'bar-ok'}`;

  $('val-hull').textContent = `${t.hullIntegrityPct}%`;
  $('bar-hull').style.width = `${t.hullIntegrityPct}%`;

  $('val-trust').textContent = `${session.npc.trustScore} / 100`;
  $('bar-trust').style.width = `${session.npc.trustScore}%`;

  $('val-stress').textContent = session.npc.stressLevel.toUpperCase();
  $('val-stress').className =
    session.npc.stressLevel === 'calm'
      ? 'badge badge-ok'
      : session.npc.stressLevel === 'tense'
        ? 'badge badge-warn'
        : 'badge badge-danger';

  $('val-emotion').textContent = session.npc.emotion.toUpperCase();
  $('val-signal').textContent = `${t.signalDb} dBm`;
  $('val-interrupts').textContent = String(session.npc.interruptionsCount);

  // Update SVG Schematic & Breakers
  const b = session.breakers;
  $('svg-coolant').setAttribute('stroke', b.coolantLoop ? '#38bdf8' : '#475569');
  $('svg-reactor').setAttribute('stroke', b.coolantLoop ? '#10b981' : '#ef4444');
  $('reactor-stop-0').setAttribute('stop-color', b.coolantLoop ? '#10b981' : '#ef4444');

  $('svg-airlock').setAttribute('stroke', b.airlockSeal ? '#10b981' : '#ef4444');
  $('svg-airlock').setAttribute('fill', b.airlockSeal ? '#0d2620' : '#231217');
  $('svg-airlock-state').textContent = b.airlockSeal ? 'SEALED' : 'BREACH';
  $('svg-airlock-state').setAttribute('fill', b.airlockSeal ? '#34d399' : '#f87171');

  $('svg-beacon').setAttribute('fill', b.emergencyBeacon ? '#38bdf8' : '#475569');
  $('svg-beacon-wave').setAttribute('opacity', b.emergencyBeacon ? '0.9' : '0.15');

  $('svg-blackbox').setAttribute('stroke', b.blackboxDecrypted ? '#34d399' : '#f59e0b');
  $('svg-vault-state').textContent = b.blackboxDecrypted ? 'DECRYPTED' : 'LOCKED';
  $('svg-vault-state').setAttribute('fill', b.blackboxDecrypted ? '#34d399' : '#f59e0b');

  $('svg-thruster-top').setAttribute('fill', b.thrusterStabilized ? '#38bdf8' : '#475569');
  $('svg-thruster-bot').setAttribute('fill', b.thrusterStabilized ? '#38bdf8' : '#475569');

  const setBreakerRow = (elId, keyId, on, onText, offText) => {
    $(elId).textContent = on ? onText : offText;
    $(elId).className = on ? 'st-on' : 'st-off';
    const keyBtn = $(keyId);
    if (keyBtn) keyBtn.classList.toggle('active-breaker', Boolean(on));
  };

  setBreakerRow('st-coolant', 'key-1', b.coolantLoop, 'FLOW GREEN', 'OFFLINE');
  setBreakerRow('st-airlock', 'key-2', b.airlockSeal, 'SEALED', 'BREACHED');
  setBreakerRow('st-beacon', 'key-3', b.emergencyBeacon, '-42 dBm LOCK', 'WEAK');
  setBreakerRow('st-blackbox', 'key-4', b.blackboxDecrypted, 'DECRYPTED', 'ENCRYPTED');
  setBreakerRow('st-thrusters', 'key-9', b.thrusterStabilized, 'ALIGNED', 'DRIFTING');

  // Clues
  const cluesEl = $('clues-list');
  if (!session.clues.length) {
    cluesEl.innerHTML = '<li class="clue-empty">No anomalies logged yet. Talk to Mara or operate the ship breakers.</li>';
  } else {
    cluesEl.innerHTML = session.clues
      .map((id) => {
        const meta = cluesCatalog[id] || { title: id, summary: '' };
        return `<li><strong>${meta.title}</strong> — ${meta.summary}</li>`;
      })
      .join('');
  }

  // Transcript
  const feed = $('transcript-feed');
  feed.innerHTML = '';
  for (const entry of session.transcript) {
    const div = document.createElement('div');
    div.className =
      entry.speaker === 'mara'
        ? 'msg msg-mara'
        : entry.speaker === 'caller'
          ? 'msg msg-caller'
          : 'msg msg-system';
    const label =
      entry.speaker === 'mara'
        ? `MARA VANCE · ${(entry.emotion || '').toUpperCase()}`
        : entry.speaker === 'caller'
          ? `FLIGHT CONTROL · ${entry.kind.toUpperCase()}`
          : 'RELAY TELEMETRY';
    const head = document.createElement('div');
    head.className = 'msg-head';
    head.textContent = label;
    const body = document.createElement('div');
    body.textContent = entry.text;
    div.appendChild(head);
    div.appendChild(body);
    feed.appendChild(div);
  }
  feed.scrollTop = feed.scrollHeight;
}

function showEndingModal(handoffData) {
  const labels = {
    RESCUE_EXTRACTION: ['ENDING A // RESCUE EXTRACTION', 'Commander Mara Vance docked safely with Rescue Tug Helios-9.'],
    SABOTAGE_EXPOSED: ['ENDING B // SABOTAGE EXPOSED', 'Encrypted Valve B-7 Blackbox Proof beamed to Fleet Oversight!'],
    SIGNAL_LOST: ['ENDING C // SIGNAL LOST', 'Carrier wave dropped on Orbital Relay 47. Suit blackbox recorded final telemetry.'],
  };
  const [title, sub] = labels[handoffData.ending] || [handoffData.ending, 'Call ended cleanly.'];
  $('ending-title').textContent = title;
  $('ending-subtitle').textContent = sub;
  $('debrief-hash').textContent = handoffData.missionHash || '—';
  $('debrief-stats').textContent = `O2 ${handoffData.telemetry?.oxygenPct ?? 0}% · Trust ${handoffData.trustScore ?? 0}/100`;
  $('debrief-json').textContent = JSON.stringify(handoffData, null, 2);
  $('ending-modal').classList.remove('hidden');
}

// Keep this capability in memory for this page only.
const simulatorRoom = 's47-' + Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');

function connectCockpitSocket() {
  if (cockpitWs && cockpitWs.readyState <= 1) return;
  cockpitWs = new WebSocket(wsUrlFor('/ws/cockpit'), simulatorRoom);
  cockpitWs.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.cluesCatalog) cluesCatalog = msg.cluesCatalog;
    if (msg.type === 'init') {
      if (!currentCallSid && msg.sessions?.length) {
        renderSession(msg.sessions[0]);
      }
    } else if (msg.type === 'session_started' || msg.type === 'session_update') {
      if (!currentCallSid || msg.session.callSid === currentCallSid) {
        renderSession(msg.session);
      }
    }
  };
  cockpitWs.onclose = () => setTimeout(connectCockpitSocket, 2000);
}

function startRelayCall() {
  $('ending-modal').classList.add('hidden');
  if (relayWs && relayWs.readyState <= 1) {
    relayWs.close();
  }
  currentCallSid = `S47-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
  relayWs = new WebSocket(wsUrlFor('/ws/conversation-relay'), simulatorRoom);
  speakingBuffer = '';

  relayWs.onopen = () => {
    $('conn-dot').classList.add('live');
    $('voice-state-label').textContent = 'CONNECTED';
    const setupFrame = {
      type: 'setup',
      callSid: currentCallSid,
      from: 'BROWSER-FLIGHT-CONTROL',
      to: 'ORBITAL-RELAY-47',
    };
    relayWs.send(JSON.stringify(setupFrame));
    logWire('out', setupFrame);
  };

  relayWs.onmessage = (ev) => {
    const frame = JSON.parse(ev.data);
    logWire('in', frame);
    if (frame.type === 'text') {
      speakingBuffer += frame.token;
      if (frame.last) {
        const finalSpeech = speakingBuffer.trim();
        speakingBuffer = '';
        speakMara(finalSpeech, currentSession);
      }
    } else if (frame.type === 'end') {
      $('conn-dot').classList.remove('live');
      $('voice-state-label').textContent = 'ENDED';
      try {
        const handoff = JSON.parse(frame.handoffData || '{}');
        showEndingModal(handoff);
      } catch {
        // Ignore malformed handoff
      }
    }
  };

  relayWs.onclose = () => {
    $('conn-dot').classList.remove('live');
  };
}

function ensureConnectedThen(fn) {
  if (relayWs && relayWs.readyState === WebSocket.OPEN) {
    fn();
    return;
  }
  startRelayCall();
  const wait = setInterval(() => {
    if (relayWs && relayWs.readyState === WebSocket.OPEN) {
      clearInterval(wait);
      setTimeout(fn, 80);
    }
  }, 50);
}

function sendPrompt(text) {
  const clean = String(text || '').trim();
  if (!clean) return;
  ensureConnectedThen(() => {
    const frame = { type: 'prompt', voicePrompt: clean, lang: 'en-US', last: true };
    relayWs.send(JSON.stringify(frame));
    logWire('out', frame);
  });
}

function sendDtmf(digit) {
  playDtmfTone(digit);
  ensureConnectedThen(() => {
    const frame = { type: 'dtmf', digit: String(digit) };
    relayWs.send(JSON.stringify(frame));
    logWire('out', frame);
  });
}

function sendInterrupt() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  isSpeaking = false;
  ensureConnectedThen(() => {
    const frame = {
      type: 'interrupt',
      utteranceUntilInterrupt: (lastSpokenUtterance || 'telemetry alert').slice(0, 48),
      durationUntilInterruptMs: 1420,
    };
    relayWs.send(JSON.stringify(frame));
    logWire('out', frame);
    $('voice-state-label').textContent = 'INTERRUPTED';
  });
}

// Waveform animation loop
function drawWaveform() {
  const canvas = $('wave-canvas');
  const ctx = canvas.getContext('2d');
  let phase = 0;
  function tick() {
    ctx.fillStyle = '#060d19';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const active = isSpeaking || (currentSession && currentSession.status === 'active');
    const amp = isSpeaking ? 16 : active ? 5 : 2;
    const freq = currentSession?.npc?.stressLevel === 'panicked' ? 0.08 : 0.045;
    ctx.strokeStyle = isSpeaking ? '#38bdf8' : active ? '#10b981' : '#334155';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x < canvas.width; x += 2) {
      const env = Math.sin((x / canvas.width) * Math.PI);
      const y = canvas.height / 2 + Math.sin(x * freq + phase) * amp * env;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    phase += isSpeaking ? 0.24 : 0.07;
    requestAnimationFrame(tick);
  }
  tick();
}

// Push-to-Talk Web Speech Recognition
function setupMic() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $('btn-mic');
  if (!SpeechRec) {
    micBtn.title = 'Web Speech Recognition not supported in this browser; type below';
    micBtn.addEventListener('click', () => $('prompt-input').focus());
    return;
  }
  const rec = new SpeechRec();
  rec.lang = 'en-US';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.onstart = () => micBtn.classList.add('listening');
  rec.onend = () => micBtn.classList.remove('listening');
  rec.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript;
    if (transcript) {
      sendPrompt(transcript);
    }
  };
  micBtn.addEventListener('click', () => {
    if (isSpeaking) sendInterrupt();
    rec.start();
  });
}

async function init() {
  connectCockpitSocket();
  drawWaveform();
  setupMic();

  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    $('webhook-url-text').textContent = `POST ${data.endpoints.twimlInbound}`;
    $('ws-url-text').textContent = data.endpoints.conversationRelayWs;
  } catch {
    // Ignore health preview error
  }

  $('btn-start-call').addEventListener('click', startRelayCall);
  $('btn-reset-call').addEventListener('click', startRelayCall);
  $('btn-replay-modal').addEventListener('click', startRelayCall);
  $('btn-close-modal').addEventListener('click', () => $('ending-modal').classList.add('hidden'));
  $('btn-barge-in').addEventListener('click', sendInterrupt);

  $('voice-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('prompt-input');
    if (input.value.trim()) {
      sendPrompt(input.value);
      input.value = '';
    }
  });

  document.querySelectorAll('.chip').forEach((btn) => {
    btn.addEventListener('click', () => sendPrompt(btn.dataset.prompt));
  });

  document.querySelectorAll('.key-btn').forEach((btn) => {
    btn.addEventListener('click', () => sendDtmf(btn.dataset.digit));
  });
}

init();
