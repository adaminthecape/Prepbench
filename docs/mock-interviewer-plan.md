# Mock Interviewer — Architecture & Implementation Plan

## 1. Product Concept
A **local-first, voice-first AI Mock Interviewer** built on top of the Tauri + Web + AI app template. It supports both offline WebGPU inference and BYOK OpenAI-compatible endpoints, cross-platform Whisper STT & Kokoro/Web Speech TTS, structured Zod-validated AI tool calling, and optional E2EE multi-device sync.

### Built-in Starter Templates
To ensure the app is immediately useful on first load:
1. **Behavioral (STAR Method)** — Leadership, conflict resolution, ownership, and failure stories.
2. **Frontend / Full-Stack Engineering** — Architecture, state management, performance, and API design.
3. **Backend & System Design** — Data modeling, scaling bottlenecks, caching, and reliability.
4. **30-Minute Recruiter Screen** — "Tell me about yourself", project deep-dive, and role motivation.
5. **Custom / Paste JD** — User pastes a Job Description (and optionally a resume snippet) to tailor questions dynamically.

---

## 2. Core User Flow (3 Main Views)

1. **Templates & History (`HomeView.vue`)**
   - Template gallery with built-in presets and custom interview creation (role, seniority, question count, optional JD/resume context).
   - Recent sessions list with date, template badge, overall score, and click-through to the scorecard or resume in-progress session.
2. **Live Interview Room (`InterviewView.vue`)**
   - Session header with question progress (`Question 2 of 5`), current stage badge (`Intro` → `Core` → `Follow-up` → `Wrap-up`), and elapsed timer.
   - Voice-first loop: AI question spoken via `tts.ts` (toggleable) + streamed text; user answers via microphone (`VoiceTextInput.vue` / `sttState.ts`) or text.
   - Optional **"Hint / Nudge"** button and **"Finish Interview"** action.
3. **Post-Interview Scorecard (`ScorecardView.vue`)**
   - Overall score and rubric breakdown (*Clarity*, *Technical Depth*, *Structure / STAR*, *Conciseness*) using `UiProgressBar` and `UiCard`.
   - Per-question transcript, strengths, gaps, and suggested stronger framing.
   - Export session + scorecard to **Markdown**, or retry weakest question.

---

## 3. Architecture

### A. Host-Agnostic Core (`src/core/interview/`)
All domain logic lives in `src/core/interview/`, using `FileSystemInterface` (via `service.getTrackedFs()` for automatic E2EE sync) and Zod validation:
- `schemas.ts`: `InterviewTemplate`, `InterviewSession`, `InterviewTurn`, `RubricScore`, `QuestionFeedback`, `SessionScorecard`.
- `templates.ts`: Built-in starter templates with rubric dimensions and interviewer instructions.
- `storage.ts` (`InterviewStore`): CRUD over `FileSystemInterface` (`interviews/<id>.json`, `templates/<id>.json`).
- `tools.ts`: Zod-validated `ToolRegistry` tools passed to `AppService.chat()`:
  - `record_question_feedback`: Saves score, strengths, gaps, and suggested framing for the current question.
  - `advance_question`: Advances the session to the next question/stage.
  - `complete_interview`: Writes the final `SessionScorecard` and marks the session `completed`.
- `service.ts` (`InterviewService`): Coordinates session creation, prompt construction, `AppService.chat()` tool-calling turns, and persistence.

### B. Frontend State & UI (`frontend/src/`)
- `state/interviewState.ts`: Reactive state and actions (`loadData`, `startInterview`, `submitAnswer`, `finishInterview`, `exportMarkdown`).
- `views/HomeView.vue`, `views/InterviewView.vue`, `views/ScorecardView.vue`: Built strictly with `Ui*` primitives (`UiPageHeader`, `UiCard`, `UiButton`, `UiBadge`, `UiProgressBar`, `UiTabs`, `UiModal`, `AppIcon`) and theme CSS tokens.
- `state/navigationState.ts`, `App.vue`, `AppSidebar.vue`: Register `'interview'` and `'scorecard'` views.

---

## 4. Phased Build Plan

| Phase | Goal | Key Deliverables |
| --- | --- | --- |
| **1. Core Domain & Templates** | Data model + storage working & tested | `src/core/interview/{schemas,templates,storage}.ts` + Vitest unit tests |
| **2. Agentic Interviewer** | Structured AI tool calling & scoring | `src/core/interview/{tools,service}.ts` + mock `LlmClient` tests |
| **3. Frontend Views & Voice** | Full UI + STT/TTS interview loop | `interviewState.ts`, `HomeView`, `InterviewView`, `ScorecardView`, nav wiring |
| **4. Branding & CV Polish** | Make it yours & demo-ready | App identity, Markdown export, `typecheck`, `test`, and `build` verification |
