# Plan 001: DocPilot — AI-Native DOCX Editor Built on ONLYOFFICE Desktop Editors

- **Status:** Approved Architecture & Implementation Plan (Post-Astra Review)
- **Repository:** `~/Github/docpilot` (`/mnt/SSD_NVME_4TB/GitHub/docpilot`)
- **Architecture Review Source:** `handoffs/astra-architecture-review.md` (Astra `gpt-6.2-astra`, all 8 findings dispositioned and accepted below)
- **Primary Target OS:** Windows 10/11 (company systems without Microsoft Word Add-ins)
- **Development & Local Verification OS:** Linux (FirstpickEOS, with `onlyoffice-desktopeditors` 10.0.0-1, `Xvnc`, Chromium, Rust 1.100.0, Node 26.13.1)

---

## 1. Approved Architectural Decision

**Use official ONLYOFFICE Desktop Editors as the sole document editor, paired with a per-user DocPilot ONLYOFFICE plugin and a Tauri v2 (Rust + React/TypeScript) local desktop launcher/companion.**

- **Why ONLYOFFICE Desktop Editors wins:** Official Desktop Editors already ships the complete Word-like editing surface, styles, pagination, tables, comments, revision review, and native `x2t` converter without us building or shipping custom C++ binaries or a Document Server. Its plugin SDK natively provides `InputHelper` (cursor-anchored autocomplete popup) and `callCommand` + Office Document Builder `Api` (paragraphs, ranges, styles, lists, tables, Track Changes).
- **Fallback rule:** If real host qualification fails an essential requirement (plugin load, authenticated loopback bridge, caret autocomplete, structured edit/preview, undo, or safe DOCX publication) with no supported fix, switch to **embedded SuperDoc** pinned to the compatible pair `superdoc@2.38.0` + `@superdoc/react@2.33.0` (not `@superdoc-dev/react@1.18.2`).
- **Single-writer document rule:** ONLYOFFICE Desktop Editors is the **sole writer** of live document content. The Rust backend validates OOXML packages (`zip` + `quick-xml`) and publishes verified copies atomically, but never rewrites live OOXML XML behind the editor's back.

---

## 2. Disposition of Astra Architecture Review Findings

| # | Severity | Finding | Disposition | Action Integrated |
|---|---|---|---|---|
| 1 | Blocker | "~99% Word fidelity" had no corpus or break definition | **Accepted** | Replaced with synthetic `.docx` fixtures, semantic OOXML integrity checks (ZIP CRCs, content types, relationships, protected parts, revision preservation), source byte preservation, and verified copy publication. |
| 2 | Blocker | Codex `--add-dir` grants writable access and discovers repo configs | **Accepted** | Never pass `--add-dir` or run CLIs inside company directories. Broker read-only multi-file research from Rust `references/` via bounded chunk IDs (`search` / `read`), running CLIs in an empty app-owned job dir with tools disabled. |
| 3 | Blocker | Missing snapshot/target identity, risk of clobbering human revisions or wrong tab | **Accepted** | Bind every request/proposal to `(sessionId, editorInstanceId, snapshotId, opaqueTargetHandle, skillHash)`. Apply static `callCommand` handlers only on explicit user acceptance; never run global search-replace or clobber existing human revisions. |
| 4 | High | Zero exit code does not prove usable CLI login; Antigravity has no `auth status` | **Accepted** | Track `installed/version`, `auth (unknown/signed-out/signed-in)`, and `service health (untested/ready/offline/quota/policy-blocked/incompatible)` independently. Support explicit Windows CLI installers (WinGet / pinned PowerShell / npm fallback), copyable terminal auth commands, and a bounded user-initiated connection probe for `agy`. |
| 5 | High | First-run flow & skill privacy ambiguous | **Accepted** | First screen is **"Create your writing and formatting skill"** with provider connection & reference directory selection embedded inside that task. Require human approval of >=12 generalized examples, flag verbatim/PII leaks, store one canonical `skills/writing-formatting/SKILL.md` with SHA-256 hash, inject into every action via one `prompt.rs` builder. |
| 6 | High | Loopback WebSocket needs explicit authentication & narrow trust boundary | **Accepted** | Bind OS-assigned `127.0.0.1` port; write per-launch random client+server credentials into user-private pairing config; require mutual credential handshake before any context flows; restrict WebSocket to document actions only; keep install/FS/publish in native Tauri commands. |
| 7 | High | Real plugin autocomplete, latency budget, and undo semantics need real-host tests | **Accepted** | Milestone 0 verifies real plugin load, loopback auth, `InputHelper` suggestion/insert, structured edits, preview accept/reject, undo, and DOCX publication on installed `onlyoffice-desktopeditors` in isolated `Xvnc`. Enforce latency budgets, cancellation, and manual fallback. |
| 8 | Medium | SuperDoc React wrapper peer mismatch | **Accepted** | Documented `@superdoc/react@2.33.0` + `superdoc@2.38.0` as the pinned fallback pair. |

