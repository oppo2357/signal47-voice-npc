# Signal 47: Orbital Airlock — Twilio ConversationRelay Voice-First NPC

**Live Demo (Cloud Run):** `https://signal47-voice-npc-262249810904.us-central1.run.app`  
The public demo simulates a call. It exposes simulator events to other viewers. Use fictional inputs only and keep real calls on a separate service.

**Review the latest build locally.** The hosted simulator is an earlier build (December 3, 2026). To try the December 21 speech fixes, run `npm ci` and `npm start` from this repository with no Twilio credentials set. Open [the cockpit](http://localhost:8080). No microphone or phone number is needed for this check.

In this checkout each page generates a random 128-bit room identifier in memory and supplies it as the WebSocket subprotocol to both simulator connections. A cockpit reconnect in the same page can retrieve that room's history. Reloading creates a fresh room. The public HTTP sessions endpoint returns no conversations. Keep subprotocol headers out of logs and use fictional inputs. Rooms live in one process, so use one local server for both connections. This change is not deployed to the hosted demo.

1. Turn off **Voice Audio** and click **Connect Relay Call**.
2. Press **1 COOLANT**, **2 AIRLOCK**, **3 BEACON**, then **9 THRUSTER**. Wait for Mara to confirm that extraction systems are green.
3. Type **Do not dock** and press Enter. The call should remain open.
4. Click **Clear Helios-9 extraction**. Mara confirms the hard dock and the final record shows `RESCUE_EXTRACTION`.

Built for **Twilio Voice AI Hackathon — Track 2: The Voice-First NPC**.

## Overview

**Signal 47: Orbital Airlock** is a real-time, voice-first interactive sci-fi mystery game powered by **Twilio ConversationRelay**. Instead of a generic chatbot wrapper, you dial into **Commander Mara Vance**, sole surviving engineer trapped aboard **Orbital Relay 47** as reactor temperature spikes past 860 K and Airlock B loses oxygen.

### What Makes It Voice-First & Unforgettable
- **Physical Ship Control Panel via Phone Keypad (DTMF):** Pressing `1`–`9` on your real phone keypad (or the hosted Ground Control simulator) transmits Twilio `{"type":"dtmf"}` frames that physically flip ship breakers—flooding Coolant Loop `1`, slamming Airlock Seal `2`, boosting Emergency Beacon `3`, firing Attitude Thrusters `9`, or punching hidden multi-digit cipher `7-4-9` into the encrypted Blackbox Vault `4`—while Mara reacts live in character.
- **In-Character Barge-In Reactivity (`interrupt`):** Interrupting Commander Mara mid-sentence triggers dynamic emotional and dialogue adaptation based on oxygen pressure, interruption count, and trust score.
- **Psychological & Telemetry State Machine:** Tracks `oxygenPct`, `reactorTempK`, `hullIntegrityPct`, `signalDb`, `trustScore`, `stressLevel`, `emotion`, and discovered forensic clues across turns, modulating voice pacing/pitch and driving **3 distinct endings**:
  1. **Ending A — `RESCUE_EXTRACTION`:** Stabilize breakers `1`, `2`, `3`, `9` and clear Rescue Tug Helios-9 docking.
  2. **Ending B — `SABOTAGE_EXPOSED`:** Earn Mara's trust (≥ 65) or key maintenance override `7-4-9` to decrypt the Blackbox Vault, uncovering Director Kael's remote Bulkhead Valve B-7 purge, and broadcast proof to Fleet Oversight.
  3. **Ending C — `SIGNAL_LOST`:** Oxygen reaches 0% or reactor breaches hull containment, triggering Mara's final transmission and blackbox debrief.
- **Structured `handoffData` + Cryptographic Mission Digest:** Every ending emits a Twilio ConversationRelay `{"type":"end","handoffData":"..."}` frame with a SHA-256 mission verification hash (`S47-...`).
- **Phone mode** validates Twilio signatures on HTTP callbacks and relay upgrades. Public cockpit events and session listings are disabled in this mode.

## Screenshots

![Live Orbital Relay 47 Cockpit & DTMF Ship Breaker Panel](docs/screenshots/01-orbital-cockpit-live.png)

![Barge-In Interruption, 7-4-9 Blackbox Decryption & Twilio Wire Inspector](docs/screenshots/02-bargein-cipher-wire.png)

![Ending B Sabotage Exposed Debrief & SHA-256 Handoff Data](docs/screenshots/03-sabotage-exposed-debrief.png)

## Quickstart

```bash
npm ci
npm test
npm start
```

Open `http://localhost:8080` to play in the Ground Control Cockpit (supports Web Speech API microphone + voice synthesis + interactive DTMF ship panel + live SVG station schematic + raw Twilio ConversationRelay wire inspector).

## Wiring to a Twilio Phone Number

1. Deploy a separate service for phone calls. Set `SIGNAL47_PUBLIC_ORIGIN` to its external HTTPS origin, such as `https://voice.example`, without a path or query. Supply `TWILIO_AUTH_TOKEN` through the deployment secret manager. Keep these settings separate from the public simulator.
2. Check `/api/health` for `strict-hmac-sha1`. Check the model configuration separately. Deterministic fallback alone does not demonstrate a live AI conversation.
3. In Twilio Console, set the number's incoming voice webhook to HTTP POST at the phone origin followed by `/twiml/inbound`. The returned TwiML targets the same host over WSS at `/ws/conversation-relay`.
4. Before sharing the number, place a test call with ConversationRelay enabled. Verify speech, interruption, DTMF, the ending and disconnection. Check that the public cockpit receives no caller data. Local tests use synthetic signatures and cannot establish live service compatibility.

See [Twilio request validation](https://www.twilio.com/docs/usage/security) for the WebSocket trailing slash convention.

## Architecture

- `src/server.mjs` — Node 24 HTTP + dual WebSocket upgrade router (`/ws/conversation-relay` and `/ws/cockpit`)
- `src/npc-engine.mjs` — Commander Mara Vance state machine, ship physics, barge-in affect, DTMF breaker bus, multi-digit cipher `7-4-9`, 3 endings, and token chunking
- `src/twilio-crypto.mjs` — Constant-time `X-Twilio-Signature` HMAC-SHA1 validator & ConversationRelay TwiML builder
- `public/` — Ground Control Cockpit UI with live SVG Orbital Relay 47 schematic, Web Audio DTMF tones, animated radio carrier waveform, and wire frame inspector
- `tests/signal47.test.mjs` — local tests for HMAC-SHA1, TwiML XML, all 3 endings, cancellation during model latency, DTMF cipher, and cockpit sync

## License

MIT — Copyright (c) 2026 Otofu Dev
