# Plan 001: DocPilot — AI-Native DOCX Editor for Non-Technical Company Users

- **Status:** Approved Architecture (Milestone 0 ONLYOFFICE Gate Failed -> Fallback Activated: Unified Tauri v2 + Embedded SuperDoc)
- **Repository:** `~/Github/docpilot` (`/mnt/SSD_NVME_4TB/GitHub/docpilot`)
- **Architecture Review Source:** `handoffs/astra-architecture-review.md` (Astra `gpt-6.2-astra`)
- **Milestone 0 Host Qualification Evidence:** `handoffs/sol-wave-1-handoff.md` (Sol `gpt-6.1-sol`, commit `3b97d35`)
- **Primary Target OS:** Windows 10/11 (company systems without Microsoft Word Add-ins)
- **Development & Local Verification OS:** Linux (FirstpickEOS, Rust 1.100.0, Node 26.13.1, Chromium, Playwright)

---

## 1. Architecture Decision & Milestone 0 Qualification Result

### 1.1 Why ONLYOFFICE Desktop Editors Failed Milestone 0 (Empirical Evidence)
Per Astra's architecture review, we ran a real-host Milestone 0 qualification on installed `onlyoffice-bin 10.0.0-1` in isolated `Xvnc` (`commit 3b97d35`, `handoffs/sol-wave-1-handoff.md`):
1. **Current DOCX export broken on Desktop Editors:** `GetFileToDownload("docx")` failed on both our synthetic memo and ONLYOFFICE's own blank `.docx`, timing out after 20s and putting the document into a visible error/spinner state (confirmed as a Desktop Editors vendor bug).
2. **No trustworthy save acknowledgement:** Native `Ctrl+S` and Discard both closed the plugin WebSocket with identical code `1001`, making it impossible to distinguish Save from Discard reliably before publishing a reviewed copy.
3. **Additional host friction:** `GetParaId()` returned `0` for every paragraph in the synthetic memo, and Linux per-user plugin paths differed from documentation (`data/sdkjs-plugins/{GUID}`).

### 1.2 Activated Fallback Architecture: Single-Window Tauri v2 + Embedded SuperDoc
Per Astra's pre-approved fallback rule, we switch to a **single-window desktop application built with Tauri v2 (Rust backend) + React/TypeScript/Vite frontend embedding SuperDoc (`superdoc@2.38.0` + `@superdoc/react@2.33.0`)**:
- **Direct OOXML editing & exact byte export:** SuperDoc edits `.docx` natively (pagination, headers/footers, styles, lists, tables, Track Changes, comments) and exports exact `.docx` bytes in-process (`export({ triggerDownload: false })`), guaranteeing even the final unsaved keystroke is captured before Rust validates and publishes the file.
- **Single-window non-technical UX:** Users open one DocPilot desktop app—no separate ONLYOFFICE install, no plugin folders, no loopback WebSocket trust boundary for the editor (all backend calls go through narrow native Tauri IPC commands).
- **Superior AI UX & testability:** Full editor & DOM control for caret-anchored autocomplete, visual diff/change preview cards, native Track Changes preservation, and full headless Playwright Chromium E2E testing against the real editor engine on our `.docx` corpus.
- **Licensing note:** `superdoc@2.38.0` and `@superdoc/react@2.33.0` are dual-licensed AGPL-3.0 / commercial; document this clearly in `README.md` for company distribution decisions.
- **Keep `plugins/docpilot/` and `tests/host/` archived/clean:** Remove the diagnostic ONLYOFFICE probe artifacts or move/mark them cleanly so the repository has one canonical, maintainable architecture (keeping the Milestone 0 evidence in git history `3b97d35` and `handoffs/sol-wave-1-handoff.md`).

---

## 2. Disposition of Astra Architecture Review Findings (Carried Forward)