---

## 3. Repository Layout & Tech Stack

**Stack:** Tauri v2 (Rust stable, Tokio, Axum WebSockets, Serde, `sha2`, `zip`, `quick-xml`, `jsonschema`), React + TypeScript + Vite for both the desktop launcher UI and the ONLYOFFICE plugin pane, Vitest + Cargo tests + Playwright Chromium + isolated Linux `Xvnc` ONLYOFFICE host harness.

```text
docpilot/
├── package.json                       # Workspace scripts: check, build, test, test:protocol, test:setup, test:e2e, test:host
├── protocol/
│   ├── schemas/                       # v1 JSON Schemas (edit-proposal, completion, research-request, skill-draft, ws-messages)
│   ├── fixtures/                      # Golden valid/invalid request & response fixtures
│   └── src/                           # Generated/shared TypeScript types & schema validators
├── apps/desktop/
│   ├── index.html
│   ├── src/                           # React + TS launcher UI: First-run Skill Wizard, Providers, Reference Dir, Skill Editor, Documents/Publish/Recovery
│   └── src-tauri/
│       ├── Cargo.toml
│       ├── tauri.conf.json
│       └── src/
│           ├── lib.rs / main.rs       # Tauri v2 app, narrow native commands, private app-data storage
│           ├── bridge.rs              # Authenticated 127.0.0.1 Axum WebSocket server + session binding + pairing config
│           ├── plugin_installer.rs    # Per-user ONLYOFFICE plugin install/repair/pairing (Windows + Linux)
│           ├── documents/             # Safe open/working copy, OOXML ZIP/XML validator, checkpoint journal, atomic checked publish
│           ├── providers/             # Typed CLI adapters (claude, codex, agy): detect, install plans/runner, auth helpers, status probe, isolated subprocess runner
│           ├── references/            # Read-only bounded scanner/extractor (DOCX, MD, TXT, bounded PDF), chunk index, lexical search, symlink/escape guard
│           ├── skill.rs               # Canonical skills/writing-formatting/SKILL.md parser, validator, PII/verbatim detector, SHA-256 atomic activation
│           └── prompt.rs              # Single canonical request builder injecting full approved skill + schema + untrusted-data framing
├── plugins/docpilot/                  # ONLYOFFICE Desktop Editors plugin(s)
│   ├── manifest / config.json         # Plugin GUIDs (system InputHelper + docked review pane, shipped as one installer unit)
│   ├── src/
│   │   ├── bridge-client.ts           # Authenticated WebSocket client, mutual credential handshake, session binding
│   │   ├── office-commands.ts         # Fixed static Asc.scope / callCommand operations (snapshot, replaceText, setParagraphStyle, setList, insertParagraphAfter, replaceWithTable, undo/postcondition checks)
│   │   ├── autocomplete.ts            # InputHelper controller, 450ms debounce, caret/context capture, stale invalidation, 32-entry 30s cache, manual trigger
│   │   └── pane/                      # Docked React review pane: prompt input, action modes, visual change cards (before/after, styles, tables, citations), Accept/Reject/Accept All/Reject All, Publish trigger
├── tests/
│   ├── fixtures/                      # Synthetic .docx corpus (memo, nested list, merged table, headers/footers, pre-existing revisions/comments, duplicate paragraphs, negative encrypted/corrupt fixtures) + fake deterministic CLIs
│   ├── e2e/                           # Playwright Chromium UI tests for launcher wizard, skill editor, providers, reference preview, review pane
│   └── host/                          # Real ONLYOFFICE Desktop Editors isolated Xvnc harness (Linux) + Windows qualification scripts
└── plans/planned/001-initial-architecture-and-mvp.md
```

---

## 4. Core Component Contracts & Security Invariants

