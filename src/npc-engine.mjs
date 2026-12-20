import crypto from 'node:crypto';

export const WELCOME_GREETING =
  'Mayday, Mayday — this is Commander Mara Vance aboard Orbital Relay 47. If anyone on Ground Flight Control can hear this relay, my reactor is spiking past 860 Kelvin and Airlock B is bleeding oxygen. Stay on the line — talk to me or hit your keypad breakers 1 through 4!';

export const CLUE_META = {
  MICROMETEORITE_MISMATCH: {
    id: 'MICROMETEORITE_MISMATCH',
    title: 'Impact Telemetry Mismatch',
    summary: 'External hull sensors logged zero orbital debris signatures at T-04:00.',
  },
  VALVE_B7_MANUAL_OVERRIDE: {
    id: 'VALVE_B7_MANUAL_OVERRIDE',
    title: 'Bulkhead Valve B-7 Override',
    summary: 'Airlock B depressurization originated from an authenticated remote command, not an impact.',
  },
  DIRECTOR_KAEL_CIPHER: {
    id: 'DIRECTOR_KAEL_CIPHER',
    title: 'Ground Console Cipher 7-4-9',
    summary: 'Blackbox flight log signed by Ground Director Kael minutes before comms blackout.',
  },
  TUG_LOCK_CONFIRMED: {
    id: 'TUG_LOCK_CONFIRMED',
    title: 'Orbital Tug Vector Locked',
    summary: 'Emergency transponder + stabilized docking collar locked onto Rescue Tug Helios-9.',
  },
};