All security, isolation, skill, and fidelity invariants from Astra's review remain mandatory:
1. **DOCX fidelity & safe publication (Blocker #1):** Preserve source byte-for-byte; validate exported `.docx` packages in Rust (`zip` + `quick-xml`: ZIP CRCs, `[Content_Types].xml`, relationships, protected parts vs. original manifest, detect encrypted/signed/corrupt/macro-bearing files); atomic sibling-staging no-replace publication + recovery journal.
2. **Read-only brokered reference research (Blocker #2):** Never pass `--add-dir` to Codex/CLIs or run CLIs inside company directories. Rust `references/` scans read-only under the selected directory handle (symlink/junction/escape guard, bounded decompression/file counts) and brokers bounded `search` / `read` chunks while CLIs run in empty app-owned job directories with tools disabled.
3. **Snapshot/target identity & revision preservation (Blocker #3):** Bind every proposal and autocomplete result to `(sessionId, snapshotId, targetHandle, skillHash)`. Validate live target preconditions before applying; never clobber existing human Track Changes or comments.
4. **CLI installer & auth verification (High #4):** Track `installedVersion`, `authState (unknown | signed_out | signed_in)`, and `healthState (untested | ready | offline | quota | policy_blocked | incompatible)` independently. Explicit Windows CLI installers (CLI only, never GUI apps), copyable terminal auth commands (`claude auth login`, `codex login`, `agy`), neutral-cwd terminal helper, and user-initiated bounded connection test for `agy`.
5. **First-run skill flow & privacy (High #5):** First screen is **"Create your writing and formatting skill"** with provider connection & reference directory picker integrated inside it. Generate >=12 generalized examples, flag verbatim/PII matches, require human approval, store canonical `skills/writing-formatting/SKILL.md` with SHA-256 hash, inject into every action via one `prompt.rs` builder.
6. **SuperDoc peer dependency pinning (Medium #8):** Pin `superdoc@2.38.0` and `@superdoc/react@2.33.0` with required peers.

---

## 3. Repository Layout & Tech Stack

**Stack:** Tauri v2 (Rust stable, Tokio, Serde, `sha2`, `zip`, `quick-xml`, `jsonschema`), React + TypeScript + Vite, `superdoc@2.38.0` + `@superdoc/react@2.33.0`, Vitest + Cargo tests + Playwright Chromium E2E.

```text
docpilot/
├── package.json                         # Scripts: check, build, test, test:protocol, test:setup, test:editor, test:e2e, fixtures
├── protocol/
│   ├── schemas/                         # v1 JSON Schemas (edit-proposal, completion, research-request, search, read, skill-draft)
│   ├── fixtures/                        # Golden valid/invalid fixtures
│   └── src/                             # Shared TypeScript types, validators, card coalescing
├── apps/desktop/
│   ├── index.html
│   ├── package.json / vite.config.ts
│   ├── src/
│   │   ├── api/                         # Typed Tauri IPC bridge (with deterministic web/mock adapter for Playwright browser tests when outside Tauri)
│   │   ├── editor/                      # SuperDoc editor wrapper, snapshot/handle extractor, static edit applier (replaceText, setParagraphStyle, setList, insertParagraphAfter, replaceWithTable), Track Changes preservation, autocomplete controller (450ms debounce, 32-entry 30s cache, caret revalidation)
│   │   ├── components/
│   │   │   ├── SkillWizard.tsx          # First-run "Create your writing and formatting skill" flow (provider + reference dir + preferences + generate/manual + PII/verbatim check + >=12 examples + scratch test + approve)
│   │   │   ├── ProviderPanel.tsx        # Claude Code, Codex, Antigravity cards: Windows CLI install button + progress, copy auth command, open terminal, live status + Test connection
│   │   │   ├── SkillManager.tsx         # Active SKILL.md editor, Markdown preview, SHA-256 badge, <=12 KiB budget meter, rollback, regenerate
│   │   │   ├── EditorWorkspace.tsx      # Full SuperDoc DOCX editor + Word toolbar + inline autocomplete popup + AI Copilot/Review sidebar (before/after/style/table/citation cards, Accept/Reject/Accept All/Reject All, Save Reviewed Copy)
│   │   │   └── RecoveryBanner.tsx       # Open document, working copy status, interrupted-session recovery
│   │   └── App.tsx
│   └── src-tauri/
│       ├── Cargo.toml
│       ├── tauri.conf.json
│       └── src/
│           ├── lib.rs / main.rs         # Tauri v2 app & narrow IPC commands
│           ├── documents/               # Safe working copy, OOXML ZIP/XML semantic validator, recovery journal, atomic checked publication
│           ├── providers/               # claude, codex, agy adapters: detect, Windows CLI install runner, copyable auth commands, status probes, isolated stdin-envelope subprocess runner, process-tree cleanup
│           ├── references/              # Read-only bounded scanner/extractor (DOCX, MD, TXT, bounded PDF), symlink/escape guard, chunk index, lexical search, brokered search/read
│           ├── skill.rs                 # Canonical skills/writing-formatting/SKILL.md parser/validator, PII/verbatim overlap detector, SHA-256 atomic activation & rollback
│           └── prompt.rs                # Single canonical request builder injecting full approved skill + schema + untrusted-data framing
├── tests/
│   ├── fixtures/                        # Synthetic DOCX corpus (memo, duplicate paragraphs, nested numbering, merged table, header/footer, human revisions/comment, corrupt/encrypted negatives) + fake deterministic CLIs
│   └── e2e/                             # Playwright Chromium tests: SuperDoc DOCX round-trip + edit/autocomplete qualification, first-run skill wizard, providers, reference research, review cards, screenshots
├── README.md
└── plans/planned/001-initial-architecture-and-mvp.md
```

---

## 4. Core Component Contracts

### 4.1 Multi-Provider CLI Integration (`claude`, `codex`, `agy`)
- **Windows CLI install actions (CLI tools only, never GUI apps):**
  - **Claude Code:** `winget install --exact --id Anthropic.ClaudeCode --source winget` (fallback: staged native PowerShell script from `https://claude.ai/install.ps1`)
  - **Codex CLI:** staged native PowerShell script from `https://chatgpt.com/codex/install.ps1` (fallback if managed Node exists: `npm install -g @openai/codex`)
  - **Antigravity CLI:** staged native PowerShell script from `https://antigravity.google/cli/install.ps1` (`%LOCALAPPDATA%\agy\bin\agy.exe`)
  - PowerShell installers download to a private staging file, check integrity/policy, and invoke `powershell.exe -NoLogo -NoProfile -File <path>` by argv—never piping arbitrary text into `iex` or altering machine execution policy.
- **Copyable auth commands + Open Terminal (neutral cwd):**
  - `claude auth login`
  - `codex login`
  - `agy`
- **Isolated non-interactive execution (empty app-owned job dir, UTF-8 stdin envelope, NO `--add-dir`):**
  - `claude -p --output-format json --tools "" --strict-mcp-config --permission-mode dontAsk --disable-slash-commands --no-session-persistence` (plus `--restricted --safe-mode` when supported)
  - `codex -a never --disable hooks --disable plugins --disable shell_tool --disable unified_exec -c web_search="disabled" exec --ephemeral --skip-git-repo-check --sandbox read-only --json --output-schema <SCHEMA> -` (plus `--ignore-user-config --ignore-rules` when supported)
  - `agy --input-format stream-json --output-format stream-json --disable-slash-commands --mode=plan --sandbox --settings <POLICY> --print-timeout 90s` with strict deny policy JSON
  - Deadlines: status 5s, connection probe 20s, auto completion 4s, manual completion 15s, edit/research 90s/turn & 180s total, installer 5m; process-group / Windows Job Object cleanup.

### 4.2 Reference Directory Research & Always-Active Writing Skill
- **First screen:** **Create your writing and formatting skill** (integrated provider setup, reference folder picker with scanned/skipped file diagnostics, preferences, AI skill generation with >=12 generalized examples OR manual authoring, verbatim/PII match warnings, scratch test, approve & activate).
- **Read-only bounded extraction (`references/`):** No-follow symlinks/reparse points, path containment check, <=25 MiB/file, <=128 MiB expanded ZIP, <=4096 entries, <=500 files with visible truncation notice, external XML resolution disabled; DOCX paragraphs/headings/styles/tables, UTF-8 MD/TXT, bounded PDF text extraction.
- **Brokered research:** Agent emits `{"v":1,"kind":"search","query":"...","limit":1..6}` or `{"v":1,"kind":"read","chunkIds":[...]}` (only request-issued IDs, max 6 per call, max 2 follow-up rounds, max 12,000 total excerpt chars).
- **Always-active `skills/writing-formatting/SKILL.md`:** Constrained front matter + 4 sections (`Voice and terminology`, `Structure and headings`, `Formatting, lists and tables`, `Generalized examples`), <=12 KiB budget warning, atomic SHA-256 activation preserving previous revision, single `prompt.rs` builder injecting the full approved skill into every action (chat, rewrite, formatting, research, autocomplete).

### 4.3 Editor, Autocomplete, Structured Proposals & Safe Publication
- **SuperDoc editing & snapshot handles:** Capture stable block handles (`b0`, `b1`, ...) with paragraph index, text fingerprint, style, and range offsets; re-validate live target handle & text before applying any accepted card.
- **Structured edit ops (v1 schema):** `replaceText`, `setParagraphStyle`, `setList` (`bullet` | `number`), `insertParagraphAfter`, `replaceWithTable` (rectangular, plain Unicode text). Coalesce compatible ops on the same target into one visual preview card showing before/after text, style/list/table preview, and citations.
- **Track Changes & human revision preservation:** Support Suggesting/Track Changes mode for AI edits when enabled; **Accept / Reject / Accept All / Reject All** act exclusively on DocPilot's proposal cards and NEVER touch unrelated human revisions or comments.
- **Autocomplete:** 450ms idle debounce + manual `Ctrl+Space` / "Suggest continuation" trigger, 1,500 chars preceding / 300 following context, <=160 Unicode scalar plain-text suffix, 32-entry 30s per-doc memory cache keyed by `(provider, model, skillHash, docId, blockId, offset, contextHash)`, caret & context re-validation before insertion, Enter/Click inserts once, Escape dismisses mutation-free, auto-fallback to manual mode on repeated >4s cold timeouts.
- **Safe DOCX Publication & Recovery:** Export live `.docx` bytes directly from SuperDoc -> pass to Rust `documents` service -> verify ZIP CRCs, `[Content_Types].xml`, relationships, protected parts vs. original manifest -> stage sibling file, flush, verify, atomic no-replace move to user-chosen destination (byte-copy source directly if unmodified). Persist working copy & recovery journal under private app data.

---

## 5. Phased Implementation Plan for Sol

### Wave 1 — Complete Rust Backend, Protocol Expansion & SuperDoc Editor Core (`sol-impl-superdoc-wave-1`)
- **Write boundary:** `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `protocol/**`, `apps/desktop/**`, `tests/fixtures/**`, `tests/e2e/**` (plus clean removal of obsolete ONLYOFFICE diagnostic files in `plugins/docpilot/` and `tests/host/`).
- **Deliverables:**
  1. Complete Rust Tauri v2 backend (`apps/desktop/src-tauri/`): `documents/`, `providers/`, `references/`, `skill.rs`, `prompt.rs`, narrow Tauri IPC commands, plus full Rust unit & integration test suite using synthetic `.docx` fixtures and deterministic fake CLI binaries (`claude`, `codex`, `agy`).
  2. SuperDoc Milestone 0 qualification & editor integration (`apps/desktop/src/editor/`): pin `superdoc@2.38.0` + `@superdoc/react@2.33.0`, verify real `.docx` loading, live editing + final-keystroke byte export, autocomplete popup/accept/dismiss/stale-invalidation, all 5 structured edit operations (`replaceText`, `setParagraphStyle`, `setList`, `insertParagraphAfter`, `replaceWithTable`), visual preview cards Accept/Reject preserving existing human `<w:del>`/`<w:ins>` & comments, and Rust OOXML semantic validation + atomic publish on our 8 synthetic `.docx` fixtures.
  3. Complete `protocol/` v1 schemas + Rust & TS validation parity.
- **Required validation (via `t3-build`):**
  - `t3-build npm run test:protocol`
  - `t3-build cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
  - `t3-build npm run test:editor` (Playwright Chromium real SuperDoc DOCX qualification with screenshots + exported `.docx` OOXML integrity verification)

### Wave 2 — Complete Desktop Launcher UI, First-Run Skill Wizard, Full E2E & Polish (`sol-impl-superdoc-wave-2`)
- **Write boundary:** `apps/desktop/src/**`, `apps/desktop/index.html`, `tests/e2e/**`, `README.md`, `package.json` scripts (plus minor Rust IPC glue if needed).
- **Deliverables:**
  1. Complete, intuitive React + TypeScript desktop UI for non-technical company users:
     - First-run **Create Your Writing & Formatting Skill** wizard (provider connect/install, reference folder picker & skipped-file diagnostics, style preferences, AI skill generation with >=12 generalized examples + manual editor, verbatim/PII warnings, scratch test, approve & activate).
     - **Providers View** (Claude Code, OpenAI Codex, Antigravity: Windows CLI install button + progress/cancel/policy errors, copyable terminal auth command + Open Terminal button, live installed/auth/health status + Test Connection for `agy`).
     - **Writing Skill Manager** (view/edit `SKILL.md`, escaped Markdown preview, SHA-256 badge, <=12 KiB budget meter, rollback to previous approved version, regenerate).
     - **Editor Workspace** (SuperDoc `.docx` editor + AI Copilot sidebar: prompt box, reference citations, autocomplete popup & manual trigger, visual change cards with Accept/Reject/Accept All/Reject All, Track Changes toggle, Working Copy badge, Save Reviewed Copy, Recovery banner).
  2. Complete test suites:
     - `npm run test:setup` (end-to-end request builder + skill hash propagation across all 3 fake CLI adapters + multi-file brokered research A+B vs C + negative reference security tests).
     - `npm run test:e2e` (Playwright Chromium E2E across wizard, providers, skill manager, editor workspace, change cards, responsive viewport, capturing screenshots).
     - `npm run check` (TS typecheck, Vitest suites, production Vite build, `cargo test`, `cargo clippy`).
  3. Comprehensive `README.md` (Windows user setup, CLI install/auth, Linux dev/test, AGPL-3.0 SuperDoc notice, explicit Windows/Word qualification checklist).

### Wave 3 — Sol Review Pass & Fixes
- Independent read-only review by Sol (`gpt-6.1-sol`, `role: "review"`) inspecting code quality, contract alignment, error handling, edge cases, and tests; parent dispositions findings and applies accepted fixes.

### Wave 4 — Independent Final Reviews by Neon & Astra
- Parallel read-only final reviews by **Neon** (`antigravity` / `gemini-4-neon`) and **Astra** (`codex` / `gpt-6.2-astra`) checking architecture compliance, security/trust boundaries, DOCX round-trip guarantees, UX, and verification evidence.
- Parent dispositions every finding, applies accepted fixes, re-verifies all checks, and reports final results.

---

## 6. Non-Goals (MVP)
- VBA / Word macros.
- Cloud backend or multi-user live collaboration server.
- Microsoft Word Office.js Add-in.
- Certifying Windows-only installers or Microsoft Word COM rendering on Linux (implemented cleanly for Windows and explicitly listed as Windows-gated in the verification report).