### 4.1 Authenticated Loopback Bridge & Session Binding
- On startup, Rust binds Axum WebSocket to `127.0.0.1:0` (OS-assigned port), generates 256-bit random `clientToken` and `serverToken`, and writes a user-private (`0600` on Linux, user ACL on Windows) `pairing.json` into the DocPilot plugin directory.
- Plugin connects over `ws://127.0.0.1:<port>/ws`, sends `{ type: "hello", clientToken, pluginVersion }`, verifies `serverToken` in `{ type: "welcome", serverToken }` before transmitting any document data.
- Credentials never appear in query strings, URLs, documents, or diagnostic logs.
- Every document open creates a private working copy with a unique session filename (`docpilot-<sessionId>-<sanitized>.docx`) while leaving the user's original untouched. The plugin binds `(sessionId, editorInstanceId, workingFilename)` against pending launcher opens; unrecognized files or Save-As filename changes disable DocPilot mutations for that tab.

### 4.2 Three CLI Providers (`claude`, `codex`, `agy`)
- **Windows CLI install actions (CLI tools only, never GUI apps):**
  - **Claude Code:** `winget install --exact --id Anthropic.ClaudeCode --source winget` (fallback: verified native installer `https://claude.ai/install.ps1`)
  - **Codex CLI:** verified native installer `https://chatgpt.com/codex/install.ps1` (fallback when managed Node exists: `npm install -g @openai/codex`)
  - **Antigravity CLI:** verified native installer `https://antigravity.google/cli/install.ps1` (`%LOCALAPPDATA%\agy\bin\agy.exe`)
  - Never run unverified `irm | iex` directly on arbitrary text; download to private staging, inspect/verify, execute `powershell.exe -NoLogo -NoProfile -File <script>` by argv (with explicit user trigger, live redacted progress, cancel/retry, and clear policy-block guidance).
- **Copyable auth commands + terminal launcher:**
  - Claude Code: `claude auth login`
  - Codex CLI: `codex login`
  - Antigravity CLI: `agy`
- **Status model:** Separate `installedVersion`, `authState (unknown | signed_out | signed_in)`, and `healthState (untested | ready | offline | quota | policy_blocked | incompatible)` + last-checked timestamp.
- **Isolated non-interactive invocation (stdin UTF-8 envelope, empty app-owned job directory, NO `--add-dir`):**
  - `claude -p --output-format json --tools "" --strict-mcp-config --permission-mode dontAsk --disable-slash-commands --no-session-persistence` (plus `--restricted --safe-mode` when supported by probed version flags)
  - `codex -a never --disable hooks --disable plugins --disable shell_tool --disable unified_exec -c web_search="disabled" exec --ephemeral --skip-git-repo-check --sandbox read-only --json --output-schema <SCHEMA> -` (plus `--ignore-user-config --ignore-rules` when supported by probed version flags)
  - `agy --input-format stream-json --output-format stream-json --disable-slash-commands --mode=plan --sandbox --settings <POLICY> --print-timeout 90s` with strict deny policy JSON (`read_file(*)`, `write_file(*)`, `command(*)`, `read_url(*)`, `execute_url(*)`, `mcp(*)`)
  - Deadlines: version/status 5s, connection probe 20s, auto completion 4s, manual completion 15s, edit/research 90s/turn & 180s total, installer 5m. Clean process-tree termination (Linux process groups / Windows Job Object).

### 4.3 Reference Directory Research & Always-Active Writing Skill
- **First-run screen:** Directly opens **Create your writing and formatting skill**, embedding:
  1. Provider selection + install/auth verification (at least 1 provider ready; others connectable anytime; manual skill authoring also supported without a provider).
  2. Reference directory picker (optional/empty supported) showing scanned files, skipped files with reasons (symlinks/reparse points, lock files, encrypted/corrupt/oversized >25 MiB, >500 files truncation notice).
  3. Style preferences (language, audience, tone, document types) + **Generate Skill Draft** (or edit manually).
- **Read-only brokered research (`references/`):**
  - Strictly contained under selected root (no-follow symlinks, escape checks, bounded ZIP decompression ≤128 MiB / ≤4096 entries, external XML entities disabled).
  - Extracts DOCX paragraphs/headings/styles/tables, UTF-8 MD/TXT, and bounded PDF text.
  - Supports multi-turn brokered evidence requests from agents: `{"v":1,"kind":"search","query":"...","limit":1..6}` and `{"v":1,"kind":"read","chunkIds":[...]}` (max 2 follow-up rounds, max 12,000 excerpt chars, only IDs issued for this request).
- **Always-active `skills/writing-formatting/SKILL.md`:**
  - Constrained front matter (`name`, `description`, `schema_version`, `language`, `audience`) + required sections (`Voice and terminology`, `Structure and headings`, `Formatting, lists and tables`, `Generalized examples` with >=12 generalized examples in generated drafts).
  - Budget target ≤12 KiB (warn over budget, never silently truncate).
  - PII / verbatim-overlap scanner flags suspicious copied names/IDs/long passages before human approval.
  - Atomic activation computes SHA-256 `skillHash`, preserves previous approved revision, cancels in-flight requests, and invalidates completion caches & pending proposals.
  - Single `prompt.rs` builder injects the **full approved skill** into EVERY AI request (chat, rewrite, formatting, research drafting, and autocomplete).

