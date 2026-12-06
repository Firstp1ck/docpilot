# Plan 001: DocPilot — AI-Native DOCX Editor for Non-Technical Company Users

- **Status:** Draft for Architecture Review (Astra)
- **Repository:** `~/Github/docpilot` (`/mnt/SSD_NVME_4TB/GitHub/docpilot`)
- **Primary Target OS:** Windows 10/11 (company systems without Microsoft Word Add-ins)
- **Secondary Dev/Test OS:** Linux (local development, automated testing, headless GUI verification)

## 1. Problem Statement & Goal

Non-technical users on company Windows machines cannot use Claude Code (`claude`), OpenAI Codex (`codex`), or Antigravity (`agy`) inside Microsoft Word because Word Add-ins are unavailable on company systems.

**Goal:** Build a desktop application ("DocPilot") that lets non-technical users open, edit, format, and save `.docx` documents with no/minimal format breakage when reopened in Microsoft Word, while working seamlessly with Claude Code, Codex, and Antigravity CLI tools for:
1. Context-aware **autocomplete**
2. **Formatting & structured editing** (headings, lists, tables, styles, rewriting)
3. **Preview changes** (visual review with accept/reject before finalizing, preserving clean `.docx` output)
4. **Multi-file research** over a user-selected company reference directory
5. An **always-active Writing & Formatting Skill** created during initial setup (with rich, generalized examples) that guides all writing, formatting, and autocomplete behavior.

## 2. Requirements

### 2.1 Document Engine & `.docx` Fidelity
- Must open, edit, and save native `.docx` files with **no or minimal formatting breakage** when opened back in Microsoft Word.
- Must provide close-to-Word everyday editing features (paragraphs, headings, fonts/styles, lists, tables, headers/footers, images, undo/redo, Track Changes / comments). Macros are explicitly **out of scope**.
- **Engine evaluation requested by user:** Evaluate **ONLYOFFICE Editors** first (*"does this work with my requirements, if so use this"*) vs. **SuperDoc** (`superdoc` / `@superdoc-dev/react`) vs. a hybrid approach, and pick the architecture that genuinely works end-to-end on Windows + Linux without unmaintainable C++ build pipelines.

### 2.2 AI Agent Integration (Claude Code, Codex, Antigravity)
- Support all three CLI providers through a unified provider abstraction:
  - **Claude Code CLI** (`claude`) — e.g. `claude -p --output-format stream-json --add-dir <dir>`
  - **OpenAI Codex CLI** (`codex`) — e.g. `codex exec --json --add-dir <dir>`
  - **Antigravity CLI** (`agy`) — e.g. `agy -p --output-format stream-json --add-dir <dir>`
- **In-app Windows CLI installer** (CLI tools only, NOT GUI apps):
  - Detect whether each CLI is installed and on `PATH` (or standard Windows install locations like `%LOCALAPPDATA%` / `%USERPROFILE%\.local\bin`).
  - Allow users to trigger installation from the app (PowerShell native installers / `winget` / `npm` fallback) with clear live progress and error reporting.
  - Known Windows CLI install commands:
    - Claude Code: `irm https://claude.ai/install.ps1 | iex` (or `winget install Anthropic.ClaudeCode`)
    - Codex CLI: `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"` (or `npm install -g @openai/codex`)
    - Antigravity CLI: `irm https://antigravity.google/cli/install.ps1 | iex`
- **Authentication UX**:
  - Provide copyable terminal commands (`claude`, `codex login`, `agy`) and an "Open Terminal" helper + live auth/health status check inside the app. No requirement for in-app OAuth flows.

### 2.3 Setup Flow, Reference Directory & Always-Active Writing Skill
- **Step 1 — Provider Setup:** Choose default provider (Claude Code / Codex / Antigravity), check/install CLI, copy auth command, verify readiness.
- **Step 2 — Reference Directory:** User selects a folder (e.g., company SOPs, templates, past `.docx`/`.md`/`.pdf`/`.txt` documents) that agents are granted read access to for multi-file research and style discovery.
- **Step 3 — Always-Active Writing & Formatting Skill (First Goal):**
  - During setup, guide the user to generate their canonical **Writing & Formatting Skill** (`SKILL.md` stored in app/workspace config, plus optional sync/export to provider skill directories).
  - The chosen agent scans sample documents from the reference directory (extracting text/structure from `.docx` files safely) and/or takes user preferences (language, tone, formatting rules, heading conventions, forbidden phrases, corporate terminology) to synthesize a comprehensive skill document containing **many generalized before/after and structural examples**.
  - This skill is **always active**—automatically prepended/loaded for every AI writing, rewriting, formatting, and autocomplete action.
  - Users can view, edit, test, and regenerate the skill at any time.

### 2.4 Core Editor + AI Workflow
- **Autocomplete:** Inline or cursor-adjacent suggestions while typing (debounced + manual shortcut like `Ctrl+Space` / `Tab` to accept, `Esc` to dismiss), explicitly guided by the always-active writing skill and surrounding document context. Must account for CLI startup/turn latency so typing never blocks.
- **Formatting & Editing Assistant:** Side panel / command bar to run instructions on the current selection or entire document (e.g., "format according to our house style", "turn this into a structured table", "draft section 3 based on the SOPs in my reference folder").
- **Preview Changes:** AI edits must be clearly previewed before becoming final—either as native `.docx` Track Changes (insertions/deletions/comments with Accept / Reject / Accept All / Reject All) and/or visual diff cards mapped cleanly to document blocks, preserving `.docx` fidelity on save.

