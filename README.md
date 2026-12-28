# ANVESH (अन्वेषण) — *Find What Others Miss*

## Live Demo

**[Live Demo](https://anvesh-guqu.onrender.com/)** — https://anvesh-guqu.onrender.com/

Real-time Intrusion Detection System (IDS) dashboard for the CAN bus of a Software-Defined Vehicle (SDV), built with React, TypeScript, Vite, Node.js, and the Sarvam AI suite.

## Highlights

1. **Bus Analyzer**: Live scrolling timeline with one lane per CAN ID, one mark per frame (ocean cyan for nominal signals, red strictly for flagged threats), and hover/click inspection.
2. **Investigation View**: Severity-filterable incident list beside 8-byte hex evidence and clean baseline diffs, timestamps, hit counts, **Mark investigated**, and **Explain threat** (`sarvam-105b` with a labelled built-in fallback).
3. **Attack Lab**: Wire-level injection for **Flooding**, **ID Spoofing**, **Replay**, and **Abnormal Injection**.
4. **Telemetry & Activity**: Live capture status, frames processed, threats detected, severity distribution, 60-second frame-rate activity chart, live frame stream table, and a 5-step **Guided Demo**.
5. **Sarvam AI Integration**:
   - **Website Translation** (`sarvam-translate:v1`) across 11 languages (`en-IN`, `hi-IN`, `mr-IN`, `ta-IN`, `te-IN`, `kn-IN`, `ml-IN`, `bn-IN`, `gu-IN`, `pa-IN`, `od-IN`).
   - **Incident Forensics & Full-Bus Posture Analysis** (`sarvam-105b` & `sarvam-105b-conversations`).
   - **Voice & Security Copilot** (`saaras:v4` Speech-to-Text + `sarvam-105b-conversations` + `bulbul:v3` Text-to-Speech).

## Getting Started

```bash
npm install
cp .env.example .env   # Add your SARVAM_API_KEY (optional; built-in fallback works without it)
npm run build
npm run server         # Serves UI & API at http://127.0.0.1:4173
```

For development with Vite HMR:

```bash
npm run dev
```

## Verification

```bash
npm run typecheck
npm test
```