### 4.4 Structured Edits, Autocomplete & Safe Publication
- **Edit Proposal Schema (v1):** Strictly validated JSON Schema with `v: 1`, `snapshot`, `sources` (unique chunk IDs), and `ops` (`replaceText`, `setParagraphStyle`, `setList`, `insertParagraphAfter`, `replaceWithTable`), payload ≤256 KiB, opaque target handles resolved from the snapshot, style validated against document style catalogue, plain Unicode text only (no XML control chars).
- **Review cards:** Compatible ops on the same target coalesce into one card. Cards display before/after text, style/list/table preview, and source citations. **Accept / Reject / Accept All / Reject All** act ONLY on DocPilot's proposal cards and NEVER modify or resolve unrelated human revisions/comments.
- **Apply & undo:** Re-validate live target handle & text fingerprint right before `callCommand`; apply validated `Asc.scope` payload in a single undo group where supported; verify postcondition; record per-card receipt; never auto-retry ambiguous applies.
- **Autocomplete:** `InputHelper` popup + manual "Suggest continuation" trigger. 450ms debounce, max 1,500 chars before / 300 after, single plain-text suffix ≤160 chars, 32-entry 30s per-doc memory cache keyed by `(provider, model, skillHash, docId, paraId, offset, contextHash)`. Re-validate caret & context on accept; Enter/Click inserts once; Escape dismisses mutation-free; auto-fallback to manual mode if repeated cold timeouts exceed 4s.
- **Safe DOCX Publication & Recovery:**
  - Source file stays untouched byte-for-byte.
  - Before publishing, inspect working copy ZIP/OOXML integrity (ZIP CRCs, `[Content_Types].xml`, relationships, protected parts vs. original manifest, detect encrypted/signed/corrupt files).
  - Publish to a new user-chosen `.docx` via sibling staging file + flush + atomic no-replace move (preserving prior output on lock/collision/error). Byte-copy source directly if unmodified.
  - Session journal persists recovery state so interrupted drafts appear cleanly on restart.

---

## 5. Phased Implementation Plan for Sol

Implementation runs sequentially in **two bounded implementation waves** (one active writer per wave, verified by parent between waves), followed by **Sol's review pass**, then **independent final reviews by Neon and Astra**.

### Wave 1 — Core Backend, Protocol, ONLYOFFICE Plugin & Real Host Vertical Slice (`sol-impl-wave-1`)
- **Write boundary:** `package.json`, `tsconfig.json`, `vitest.config.ts`, `protocol/**`, `apps/desktop/src-tauri/**`, `plugins/docpilot/**`, `tests/fixtures/**`, `tests/host/**` (plus minimal stub `apps/desktop/index.html` & `apps/desktop/src/` so Tauri builds cleanly).
- **Deliverables:**
  1. Workspace setup & `protocol/` v1 JSON Schemas, TypeScript types, and golden valid/invalid schema tests (`npm run test:protocol`).
  2. Complete Rust backend (`apps/desktop/src-tauri/src/`):
     - `documents/`: working-copy session manager, OOXML ZIP/XML semantic validator, recovery journal, atomic checked publication.
     - `providers/`: `claude`, `codex`, `agy` adapters (detect, Windows install plans/runner, auth commands, status probes, isolated stdin-envelope subprocess runner, process-tree cancellation, deterministic fake CLI test harness).
     - `references/`: bounded read-only extractor (DOCX, MD, TXT, bounded PDF), symlink/escape guard, chunk index, lexical search, brokered `search`/`read` handler.
     - `skill.rs` & `prompt.rs`: canonical `SKILL.md` parser/validator, verbatim/PII overlap detector, atomic SHA-256 activation, single request builder injecting approved skill into every action.
     - `bridge.rs` & `plugin_installer.rs`: authenticated `127.0.0.1` Axum WebSocket bridge, per-launch pairing tokens, session binding, per-user ONLYOFFICE plugin installer/repair (Windows & Linux paths).
     - Tauri native commands exposed cleanly to frontend.
  3. Complete ONLYOFFICE plugin (`plugins/docpilot/`): manifest/config (`InputHelper` + docked review pane), authenticated WebSocket client, fixed static `callCommand` Office API handlers (snapshot, duplicate-paragraph safe targeting, `replaceText`, `setParagraphStyle`, `setList`, `insertParagraphAfter`, `replaceWithTable`, Track Changes respect, undo/postcondition checks), autocomplete controller with debounce/cache/cancellation, and review pane UI.
  4. Synthetic `.docx` test corpus (memo, nested lists, merged table, headers/footers, pre-existing human revisions & comments, duplicate paragraphs, corrupt/negative fixtures) + deterministic fake CLIs.
  5. Real Linux ONLYOFFICE host harness (`tests/host/`) using isolated `Xvnc` + `HOME`/`XDG` isolation + plugin installation + real `desktopeditors` verification (with screenshot capture).