## 3. Architecture Candidates for Astra to Evaluate

### Candidate A: ONLYOFFICE Desktop Editors (Managed/Installed) + Custom ONLYOFFICE AI Plugin + Local Companion App
- **How it works:**
  - App detects/installs official ONLYOFFICE Desktop Editors on Windows (`winget install ONLYOFFICE.DesktopEditors`) and installs our custom ONLYOFFICE plugin into ONLYOFFICE's `sdkjs-plugins` directory.
  - A local companion app (Tauri/Electron or Rust+React web UI) runs on `127.0.0.1` and handles: onboarding wizard, CLI installation & auth status, reference directory management, always-active writing skill editor/generator, and the HTTP/WebSocket bridge that executes `claude` / `codex` / `agy` and serves results to the ONLYOFFICE plugin.
  - Inside ONLYOFFICE, our plugin uses `window.Asc.plugin` (`InputHelper` for cursor autocomplete popup, `callCommand` + Document Builder `Api` for rich formatting, styles, tables, native Track Changes, and comments).
- **Pros:** ~99% Word layout & `.docx` round-trip parity; full Word-like Ribbon UI familiar to non-technical users; zero C++ compilation (`x2t` ships inside official ONLYOFFICE Desktop Editors); real native Track Changes.
- **Cons / Risks:** Two-surface UX (companion app + ONLYOFFICE window); ONLYOFFICE plugin sandbox/iframe quirks and canvas-only `InputHelper` (popup list rather than translucent ghost text); automated testing of ONLYOFFICE desktop plugin requires either ONLYOFFICE installed or a test harness/mock host; AGPLv3 considerations.

### Candidate B: Unified Desktop App (Tauri v2 + React) with Embedded SuperDoc (`superdoc` / `@superdoc-dev/react`)
- **How it works:**
  - Single desktop window built with Tauri v2 (Rust backend) + React/TypeScript frontend embedding `superdoc` (v2.38.0) for direct OOXML `.docx` editing, pagination, Track Changes, and comments.
  - Rust backend handles local file I/O, Windows CLI installation/detection, process spawning for `claude`/`codex`/`agy`, reference directory indexing/text extraction, and persistent skill storage.
  - Frontend owns the full DOM: Word-style toolbar, SuperDoc canvas, inline ghost-text autocomplete, AI chat/formatting sidebar, visual change preview/accept/reject, and setup wizard.
- **Pros:** Single cohesive desktop app (best UX for non-technical users); 100% buildable from source via npm + Cargo on both Linux and Windows; real DOM control for autocomplete and diff previews; easy to test end-to-end headlessly in Playwright/Vitest + Rust unit tests; direct OOXML manipulation (no lossy HTML conversion).
- **Cons / Risks:** SuperDoc `.docx` parity vs. ONLYOFFICE on complex corporate Word documents (needs verification of exact capabilities: tables, headers/footers, styles, Track Changes export, round-trip fidelity); AGPL-3.0 license on `superdoc`.

### Candidate C: Hybrid / Pluggable Editor Backend (Unified App with SuperDoc + ONLYOFFICE Plugin Companion)
- **How it works:** Core backend (bridge + CLI manager + reference workspace + always-active writing skill + structured OOXML diff/patch engine) is cleanly separated from the editor surface, with one primary surface built first and optional adapter for the second.

## 4. Questions Astra Should Decide & Propose

1. **ONLYOFFICE vs. SuperDoc vs. Hybrid:** Does ONLYOFFICE truly satisfy all user requirements (including autocomplete, formatting, preview changes, Windows non-technical UX, and verifiable build/testability), or is ONLYOFFICE Desktop Editors + plugin or SuperDoc + Tauri the stronger choice? Give a decisive recommendation with concrete trade-offs.
2. **Concrete Stack & Repository Layout:** Propose the exact tech stack (e.g. Tauri v2 + Rust + React/Vite/TS, or Electron/Node + TS, or Rust daemon + ONLYOFFICE plugin), module boundaries, IPC/HTTP contract, and test strategy.
3. **Always-Active Writing Skill Architecture:** Define the canonical skill format, bootstrap pipeline (scanning `.docx`/`.md`/`.txt` in the reference directory, generating generalized examples), and how it is injected consistently across `claude`, `codex`, and `agy` without leaking or breaking structured edit outputs.
4. **Autocomplete Latency & UX Design:** How to make autocomplete responsive when backed by CLI agents (`claude`, `codex`, `agy`) without blocking typing (e.g., persistent session/fast model flags, debouncing, context windowing, caching, explicit trigger).
5. **Structured Edits & Preview Changes Protocol:** Exact protocol between AI agents and the document engine so edits are reliable, formatting-aware, and always previewable/reversible (native Track Changes / structured patch ops) with minimal `.docx` breakage.
6. **Implementation Milestones for Sol:** Break the approved architecture into clean, verifiable implementation phases that Sol can build and test thoroughly on Linux (with Windows packaging/commands cleanly supported and unit-tested).

## 5. Non-Goals (MVP)
- VBA / Word macros.
- Cloud backend, hosted accounts, or multi-user live collaboration server.
- Microsoft Word Office.js Add-in.
- Writing a `.docx` rendering engine from scratch.