export function createSession(callSid, options = {}) {
  const now = new Date().toISOString();
  return {
    callSid: callSid || `S47-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
    from: options.from || 'GROUND-CONTROL-SIM',
    startedAt: now,
    updatedAt: now,
    turnCount: 0,
    status: 'active',
    telemetry: {
      oxygenPct: 38,
      hullIntegrityPct: 62,
      reactorTempK: 865,
      signalDb: -78,
    },
    breakers: {
      coolantLoop: false,
      airlockSeal: false,
      emergencyBeacon: false,
      blackboxDecrypted: false,
      thrusterStabilized: false,
    },
    npc: {
      name: 'Commander Mara Vance',
      station: 'Orbital Relay 47',
      trustScore: 48,
      stressLevel: 'critical',
      emotion: 'guarded',
      voiceRate: 1.06,
      voicePitch: 1.02,
      interruptionsCount: 0,
      lastInterruptSnippet: null,
      pendingInterruptReaction: null,
    },
    dtmfBuffer: '',
    clues: [],
    ending: null,
    missionHash: null,
    transcript: [
      {
        at: now,
        speaker: 'mara',
        kind: 'greeting',
        text: WELCOME_GREETING,
        emotion: 'guarded',
      },
    ],
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function addClue(session, clueId) {
  if (!session.clues.includes(clueId) && CLUE_META[clueId]) {
    session.clues.push(clueId);
    return true;
  }
  return false;
}

function recomputeNpcAffect(session) {
  const { oxygenPct, reactorTempK, hullIntegrityPct } = session.telemetry;
  const { trustScore, interruptionsCount } = session.npc;

  let stress = 'tense';
  if (oxygenPct <= 14 || hullIntegrityPct <= 25 || reactorTempK >= 960) {
    stress = 'panicked';
  } else if (oxygenPct <= 28 || reactorTempK >= 860 || interruptionsCount >= 3) {
    stress = 'critical';
  } else if (
    session.breakers.coolantLoop &&
    session.breakers.airlockSeal &&
    oxygenPct >= 20
  ) {
    stress = 'calm';
  }

  let emotion = session.npc.emotion;
  if (session.ending === 'RESCUE_EXTRACTION') {
    emotion = 'relieved';
  } else if (session.ending === 'SABOTAGE_EXPOSED') {
    emotion = 'determined';
  } else if (session.ending === 'SIGNAL_LOST') {
    emotion = 'fading';
  } else if (stress === 'panicked') {
    emotion = 'shaken';
  } else if (trustScore >= 72) {
    emotion = 'determined';
  } else if (trustScore <= 30) {
    emotion = 'betrayed';
  } else if (stress === 'calm') {
    emotion = 'focused';
  } else {
    emotion = 'guarded';
  }

  session.npc.stressLevel = stress;
  session.npc.emotion = emotion;
  session.npc.voiceRate =
    stress === 'panicked' ? 1.16 : stress === 'critical' ? 1.08 : stress === 'calm' ? 0.96 : 1.02;
  session.npc.voicePitch =
    stress === 'panicked' ? 1.08 : stress === 'calm' ? 0.98 : 1.02;
}

function advanceShipPhysics(session, { lightTick = false } = {}) {
  const t = session.telemetry;
  const b = session.breakers;

  const o2Drain = b.airlockSeal ? (lightTick ? 0 : 1) : lightTick ? 2 : 5;
  t.oxygenPct = clamp(t.oxygenPct - o2Drain, 0, 100);

  if (b.coolantLoop) {
    t.reactorTempK = clamp(t.reactorTempK - (lightTick ? 25 : 55), 460, 1200);
  } else {
    t.reactorTempK = clamp(t.reactorTempK + (lightTick ? 15 : 35), 460, 1200);
  }

  if (t.reactorTempK >= 930) {
    t.hullIntegrityPct = clamp(t.hullIntegrityPct - (lightTick ? 4 : 9), 0, 100);
  } else if (b.coolantLoop && b.airlockSeal && b.thrusterStabilized) {
    t.hullIntegrityPct = clamp(t.hullIntegrityPct + 1, 0, 100);
  }

  t.signalDb = b.emergencyBeacon ? -42 : -78;
}

function finalizeEnding(session, endingCode) {
  session.ending = endingCode;
  session.status = 'ended';
  session.updatedAt = new Date().toISOString();
  recomputeNpcAffect(session);

  const digestInput = JSON.stringify({
    callSid: session.callSid,
    ending: endingCode,
    turnCount: session.turnCount,
    telemetry: session.telemetry,
    breakers: session.breakers,
    trustScore: session.npc.trustScore,
    clues: session.clues,
  });
  session.missionHash = `S47-${crypto.createHash('sha256').update(digestInput).digest('hex').slice(0, 12).toUpperCase()}`;

  return {
    ending: endingCode,
    missionHash: session.missionHash,
    callSid: session.callSid,
    turns: session.turnCount,
    telemetry: { ...session.telemetry },
    breakers: { ...session.breakers },
    trustScore: session.npc.trustScore,
    interruptionsCount: session.npc.interruptionsCount,
    cluesDiscovered: session.clues.map((id) => CLUE_META[id]?.title || id),
  };
}

function checkFailureEnding(session) {
  if (session.telemetry.oxygenPct <= 0) {
    const handoff = finalizeEnding(session, 'SIGNAL_LOST');
    const text =
      'Airlock scrubbers just flatlined... oxygen is at zero percent. Tell Fleet Oversight to pull the Valve B-7 log from my suit recorder. Mara Vance, signing off Relay 47.';
    return { text, shouldEnd: true, handoffData: handoff };
  }
  if (session.telemetry.hullIntegrityPct <= 0) {
    const handoff = finalizeEnding(session, 'SIGNAL_LOST');
    const text =
      'Reactor containment failed — bulkheads are buckling across Deck 2! Carrier wave dropping out — get the blackbox off the debris field!';
    return { text, shouldEnd: true, handoffData: handoff };
  }
  return null;
}

function consumeInterruptPrefix(session) {
  const reaction = session.npc.pendingInterruptReaction;
  session.npc.pendingInterruptReaction = null;
  return reaction ? `${reaction} ` : '';
}

/**
 * Records a Twilio ConversationRelay barge-in `interrupt` event.
 * Mara remembers what was cut off and adapts her next line & stress in character.
 */
export function handleInterrupt(session, payload = {}) {
  if (session.status !== 'active') {
    return { acknowledged: false, session };
  }
  const snippet = String(payload.utteranceUntilInterrupt || '').trim().slice(0, 80);
  session.npc.interruptionsCount += 1;
  session.npc.lastInterruptSnippet = snippet || '(mid-transmission)';
  session.updatedAt = new Date().toISOString();

  if (session.telemetry.oxygenPct <= 24 || session.npc.interruptionsCount >= 3) {
    session.npc.trustScore = clamp(session.npc.trustScore - 4, 0, 100);
    session.npc.pendingInterruptReaction =
      'Whoa, hold on, you cut right across my telemetry warning — give it to me straight!';
  } else {
    session.npc.pendingInterruptReaction =
      'Copy, cutting my readout — you have the channel, Flight.';
  }

  recomputeNpcAffect(session);
  session.transcript.push({
    at: session.updatedAt,
    speaker: 'system',
    kind: 'interrupt',
    text: `Caller barged in${snippet ? ` after "${snippet}"` : ''}. Mara interruption count: ${session.npc.interruptionsCount}.`,
    emotion: session.npc.emotion,
  });

  return { acknowledged: true, session };
}

/**
 * Handles physical Ship Control Panel keypresses via Twilio DTMF (`{"type":"dtmf","digit":"..."}`).
 */
export function handleDtmf(session, digitRaw) {
  if (session.status !== 'active') {
    return { text: '', shouldEnd: false, handoffData: null };
  }
  const digit = String(digitRaw || '').trim().slice(0, 1);
  if (!digit) {
    return { text: '', shouldEnd: false, handoffData: null };
  }

  session.turnCount += 1;
  session.updatedAt = new Date().toISOString();
  session.dtmfBuffer = `${session.dtmfBuffer}${digit}`.slice(-6);

  session.transcript.push({
    at: session.updatedAt,
    speaker: 'caller',
    kind: 'dtmf',
    text: `[DTMF KEY ${digit}]`,
  });

  const prefix = consumeInterruptPrefix(session);
  let reply = '';

  // Multi-digit Blackbox Cipher 7-4-9 unlocks the hidden sabotage dossier!
  if (session.dtmfBuffer.endsWith('749')) {
    session.breakers.blackboxDecrypted = true;
    addClue(session, 'VALVE_B7_MANUAL_OVERRIDE');
    addClue(session, 'DIRECTOR_KAEL_CIPHER');
    session.npc.trustScore = clamp(session.npc.trustScore + 18, 0, 100);
    advanceShipPhysics(session, { lightTick: true });
    reply =
      'Hold everything — code 7-4-9 just unlocked the encrypted flight blackbox! Oh my god... Bulkhead Valve B-7 was purged remotely from Director Kael’s ground console four minutes before the debris alert! Boost Breaker 3 and tell me to transmit this evidence to Fleet Oversight!';
  } else if (digit === '1') {
    if (!session.breakers.coolantLoop) {
      session.breakers.coolantLoop = true;
      session.npc.trustScore = clamp(session.npc.trustScore + 10, 0, 100);
      advanceShipPhysics(session, { lightTick: true });
      reply = `Breaker 1 engaged — liquid coolant is flooding Reactor Deck 2! Core temperature just dropped to ${session.telemetry.reactorTempK} Kelvin. Now hit Breaker 2 to slam the Airlock B bulkhead before my oxygen bleeds out!`;
    } else {
      advanceShipPhysics(session, { lightTick: true });
      reply = `Coolant Loop 1 is already locked green at ${session.telemetry.reactorTempK} Kelvin. Focus on Airlock Seal 2 or Emergency Beacon 3!`;
    }
  } else if (digit === '2') {
    if (!session.breakers.airlockSeal) {
      session.breakers.airlockSeal = true;
      session.npc.trustScore = clamp(session.npc.trustScore + 10, 0, 100);
      addClue(session, 'MICROMETEORITE_MISMATCH');
      advanceShipPhysics(session, { lightTick: true });
      reply = `Airlock B outer bulkhead just slammed shut! Oxygen loss stabilized at ${session.telemetry.oxygenPct} percent. Wait — closing the hatch triggered a hull log: zero micrometeorite debris hit us. That breach came from inside the valve controller!`;
    } else {
      advanceShipPhysics(session, { lightTick: true });
      reply = `Airlock B is already sealed tight with oxygen holding at ${session.telemetry.oxygenPct} percent.`;
    }
  } else if (digit === '3') {
    if (!session.breakers.emergencyBeacon) {
      session.breakers.emergencyBeacon = true;
      session.telemetry.oxygenPct = clamp(session.telemetry.oxygenPct - 3, 0, 100);
      session.npc.trustScore = clamp(session.npc.trustScore + 8, 0, 100);
      advanceShipPhysics(session, { lightTick: true });
      reply =
        'Emergency Beacon 3 is roaring at minus 42 decibels — Rescue Tug Helios-9 just pinged our transponder! Hit Breaker 9 to stabilize the docking thrusters, or check Blackbox 4 if you think this breach was sabotage.';
    } else {
      advanceShipPhysics(session, { lightTick: true });
      reply = 'Emergency Beacon 3 is already broadcasting at full orbital gain.';
    }
  } else if (digit === '4') {
    advanceShipPhysics(session, { lightTick: true });
    if (session.breakers.blackboxDecrypted) {
      reply =
        'The blackbox sabotage log is already decrypted and queued. Say transmit evidence to beam Director Kael’s Valve B-7 override straight to Fleet Oversight!';
    } else if (session.npc.trustScore >= 68) {
      session.breakers.blackboxDecrypted = true;
      addClue(session, 'VALVE_B7_MANUAL_OVERRIDE');
      addClue(session, 'DIRECTOR_KAEL_CIPHER');
      reply =
        'You’ve earned my trust — I’m keying my captain’s token into Breaker 4 now! Wait... the blackbox shows Bulkhead Valve B-7 was opened remotely from Ground Director Kael’s console! Say transmit evidence to broadcast this to Fleet Oversight!';
    } else {
      addClue(session, 'DIRECTOR_KAEL_CIPHER');
      reply =
        'Breaker 4 rejected the read — Blackbox Vault is cipher-locked! Either earn my trust by stabilizing life support first, or punch the 3-digit maintenance override code 7, 4, 9 on your keypad!';
    }
  } else if (digit === '9') {
    if (!session.breakers.thrusterStabilized) {
      session.breakers.thrusterStabilized = true;
      session.npc.trustScore = clamp(session.npc.trustScore + 8, 0, 100);
      addClue(session, 'TUG_LOCK_CONFIRMED');
      advanceShipPhysics(session, { lightTick: true });
      reply =
        'Attitude thrusters fired — station spin is zeroed and the docking collar is aligned with Helios-9! ';
      if (session.breakers.coolantLoop && session.breakers.airlockSeal && session.breakers.emergencyBeacon) {
        reply += 'All extraction systems are green — give the order to dock and extract!';
      } else {
        reply += 'Finish stabilizing coolant, airlock, and beacon so Helios-9 can dock safely.';
      }
    } else {
      advanceShipPhysics(session, { lightTick: true });
      reply = 'Attitude thrusters are already holding zero roll.';
    }
  } else if (digit === '0') {
    advanceShipPhysics(session, { lightTick: true });
    reply = `Status readout: oxygen ${session.telemetry.oxygenPct} percent, reactor ${session.telemetry.reactorTempK} Kelvin, hull ${session.telemetry.hullIntegrityPct} percent, signal ${session.telemetry.signalDb} dBm. Breakers: 1 coolant ${session.breakers.coolantLoop ? 'ON' : 'OFF'}, 2 airlock ${session.breakers.airlockSeal ? 'SEALED' : 'OPEN'}, 3 beacon ${session.breakers.emergencyBeacon ? 'ON' : 'OFF'}, 9 thrusters ${session.breakers.thrusterStabilized ? 'LOCKED' : 'DRIFTING'}.`;
  } else if (digit === '7' || digit === '#') {
    reply =
      digit === '7'
        ? 'Override prefix 7 registered on the flight bus... keep keying if you know the 3-digit blackbox cipher.'
        : 'Confirm tone received on the ship bus. Speak your order or hit breakers 1, 2, 3, 4, or 9.';
  } else {
    advanceShipPhysics(session, { lightTick: true });
    reply = `Key ${digit} isn’t wired to a relay bus. Use 1 for coolant, 2 for airlock, 3 for beacon, 4 for blackbox, 9 for thrusters, or 0 for status.`;
  }

  const failure = checkFailureEnding(session);
  if (failure) {
    session.transcript.push({
      at: session.updatedAt,
      speaker: 'mara',
      kind: 'ending',
      text: failure.text,
      emotion: session.npc.emotion,
    });
    return failure;
  }

  const fullText = `${prefix}${reply}`.trim();
  recomputeNpcAffect(session);
  session.transcript.push({
    at: session.updatedAt,
    speaker: 'mara',
    kind: 'reply',
    text: fullText,
    emotion: session.npc.emotion,
  });

  return { text: fullText, shouldEnd: false, handoffData: null };
}

/**
 * Optional BYOK LLM rewriter so live deployments with GEMINI_API_KEY can enrich
 * Commander Mara Vance's phrasing while keeping deterministic physics & endings intact.
 */
async function maybePolishWithGemini(session, userPrompt, canonicalReply, signal) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || process.env.SIGNAL47_DISABLE_LLM === '1') {
    return canonicalReply;
  }
  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                'You are Commander Mara Vance aboard Orbital Relay 47 speaking over an emergency radio call.',
                `Telemetry: O2=${session.telemetry.oxygenPct}%, Reactor=${session.telemetry.reactorTempK}K, Hull=${session.telemetry.hullIntegrityPct}%, Stress=${session.npc.stressLevel}, Trust=${session.npc.trustScore}/100.`,
                `Caller said: "${userPrompt}"`,
                `Required canonical game facts to preserve verbatim in spirit: "${canonicalReply}"`,
                'Rewrite into 1-2 tense, natural spoken radio sentences. NO markdown, NO stage directions, NO asterisks, under 45 words.',
              ].join('\n'),
            },
          ],
        },
      ],
      generationConfig: { temperature: 0.55, maxOutputTokens: 120 },
    };
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4500)]) : AbortSignal.timeout(4500),
    });
    if (!res.ok) return canonicalReply;
    const data = await res.json();
    const candidate = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!candidate || candidate.length < 10) return canonicalReply;
    return candidate.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
  } catch {
    return canonicalReply;
  }
}

/**
 * Main Voice-First NPC turn processor for Twilio ConversationRelay `prompt` frames.
 */
export async function handleVoicePrompt(session, promptRaw, signal) {
  if (session.status !== 'active') {
    return { text: '', shouldEnd: false, handoffData: null };
  }

  const prompt = String(promptRaw || '').trim();
  if (!prompt) {
    return {
      text: 'Static on the relay — say again, Flight Control?',
      shouldEnd: false,
      handoffData: null,
    };
  }

  session.turnCount += 1;
  session.updatedAt = new Date().toISOString();
  session.transcript.push({
    at: session.updatedAt,
    speaker: 'caller',
    kind: 'voice',
    text: prompt,
  });

  const lower = prompt.toLowerCase();
  const prefix = consumeInterruptPrefix(session);

  // Speech recognition may omit punctuation. A status query or a hold
  // must not trigger an irreversible handoff, even with all systems ready.
  const holdEnding = /[?]|\b(?:not|never|don['’]?t|hold|cancel|wait|abort|negative|no|can['’]?t|cannot|stop|delay|stand by)\b/.test(lower)
    || /^(?:(?:mara|commander|helios-9)[, ]+)?(?:is|are|can|could|what|where|why|how|when|should|do we|did|has|have|would|will)\b/.test(lower.trim());
  const wantsExpose = !holdEnding &&
    /\b(?:transmit|broadcast|expose|send (?:the )?evidence|upload (?:the )?blackbox|leak (?:the )?evidence|report kael)\b/.test(lower);
  const wantsExtract = !holdEnding &&
    /\b(?:extract|dock|rescue me|rescue her|launch (?:the )?tug|evacuate|pull her out|(?:clear|authorize|begin) (?:helios-9 )?extraction)\b/.test(lower);

  if (wantsExpose && session.breakers.blackboxDecrypted) {
    if (!session.breakers.emergencyBeacon) {
      session.breakers.emergencyBeacon = true;
    }
    const handoff = finalizeEnding(session, 'SABOTAGE_EXPOSED');
    const text =
      `${prefix}Transmitting encrypted Blackbox Packet 7-4-9 across all Fleet Oversight channels now! Confirmation received — Helios-9 just diverted to intercept Relay 47 and Ground Director Kael’s console has been locked out. You saved my life and exposed the truth, Flight!`;
    session.transcript.push({
      at: session.updatedAt,
      speaker: 'mara',
      kind: 'ending',
      text,
      emotion: session.npc.emotion,
    });
    return { text, shouldEnd: true, handoffData: handoff };
  }

  if (
    wantsExtract &&
    session.breakers.coolantLoop &&
    session.breakers.airlockSeal &&
    session.breakers.emergencyBeacon
  ) {
    session.breakers.thrusterStabilized = true;
    addClue(session, 'TUG_LOCK_CONFIRMED');
    const handoff = finalizeEnding(session, 'RESCUE_EXTRACTION');
    const text =
      `${prefix}Hard dock confirmed! Helios-9 just latched onto the north collar and cabin pressure is climbing back into the green. I’m stepping into the transfer lock now — I owe you one, Ground Control!`;
    session.transcript.push({
      at: session.updatedAt,
      speaker: 'mara',
      kind: 'ending',
      text,
      emotion: session.npc.emotion,
    });
    return { text, shouldEnd: true, handoffData: handoff };
  }

  // Spoken commands that mirror physical ship switches or uncover mystery clues
  let canonical = '';

  const asksForOxygen = /\b(?:oxygen|o2|air supply)\b/.test(lower) &&
    /\b(?:how much|how long|what|status|level|report|remaining|left|reading|check|is my|is our|do we have)\b/.test(lower);
  const holdSeal = /\b(?:do not|don['’]?t|never|not yet|hold off)\b.*\b(?:seal|close|airlock|breaker 2)\b/.test(lower);
  const sealOrder = /\b(?:seal|close|shut|engage|activate|fix|stop)\b/.test(lower);
  if (holdSeal || (asksForOxygen && !sealOrder)) {
    advanceShipPhysics(session, { lightTick: true });
    const state = session.breakers.airlockSeal ? 'sealed' : 'still open';
    canonical = 'Oxygen at ' + session.telemetry.oxygenPct + ' percent. Airlock B is ' + state + '.';
  } else if (/7\s*4\s*9|seven\s+four\s+nine/.test(lower)) {
    session.breakers.blackboxDecrypted = true;
    addClue(session, 'VALVE_B7_MANUAL_OVERRIDE');
    addClue(session, 'DIRECTOR_KAEL_CIPHER');
    session.npc.trustScore = clamp(session.npc.trustScore + 18, 0, 100);
    advanceShipPhysics(session, { lightTick: true });
    canonical =
      'Code 7-4-9 accepted on the voice bus — the flight blackbox just opened! Listen to this: Bulkhead Valve B-7 was purged remotely by Ground Director Kael four minutes before the impact alarm! Tell me to transmit the evidence to Fleet Oversight!';
  } else if (/(coolant|reactor|breaker 1|cool down|overheat)/.test(lower)) {
    if (!session.breakers.coolantLoop) {
      session.breakers.coolantLoop = true;
      session.npc.trustScore = clamp(session.npc.trustScore + 10, 0, 100);
      advanceShipPhysics(session, { lightTick: true });
      canonical = `Copy — throwing Coolant Loop 1 manually from the console! Reactor core is already cooling down to ${session.telemetry.reactorTempK} Kelvin. Next we need Airlock Seal 2 closed before I run out of air!`;
    } else {
      advanceShipPhysics(session, { lightTick: true });
      canonical = `Coolant Loop 1 is already running strong at ${session.telemetry.reactorTempK} Kelvin. Focus on sealing Airlock 2 or boosting Beacon 3!`;
    }
  } else if (/(airlock|seal|bulkhead|oxygen|leak|breaker 2)/.test(lower)) {
    if (!session.breakers.airlockSeal) {
      session.breakers.airlockSeal = true;
      session.npc.trustScore = clamp(session.npc.trustScore + 10, 0, 100);
      addClue(session, 'MICROMETEORITE_MISMATCH');
      advanceShipPhysics(session, { lightTick: true });
      canonical = `Slamming Airlock B outer seal now! Oxygen stopped hemorrhaging at ${session.telemetry.oxygenPct} percent. Wait — the diagnostic strip says zero micrometeorite impact occurred. Someone opened Valve B-7 from the inside!`;
    } else {
      advanceShipPhysics(session, { lightTick: true });
      canonical = `Airlock B is already sealed with oxygen holding at ${session.telemetry.oxygenPct} percent. Check Breaker 3 for the rescue beacon or ask about the sabotage log.`;
    }
  } else if (/(beacon|transponder|signal|sos|breaker 3|helios)/.test(lower)) {
    if (!session.breakers.emergencyBeacon) {
      session.breakers.emergencyBeacon = true;
      session.telemetry.oxygenPct = clamp(session.telemetry.oxygenPct - 3, 0, 100);
      session.npc.trustScore = clamp(session.npc.trustScore + 8, 0, 100);
      advanceShipPhysics(session, { lightTick: true });
      canonical =
        'Boosting Emergency Beacon 3 to full orbital gain! Rescue Tug Helios-9 just locked onto our carrier wave at minus 42 decibels. Stabilize Thrusters 9 or decrypt Blackbox 4 before we dock!';
    } else {
      advanceShipPhysics(session, { lightTick: true });
      canonical = 'Beacon 3 is already blazing loud. Helios-9 is waiting on docking clearance or evidence uplink.';
    }
  } else if (/(thruster|stabilize|spin|collar|breaker 9)/.test(lower)) {
    session.breakers.thrusterStabilized = true;
    session.npc.trustScore = clamp(session.npc.trustScore + 8, 0, 100);
    addClue(session, 'TUG_LOCK_CONFIRMED');
    advanceShipPhysics(session, { lightTick: true });
    canonical =
      session.breakers.coolantLoop && session.breakers.airlockSeal && session.breakers.emergencyBeacon
        ? 'Thrusters fired — Relay 47 is dead steady and aligned with Helios-9! Give the word to dock and extract!'
        : 'Thrusters fired — station spin is zeroed! Still need coolant, airlock, and beacon green before Helios-9 can dock.';
  } else if (/(blackbox|sabotage|who did|valve|kael|decrypt|log|breaker 4)/.test(lower)) {
    advanceShipPhysics(session, { lightTick: true });
    addClue(session, 'MICROMETEORITE_MISMATCH');
    addClue(session, 'DIRECTOR_KAEL_CIPHER');
    if (session.breakers.blackboxDecrypted) {
      canonical =
        'The blackbox proves Ground Director Kael triggered Valve B-7 remotely. Say transmit evidence to broadcast it to Fleet Oversight!';
    } else if (session.npc.trustScore >= 65) {
      session.breakers.blackboxDecrypted = true;
      addClue(session, 'VALVE_B7_MANUAL_OVERRIDE');
      canonical =
        'Alright, I trust you — unlocking Blackbox 4 with my captain key now! My god... Ground Director Kael purged Valve B-7 remotely to bury the orbital relay audit! Say transmit evidence to beam this straight to Fleet Oversight!';
    } else {
      canonical =
        'Something about this breach stinks — zero debris showed up on hull radar. The Blackbox Vault on Breaker 4 is cipher-locked, though. Either punch maintenance code 7-4-9 on your keypad or help stabilize my ship first so I know you aren’t with Kael!';
    }
  } else if (/(how are you|breathe|calm|hang in|with you|got you|stay with me|are you okay)/.test(lower)) {
    session.npc.trustScore = clamp(session.npc.trustScore + 12, 0, 100);
    advanceShipPhysics(session, { lightTick: true });
    canonical = `Thanks... hearing a steady voice on the channel helps more than you know. Oxygen is at ${session.telemetry.oxygenPct} percent and reactor is ${session.telemetry.reactorTempK} Kelvin. Hit Breaker 1 for coolant or 2 for the airlock seal!`;
  } else if (/(shut up|quiet|ignore|abandon|leave you|fault|liar)/.test(lower)) {
    session.npc.trustScore = clamp(session.npc.trustScore - 16, 0, 100);
    advanceShipPhysics(session, { lightTick: false });
    canonical = `Watch your tone, Flight — I’m the one running out of air up here at ${session.telemetry.oxygenPct} percent! Work the breakers with me or get someone else on the mic!`;
  } else if (/(status|report|telemetry|what happened|help|situation)/.test(lower)) {
    advanceShipPhysics(session, { lightTick: true });
    addClue(session, 'MICROMETEORITE_MISMATCH');
    canonical = `Oxygen ${session.telemetry.oxygenPct} percent, reactor ${session.telemetry.reactorTempK} Kelvin, hull ${session.telemetry.hullIntegrityPct} percent. You can use voice or your phone keypad: 1 coolant, 2 airlock, 3 beacon, 4 blackbox, 9 thrusters. Wait — my radar shows zero debris outside, so check that blackbox!`;
  } else if (wantsExtract) {
    advanceShipPhysics(session, { lightTick: true });
    const missing = [];
    if (!session.breakers.coolantLoop) missing.push('Coolant 1');
    if (!session.breakers.airlockSeal) missing.push('Airlock 2');
    if (!session.breakers.emergencyBeacon) missing.push('Beacon 3');
    canonical = `Helios-9 can’t dock yet — we still need ${missing.join(', ')} online first! Flip those breakers or call them out now!`;
  } else if (wantsExpose) {
    advanceShipPhysics(session, { lightTick: true });
    canonical =
      'I don’t have the decrypted proof packet yet! Key override code 7-4-9 or unlock Blackbox Breaker 4 first so Fleet Oversight gets signed logs.';
  } else {
    advanceShipPhysics(session, { lightTick: false });
    canonical = `Copy that, Flight — keep it sharp, oxygen is down to ${session.telemetry.oxygenPct} percent and reactor core is ${session.telemetry.reactorTempK} Kelvin! Talk me through coolant, airlock, beacon, or punch keys 1 through 4 on your pad!`;
  }

  const failure = checkFailureEnding(session);
  if (failure) {
    session.transcript.push({
      at: session.updatedAt,
      speaker: 'mara',
      kind: 'ending',
      text: failure.text,
      emotion: session.npc.emotion,
    });
    return failure;
  }

  const polished = await maybePolishWithGemini(session, prompt, canonical, signal);
  if (signal?.aborted) return { text: '', shouldEnd: false, handoffData: null };
  const fullText = `${prefix}${polished}`.trim();
  recomputeNpcAffect(session);

  session.transcript.push({
    at: session.updatedAt,
    speaker: 'mara',
    kind: 'reply',
    text: fullText,
    emotion: session.npc.emotion,
  });

  return { text: fullText, shouldEnd: false, handoffData: null };
}

/**
 * Splits spoken dialogue into low-latency Twilio ConversationRelay `text` token frames.
 */
export function chunkSpeechForRelay(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const chunks = [];
  const groupSize = 6;
  for (let i = 0; i < words.length; i += groupSize) {
    const slice = words.slice(i, i + groupSize).join(' ');
    const isLast = i + groupSize >= words.length;
    chunks.push({
      type: 'text',
      token: isLast ? slice : `${slice} `,
      last: isLast,
    });
  }
  return chunks;
}