- **Required validation (run through `t3-build` on FirstpickEOS):**
  - `t3-build cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
  - `t3-build npm run test:protocol`
  - `t3-build npm run build:plugin`
  - `t3-build npm run test:host` (real ONLYOFFICE Desktop Editors qualification in isolated `Xvnc`, capturing screenshots and verifying plugin load, bridge auth, caret suggestion/insert, structured edit preview/accept/reject, preservation of human revision, and verified DOCX publication).

### Wave 2 — Complete Desktop Launcher UI, Skill Wizard, Full E2E & Release Checks (`sol-impl-wave-2`)
- **Write boundary:** `apps/desktop/src/**`, `apps/desktop/index.html`, `apps/desktop/vite.config.ts`, `apps/desktop/package.json`, `tests/e2e/**`, `README.md`, root `package.json` scripts (plus small backend glue if strictly needed for UI commands).
- **Deliverables:**
  1. Complete polished React + TypeScript desktop UI (`apps/desktop/src/`) tailored for non-technical company users:
     - **First-run screen: Create Your Writing & Formatting Skill** (integrated provider connect/install + reference folder picker with scanned/skipped file diagnostics + language/audience/tone preferences + AI skill generation or manual authoring + verbatim/PII warnings + >=12 generalized examples review + scratch-paragraph tester + approve & activate).
     - **Providers & Setup View:** Cards for Claude Code, OpenAI Codex, and Antigravity showing install status/version, one-click Windows CLI install button (with live progress/cancel/policy errors), copyable terminal auth command + Open Terminal button, live auth/health status + Test Connection button for `agy`.
     - **Writing Skill Manager:** View/edit active `SKILL.md` with Markdown preview, SHA-256 revision badge, size budget meter (≤12 KiB), rollback to previous approved revision, regenerate from reference folder.
     - **Documents, Workspace & Recovery View:** Open `.docx` (launches ONLYOFFICE with DocPilot bound), active sessions showing working-copy status, **Save Reviewed Copy** (checked atomic publish), and interrupted-session recovery panel.
  2. Full automated tests:
     - `npm run test:setup` (end-to-end request builder + skill hash propagation across all 3 provider adapters + brokered multi-file research fixture A+B vs C + negative reference security cases).
     - `npm run test:e2e` (Playwright Chromium E2E testing first-run skill wizard, provider cards, copy-auth, reference folder diagnostics, skill edit/activate, review pane accept/reject cards, responsive layouts, capturing screenshots for visual inspection).
     - `npm run check` (TypeScript typecheck, Vitest unit/protocol/setup suites, production plugin & frontend build, `cargo test`, `cargo clippy` / Tauri build check).
  3. Clear `README.md` with Windows installation, CLI setup, Linux development, licensing notes (ONLYOFFICE AGPLv3 notice), and explicit Windows/Word qualification checklist.

### Wave 3 — Sol Review Pass & Remediation
- Independent read-only review by Sol (`gpt-6.1-sol`, `role: "review"`) checking correctness, edge cases, protocol/plugin/Rust contract alignment, error handling, and test coverage, followed by parent disposition and targeted fixes.

### Wave 4 — Independent Final Reviews by Neon & Astra
- Parallel read-only final reviews by **Neon** (`antigravity` / `gemini-4-neon`) and **Astra** (`codex` / `gpt-6.2-astra`) covering architecture compliance, security/trust boundaries, ONLYOFFICE plugin & DOCX fidelity guarantees, UX for non-technical users, and verification evidence.
- Parent dispositions every finding, executes any accepted fixes, re-runs full verification, and delivers the final summary.

---

## 6. Non-Goals (MVP)
- VBA / Word macros.
- Hosted cloud server or multi-user real-time collaboration.
- Microsoft Word Office.js Add-in.
- Building a custom `.docx` rendering engine from scratch.
- Certifying Windows-only installers or Microsoft Word COM rendering on Linux (explicitly reported as platform-gated and prepared with Windows qualification scripts).
