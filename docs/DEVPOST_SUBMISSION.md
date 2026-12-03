# Devpost Submission Copy — Signal 47: Orbital Airlock

- **Hackathon:** Twilio Voice AI Hackathon (`twilio-voice-ai-hackathon.devpost.com`)
- **Track:** Track 2 — The Voice-First NPC
- **Project Name:** Signal 47: Orbital Airlock
- **Tagline:** A real-time Twilio ConversationRelay sci-fi thriller NPC where your voice & phone keypad control a dying orbital station—with barge-in affect and 3 endings.
- **Live Demo URL:** `https://signal47-voice-npc-262249810904.us-central1.run.app`
- **Public YouTube Demo URL:** `https://www.youtube.com/watch?v=gU_Nj0f2v-4`
- **GitHub Repository:** `https://github.com/oppo2357/signal47-voice-npc`
- **Built With:** `twilio`, `conversationrelay`, `node.js`, `websockets`, `google-cloud-run`, `javascript`, `svg`, `web-audio-api`, `web-speech-api`

## Inspiration
Most voice AI NPCs are just text chatbots bolted onto STT/TTS—they ignore interruptions, forget physical context, and never use what makes a real phone call magical. We asked: *what if your phone keypad literally became the physical breaker panel of a crippled space station, and interrupting a panicked astronaut actually changed her trust in you?*

## What it does
**Signal 47: Orbital Airlock** connects callers via **Twilio ConversationRelay (`wss://`)** to **Commander Mara Vance** aboard **Orbital Relay 47**:
- **DTMF Physical Ship Control (`{"type":"dtmf"}`):** Dial `1` (Coolant Loop), `2` (Airlock Seal), `3` (Helios-9 Beacon), `4` (Blackbox Vault), `9` (Attitude Thrusters), `0` (Telemetry Readout), or the hidden 3-digit cipher `7-4-9` to physically change ship telemetry mid-conversation.
- **In-Character Barge-In Reactivity (`{"type":"interrupt"}`):** Cutting Mara off mid-sentence changes her stress, trust, and next spoken line in real time.
- **3 Distinct Endings + `handoffData`:** Reach `RESCUE_EXTRACTION`, uncover the hidden inside job for `SABOTAGE_EXPOSED`, or fail to contain oxygen loss for `SIGNAL_LOST`—each emitting a verified SHA-256 mission digest inside Twilio's `end` frame `handoffData`.
- **Live Ground Control Cockpit (`/ws/cockpit`):** A real-time SVG orbital station schematic, radio carrier waveform, Web Audio DTMF tone generator, Web Speech mic/TTS simulator, and raw ConversationRelay JSON wire inspector so anyone can test immediately.

## How we built it
Built with zero heavy frameworks on **Node.js 24 + `ws`** deployed to **Google Cloud Run**, implementing:
- Strict constant-time `X-Twilio-Signature` HMAC-SHA1 verification (`src/twilio-crypto.mjs`)
- Full ConversationRelay lifecycle (`setup`, `prompt`, `interrupt`, `dtmf`, token-streamed `text`, and `end` with `handoffData`)
- Optional `GEMINI_API_KEY` dialogue enrichment layered over a deterministic zero-key narrative physics engine so the game never breaks during judging
- Automated Node test suite (`npm test`, 5/5 passing in GitHub Actions CI) covering all 3 endings, barge-in, DTMF cipher, TwiML XML, and HMAC-SHA1 security.
