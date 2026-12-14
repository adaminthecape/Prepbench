# 🎯 Prepbench

**A local-first AI mock interview & coaching workbench** built with **TypeScript**, **Vue 3**, **WebGPU**, and **Tauri v2**.

🌐 **[Try the Live Web Demo → adaminthecape.github.io/Prepbench](https://adaminthecape.github.io/Prepbench)**

Prepbench runs **100% client-side in your browser**—no account or backend required. Bring your own OpenAI-compatible API key **or** run private AI models locally via **WebGPU** to practice realistic interviews with voice support, reusable resume/JD context, and rubric-based scorecards.

---

## ✨ Key Features

- 🎭 **5 Structured Interview Tracks:** Practice *Behavioral (STAR)*, *Frontend & Full-Stack*, *Backend & System Design*, *30-Minute Recruiter Screen*, or *Custom Job Description Match* with configurable role, seniority, and question count.
- 💬 **Adaptive Interview Flow:** Dynamic follow-up questions, on-demand coaching hints, question skipping, and a live session timer.
- 📊 **Rubric Scorecards & Export:** Weighted rubric scoring, overall score, strengths & gaps, per-question feedback with suggested framing, and one-click **Markdown export**.
- 📚 **Reusable Document Library:** Save Resumes/CVs and Job Descriptions locally with automatic token estimation and AI-assisted summarization for long context.
- 🎙️ **Voice-First Practice (STT + TTS):** Speak your answers aloud and hear questions read back using in-browser speech recognition and synthesis.
- 🤖 **General AI Chat & Tool Calling:** Built-in AI assistant with Zod-validated tool execution and streaming responses.

---

## 🛠️ Engineering Highlights

- 🧩 **Hexagonal Architecture (`src/core/`):** Host-agnostic domain, interview, sync, and LLM logic isolated behind port interfaces (`src/core/ports.ts`), enforced at build time by `scripts/check-core-boundary.mjs`.
- 🌐 **Browser-Native Storage & AI:** Persists sessions and documents locally in **IndexedDB** (`src/browser/`), with optional in-browser **WebGPU/WASM** inference (`@huggingface/transformers` / `@mlc-ai/web-llm`) and **Kokoro** Web Worker TTS—so the GitHub Pages demo works completely serverless.
- 🖥️ **Cross-Platform Ready:** Shares the exact same core with a native **Tauri v2 (Rust)** desktop/Android host (`src/tauri/`, `src-tauri/`) featuring OS keyring secrets, `whisper-rs`, and system tray reminders.
- 🔐 **Zero-Knowledge E2EE Sync:** Optional multi-device sync (`src/core/sync/` + `src/sync-server/`) using HKDF-derived AES-256-GCM encryption and HMAC-SHA256 blob hashing.
- 🎨 **Token-Driven Design System:** Vue 3 + Tailwind CSS v4 UI built on centralized CSS custom properties, 5 live-switchable theme presets, and standardized `Ui*` primitives.

---

## 🧰 Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend & Web Demo** | Vue 3, TypeScript, Vite, Tailwind CSS v4, IndexedDB |
| **In-Browser AI & Speech** | WebGPU / WASM (`@huggingface/transformers`, `@mlc-ai/web-llm`), `kokoro-js` |
| **Native Host (Optional)** | Tauri v2, Rust (`keyring`, `whisper-rs`, `tauri-plugin-fs`, `tauri-plugin-stt`) |
| **Validation & Testing** | Zod, Vitest, `vue-tsc`, Prettier |

---

## 📖 Documentation

- 🏗️ **[TECH_README.md](./TECH_README.md)** — Hexagonal core architecture, WebGPU inference, speech pipeline, E2EE sync, and runtime matrix.
- 🤖 **[AGENTS.md](./AGENTS.md)** — Architectural boundaries, data-access rules, and UI/theming conventions.
- 🖥️ **[frontend/README.md](./frontend/README.md)** — Vue 3 component, state, and service conventions.

---

## 💻 Local Development

Want to run it locally instead of using the [live web demo](https://adaminthecape.github.io/Prepbench)?

```bash
npm install
npm run dev --workspace=frontend   # Start web app at http://localhost:3161
```

<details>
<summary>Additional build & verification commands</summary>

```bash
npm run gui:dev                    # Run Tauri desktop app
npm run sync-server                # Start optional E2EE sync server
npm run typecheck                  # Core boundary check + TypeScript check
npm run test                       # Run Vitest test suite
npm run build --workspace=frontend # Build static web bundle
```

</details>
