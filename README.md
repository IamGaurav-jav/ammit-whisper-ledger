# Ammit Whisper Ledger

A **voice-first, ambient whisper-activated local khata & change assistant** built for street vendors, hawkers, and bus conductors in India.

> **Zero secret keys required.** Boots immediately via `docker compose up` or `npm run dev` using 100% free browser-native Web Audio + Web Speech APIs + offline IndexedDB storage.

---

## Quick Start (Zero Keys Needed)

### Option 1: Docker Compose (Recommended)
```bash
docker compose up --build
```
Open **http://localhost:3000** in Chrome, Edge, or Safari (no `.env` file or API keys needed).

### Option 2: Local Node.js
```bash
npm install
npm run dev
```
Open **http://localhost:3000**.

### Run Unit Tests
```bash
npm test
```

---

## Core Voice-First Flow

1. **Single-Tap Ambient Mic:** Tap the microphone orb once to activate continuous listening (no wake word required).
2. **Near-Field Noise Filtering:** Web Audio DSP chain (`Highpass 150 Hz → Lowpass 3800 Hz → DynamicsCompressor`) attenuates traffic rumble and shrill horns while lifting soft close-mic whispers.
3. **Code-Mixed Hinglish + Devanagari + English Parsing:**
   - Partial Payment Udhaar: *"Ramesh ko 100 diya 50 liya"* → Computes `₹100 − ₹50 = ₹50 udhaar due`, whispers `"100 minus 50 received. Ramesh owes 50."`
   - Credit + Cash Note: *"Ramesh को पचास उधार दिया। सौ का note लिया।"* → Logs `Ramesh +₹50 udhaar`, calculates `Change ₹50`, whispers `"Change 50. Ramesh udhar 50 logged."`
   - Bus Ticket / Sale: *"30 ka ticket 100 ka note"* → Logs `₹30 sale`, calculates `Change ₹70`.
   - Repayment: *"Suresh ने दो सौ जमा किया"* or *"Ramesh से 50 लिया"* → Logs `₹200` / `₹50 jama`.
   - Balance Query: *"Ramesh का हिसाब"* or *"Total udhaar"* → Whispers current balance.
   - Voice Undo: *"Undo"* or *"ग़लत"* → Removes the latest entry.
4. **Confidence-Gated Clarification (`< 85%`):**
   - If STT confidence falls below `85%`, Ammit pauses logging and whispers *"Repeat amount for Ramesh."*
   - Restating *"पचास"* or *"50"* completes the entry and whispers *"ठीक है, 50 logged."*
5. **Echo-Safe Whisper TTS & Offline Persistence:**
   - Recognition pauses automatically while speaking quietly via `window.speechSynthesis`, then resumes ambient listening.
   - All transactions persist offline in **IndexedDB** (`localStorage` fallback).

---

## Environment Variables (`.env.example`)
All environment variables are **optional**. If unset, optional cloud keys display `"key not set"` and the app runs fully on the free browser voice pipeline:
- `VITE_CLOUD_STT_PROVIDER` (default: `browser-web-speech`)
- `VITE_WISPR_API_KEY` (optional)
- `VITE_OPENAI_API_KEY` (optional)

---

## Open-Source Stack
- **UI & Build:** React 19, TypeScript 5.8, Vite 7, Lucide React, Vitest
- **Audio & Voice:** W3C Web Audio API, Web Speech API (`SpeechRecognition` + `speechSynthesis`)
- **Offline Storage & PWA:** IndexedDB, Web App Manifest, Service Worker
- **Container:** `node:22-alpine` + `nginx:1.27-alpine`
