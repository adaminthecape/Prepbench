# Local-First App Template (Tauri + Web + AI)

*A local-first, cross-platform application starter with an isolated TypeScript core, customizable theming, hybrid BYOK/WebGPU AI chat & tool calling, cross-platform speech (STT/TTS), and optional end-to-end encrypted multi-device sync.*

> **Documentation**
> - **[Base App Customization Guide](./docs/base-app-customization.md)** — Exact checklist of what to rename, configure, and extend when starting a new app.
> - **[Technical README](./TECH_README.md)** — Hexagonal core architecture, WebGPU inference, speech pipeline, E2EE sync, and runtime matrix.
> - **[AGENTS.md](./AGENTS.md)** — Architectural boundaries, data-access rules, and UI/theming conventions for AI agents and contributors.
> - **[Frontend Architecture](./frontend/README.md)** — Vue 3 component, state, and service conventions.

---

## Included Capabilities

- **Dual Desktop & Web Runtime:** Runs natively on Windows, Linux, and Android via **Tauri v2** (`src/tauri/`, `src-tauri/`), or 100% client-side in the **browser** (`src/browser/` using IndexedDB + WebGPU/WASM), plus a **Node.js** adapter (`src/node/`) for CLI tools.
- **Live Theme & Design System:** Built-in presets, custom colour overrides, border radius, typography, and spacing scales (`src/core/config/theme.ts`, `frontend/src/services/theme.ts`), plus standardized `Ui*` primitives (`frontend/src/components/ui/`).
- **Hybrid AI Chat & Tool Calling:** Supports any OpenAI-compatible HTTP endpoint (with API keys stored in the OS keyring via Tauri) as well as local in-browser models (`@huggingface/transformers` / `@mlc-ai/web-llm`), plus Zod-validated tool definitions (`src/core/llm/tools/index.ts`).
- **Speech-to-Text & Text-to-Speech:** Cross-platform Whisper STT (`whisper-rs` in Tauri, `@huggingface/transformers` in browser, `sherpa-onnx-node` in Node, `tauri-plugin-stt` on Android) and TTS (`kokoro-js` Web Worker + Web Speech API + `sherpa-onnx-node`).
- **Notifications & Background Reminders:** Host-agnostic notification port (`src/core/ports.ts`) with Web Notifications in the browser and a Rust scheduler + system tray in `src-tauri/src/reminders.rs`.
- **Optional E2EE Multi-Device Sync:** Zero-knowledge AES-256-GCM sync engine (`src/core/sync/`) over any `FileSystemInterface`, paired with a standalone Node/Express sync server (`src/sync-server/`) and a **Settings → Sync** UI.

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Run the web frontend dev server (http://localhost:3161)
npm run dev --workspace=frontend

# 3. Run the Tauri desktop app
npm run gui:dev

# 4. (Optional) Start the standalone E2EE sync server
npm run sync-server
```

### Verification Commands

```bash
npm run typecheck                  # Core boundary check + TypeScript check
npm run test                       # Run Vitest unit & integration tests
npm run build --workspace=frontend # Typecheck Vue + build static web bundle
npm run gui:build                  # Build Tauri desktop bundle
```
