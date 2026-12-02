# Signal 47: Orbital Airlock — Twilio ConversationRelay Voice-First NPC

**Live Demo (Cloud Run):** `https://signal47-voice-npc-262249810904.us-central1.run.app`  
**Twilio Inbound Webhook:** `POST https://signal47-voice-npc-262249810904.us-central1.run.app/twiml/inbound`  
**ConversationRelay WebSocket:** `wss://signal47-voice-npc-262249810904.us-central1.run.app/ws/conversation-relay`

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
- **Production Twilio Security & Zero-Key Playability:** Constant-time HMAC-SHA1 `X-Twilio-Signature` validation when `TWILIO_AUTH_TOKEN` is set, optional `GEMINI_API_KEY` dialogue enrichment, and a deterministic zero-key narrative engine so judges can test immediately over PSTN or in-browser.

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

1. Open your Twilio Phone Number configuration in the Twilio Console.
2. Under **Voice Configuration → A call comes in**, set Webhook (`HTTP POST`) to:
   `https://signal47-voice-npc-262249810904.us-central1.run.app/twiml/inbound`
3. Optional: set `TWILIO_AUTH_TOKEN` on Cloud Run to enforce strict constant-time HMAC-SHA1 signature validation, and `GEMINI_API_KEY` for dynamic Gemini 2.5 Flash prose enrichment.

## Architecture

- `src/server.mjs` — Node 24 HTTP + dual WebSocket upgrade router (`/ws/conversation-relay` and `/ws/cockpit`)
- `src/npc-engine.mjs` — Commander Mara Vance state machine, ship physics, barge-in affect, DTMF breaker bus, multi-digit cipher `7-4-9`, 3 endings, and token chunking
- `src/twilio-crypto.mjs` — Constant-time `X-Twilio-Signature` HMAC-SHA1 validator & ConversationRelay TwiML builder
- `public/` — Ground Control Cockpit UI with live SVG Orbital Relay 47 schematic, Web Audio DTMF tones, animated radio carrier waveform, and wire frame inspector
- `tests/signal47.test.mjs` — 5 end-to-end automated tests verifying HMAC-SHA1, TwiML XML, all 3 endings, barge-in reactivity, DTMF cipher, and live cockpit sync

## License

MIT — Copyright (c) 2026 Otofu Dev
