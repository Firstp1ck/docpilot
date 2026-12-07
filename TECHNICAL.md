# Technical reference

This page describes how DocPilot works inside: its components, the data it stores, how documents are validated and saved, and how AI requests are built, run and checked. The [README](README.md) covers using the app and [DEVELOPMENT.md](DEVELOPMENT.md) covers building and testing it.

Paths below are relative to the repository root. `src-tauri/` means `apps/desktop/src-tauri/` and `src/` means `apps/desktop/src/`.

## Contents

- [Architecture](#architecture)
- [Application data](#application-data)
- [Documents](#documents)
- [AI requests](#ai-requests)
- [Applying and undoing edits](#applying-and-undoing-edits)
- [Reference folders](#reference-folders)
- [Writing skill](#writing-skill)
- [Providers](#providers)
- [Windows installer](#windows-installer)
- [Protocol schemas](#protocol-schemas)

## Architecture

DocPilot is a Tauri 2 app. The webview runs React and the SuperDoc editor. The Rust core owns every file on disk, every AI process and every check that decides whether AI output may reach the document. AI runs through the user's own command-line tools (Claude Code, Codex, Antigravity or Pi); DocPilot never calls a model API directly.

```text
React + SuperDoc (webview)  --Tauri commands-->  Rust core  --stdin/stdout-->  provider CLI
        |                                            |
   editor engine                         app data: sessions, skill,
   (apply, verify, undo)                 references, consent
```

The webview gets no `fs:*` or `dialog:*` permission. It reads and writes documents only through the Rust commands, which open native dialogs themselves.

### Source map

| Path | Owns |
|:---|:---|
| `src-tauri/src/lib.rs` | Tauri command layer, app startup, the unsaved-changes close guard |
| `src-tauri/src/state.rs` | `AppState`, the AI request pipeline, job cancellation, reference consent, default provider |
| `src-tauri/src/documents/mod.rs` | Sessions: open, resume, checkpoint, publish, startup recovery |
| `src-tauri/src/documents/package.rs` | `validate_docx_package`, the DOCX safety and fidelity validator |
| `src-tauri/src/prompt.rs` | Request envelope (`build`), action-to-schema mapping, output validation |
| `src-tauri/src/agent_session.rs` | Per-document conversation transcript, decisions, compaction |
| `src-tauri/src/providers/` | CLI detection, auth checks, isolation flags (`mod.rs`), process runner (`runner.rs`), context windows (`context.rs`), completion cache, Windows in-app install |
| `src-tauri/src/references/mod.rs` | Reference folder scan and the excerpt broker |
| `src-tauri/src/skill.rs` | Writing skill validation, activation and rollback |
| `src-tauri/src/storage.rs` | SHA-256 hashing, private directories, atomic writes |
| `src-tauri/src/bin/docx-validate.rs` | CLI wrapper around the validator, used by the browser test suites |
| `src/api/` | The bridge: `native.ts` (Tauri IPC), `demo.ts` (browser demo), `types.ts` (command typings) |
| `src/editor/EditorCore.ts` | Snapshot, verify, apply and undo over SuperDoc |
| `src/editor/DocumentContext.ts` | Reads the complete live document for the AI |
| `src/editor/AutocompleteController.ts` | Inline continuation |
| `src/editor/change-history.ts` | Undo and redo eligibility for applied edits |
| `src/components/EditorWorkspace.tsx` | Main editor workflow: run, review, accept, undo, save |
| `protocol/` | JSON schemas shared by Rust and TypeScript, generated validators |

### Native and demo bridge

`src/api/index.ts` uses the native Tauri bridge whenever the page runs inside Tauri. Otherwise it loads the browser demo bridge, which simulates providers and keeps its state in `localStorage` (`docpilot-browser-demo-v1`). No URL, storage flag or setting can swap the native bridge out inside a Tauri window.

Opening or resuming a document returns one binary frame: a little-endian `u32` header length, the session as JSON, then the raw DOCX bytes. Saving sends raw bytes with an `x-session-id` header. Progress for AI requests, skill drafts and installs streams over a Tauri `Channel`.

## Application data

Everything lives in Tauri's app data directory for the identifier `local.docpilot.desktop`: `%APPDATA%\local.docpilot.desktop` on Windows and `~/.local/share/local.docpilot.desktop` on Linux.

| Path | Contents |
|:---|:---|
| `sessions/sessions.json` | Journal of all sessions: original path and hash, working copy, checkpoint hash, package manifest, publish and recovery state |
| `sessions/<uuid>/working.docx` | The working copy at the last checkpoint |
| `sessions/<uuid>/agent-session.json` | Conversation transcript: turns, edit decisions with their undo data, compaction checkpoints |
| `skills/writing-formatting/SKILL.md` | The active writing skill |
| `skills/writing-formatting/previous.md` | The previous approved skill, used for rollback |
| `reference-root.json` | The selected reference folder, stored as raw OS path bytes |
| `reference-consent.json` | `{root, provider}` for the approved sharing, or `null` |
| `default-provider.json` | The default AI tool |
| `jobs/job-*/` | Empty working directory for one CLI run, deleted afterwards |
| `controls/controls-*/` | Output schema and deny policy handed to a CLI run |

Undo data and decisions stay in `agent-session.json` and are not sent to the AI. UI preferences such as theme, language and auto-save live in the webview's `localStorage`. The continuation cache is in memory only.

Every write goes through `storage::atomic_write`: a temporary file in the same directory, `fsync`, rename over the target, then `fsync` of the parent directory.

## Documents

### Opening and sessions

Opening a file reads at most 25 MiB, hashes it with SHA-256 and looks for a session with the same path and hash. If one exists, DocPilot resumes it, so reopening an unchanged source brings back the same working copy and conversation. Otherwise it validates the file and creates a new session directory. A changed source starts a new session with an empty conversation. If the matching session's working copy can't be resumed, the new session keeps that session's conversation and the damaged draft stays where it is.

Resuming fails with `checkpoint_changed` if the working copy's hash no longer matches the recorded checkpoint.

### Checkpoints

**Save working checkpoint** validates the editor's bytes against the session manifest, writes `working.docx` atomically and records the new hash. Auto-save does the same after each accepted AI edit or AI undo.

### Publishing a reviewed copy

**Save Reviewed Copy** never replaces an existing file:

1. Validate the bytes. The destination must end in `.docx` and must not exist (`collision`).
2. Write to a temporary file in the destination folder, `fsync` it, read it back and validate it again.
3. Record `Pending{destination, hash}` in the journal.
4. Move the file into place with a no-clobber rename. If another file appeared in the meantime, the rename fails and the result is `collision`.
5. `fsync` the folder and record `Published`.

If the editor's bytes equal the original's hash, DocPilot first re-reads the source and fails with `source_changed` if it differs.

### Startup recovery

On launch, DocPilot checks every session:

- A missing or invalid working copy becomes `NeedsRecovery`. The UI sends the user back to the untouched original.
- A valid working copy with a different hash is adopted as `RecoveredCheckpoint`.
- A `Pending` publish becomes `Published` if the destination holds the expected bytes, `Conflict` if it holds other bytes and `Draft` if it is absent.

Edits after the last checkpoint are not recoverable.

### Supported DOCX profile

`validate_docx_package` deliberately accepts a conservative subset of DOCX. It is not general Word compatibility and not full ECMA-376 schema validation.

| Limit | Value |
|:---|:---|
| File size | 25 MiB |
| Expanded size | 128 MiB |
| ZIP entries | 4096 |
| XML nesting depth | 128 |

It rejects:

- encrypted or legacy files (OLE header), corrupt ZIPs, unsafe, duplicate or symlinked entries, and size or CRC mismatches
- macros (`vbaProject`), digital signatures, embedded objects (`word/embeddings/`) and macro-enabled content types
- protected documents (`documentProtection`)
- missing core parts, non-UTF-8 XML, undefined entities, undeclared namespace prefixes and relationships that point outside the package or nowhere
- broken comment structure: every comment needs exactly one range start, range end and reference

When it checks an exported copy against its source, it also requires that non-editable parts are byte-identical, existing revisions keep their order, existing comments, anchors, headers and footers are unchanged, and relationships, numbering definitions and the section count are preserved.

## AI requests

### Request envelope

`prompt::build` is the only place that builds a request. The envelope contains:

- the fixed instructions, which tell the model that everything else is untrusted data and that it has no tools
- the approved writing skill and its hash
- `untrustedData.context`: the complete document text (body, headers, footers, notes and comments, including unsaved changes), the editable targets, available styles and the conversation transcript
- `untrustedData.evidence`: reference excerpts, if any
- `untrustedData.userIntent`: the instruction, at most 24,000 bytes
- `outputSchema`: the JSON schema the answer must match

The serialized envelope may not exceed 64 MiB. A larger request fails with `request_limit` and nothing is sent. Document text is never truncated.

| Action | Output schema |
|:---|:---|
| Edit, formatting | `edit-proposal` |
| Chat, research, scratch test | `answer` |
| Continuation | `completion` |
| Skill draft | `skill-draft` |

### Edit scope and targets

The editor inspects the first 128 body blocks. Only paragraphs, headings and list items inside them can be targets, and **Document (bounded)** means those 128 blocks. A target is read-only when it contains human revisions or comments, mixed run formatting, links, fields, content controls or images. The complete document is still sent as read-only context; `DocumentContext.ts` fails instead of sending a truncated text.

The review inventory is capped at 500 tracked changes and 500 comments.

### Running a provider CLI

Before the first request, **Check connections** runs a probe. It reads the CLI's `--help`, refuses to continue if a required isolation flag is missing and records the executable, version and a fingerprint of the arguments and deny policy. Later requests run only if all three still match.

Each CLI runs with:

- no tools, hooks, plugins, MCP servers, slash commands, web search or session persistence. For example, Claude Code gets `--tools ""` with an empty MCP config, Codex gets `--sandbox read-only` with hooks, plugins and shell tools disabled, Antigravity gets `--mode=plan --sandbox` with a deny-all policy file, and Pi gets `--no-tools --no-extensions --no-skills --no-context-files --no-mcp` plus its own system prompts, which also keep Pi's `SYSTEM.md` and `APPEND_SYSTEM.md` out of the request. The exact arguments are in `Adapter::qualify` in `src-tauri/src/providers/mod.rs`.
- an empty working directory under `jobs/`, deleted afterwards
- a cleared environment with an allow-list: `PATH`, home and app-data variables, temp directories, proxy and certificate settings, Pi's `PI_CODING_AGENT_DIR`, plus `LANG=C.UTF-8` and `NO_COLOR=1`
- its own process group on Unix or Job Object on Windows. On exit or cancellation DocPilot terminates the whole tree, waits 500 ms, then kills it.

| Bound | Value |
|:---|:---|
| stdout | 2 MiB (Pi's copies of the prompt are dropped while reading and don't count) |
| stderr | 8 KiB, never shown to the user |
| One CLI turn | 90 s (continuation 4 s automatic, 15 s manual; probe 20 s) |
| Whole request with a document | 300 s |
| `--version` and auth checks | 5 s |

If the CLI asks for a sign-in, the request stops with `signed_out`. Errors reach the UI as a classification such as `offline`, `quota` or `context_overflow`, never as raw output.

### Output validation

AI output passes several checks before anything is shown:

1. The provider's raw output is decoded. Claude must report a single successful turn with no tool use; Codex output may contain only messages and reasoning; Pi must settle with a final answer that stopped normally and no tool call or tool execution event. Pi exits with 0 even when the model request failed, so DocPilot classifies its final message's error instead.
2. Truncated output (`max_tokens`) is rejected.
3. The answer must be at most 256 KiB and match the JSON schema.
4. The snapshot id must match the request (`stale_snapshot`), every cited source must have been issued by the broker (`citation`) and every operation must target an allowed paragraph, at most once.
5. Unknown paragraph styles are dropped with a warning.
6. The webview validates the proposal again with `validateProposal`, and `EditorCore.apply` checks it a third time.

### Context window and compaction

The context window comes from, in order: what the CLI reported for the last request, the Codex model catalog, a built-in table and the window learned during the probe. For Codex's default model, DocPilot reads `~/.codex/models_cache.json` and picks the visible model with the lowest priority, which is the one Codex itself chooses. The built-in table is a fallback that was last checked on 2026-12-06. An unknown model gets no window, and the footer shows it as unknown. Pi's window stays unknown: the same model ID has different limits behind different Pi providers, and Pi's events don't report one. Pi requests are therefore not compacted ahead of time; a reported overflow still triggers the compaction retry below.

Pi's model choices in Settings come from its agent directory's `settings.json` (`PI_CODING_AGENT_DIR`, otherwise `~/.pi/agent`), read each time the settings open. Every `enabledModels` entry without glob characters is offered as is, minus any `:<thinking>` suffix, because `--model` accepts the same IDs and patterns. Glob entries such as `anthropic/*` cover several models and are skipped. The "Provider default" option names the model Pi starts with: the first `enabledModels` entry when that setting is present, otherwise `defaultProvider`/`defaultModel` (Pi 1.8.0 `findInitialModel`). The connection probe passes no model, so it tests that startup model. Project settings are ignored on purpose: DocPilot runs Pi in an empty job directory, where they never apply. When the file names no models, the built-in suggestions are shown instead.

When the transcript would exceed 95% of the window minus 16,384 reserved tokens, DocPilot summarizes older turns. It cuts only between complete turns, keeps about 20,000 tokens of recent history and sends the older part to the same provider with [Pi's](https://github.com/earendil-works/pi) compaction prompts from `third-party/pi/`. The summary is stored as a checkpoint in the transcript; the raw history stays on disk. Tokens are estimated as UTF-16 length divided by four.

If the CLI still reports a context overflow, DocPilot compacts once more and retries once. Requests that cannot fit fail with `context_limit`.

### Concurrency

A per-document lock runs one AI request per document at a time. A new request cancels an earlier one in the same slot and any running continuation. Results from a cancelled or superseded request are discarded.

## Applying and undoing edits

`EditorCore.apply` turns an accepted proposal into SuperDoc changes:

1. Verify that the session, skill hash and block revision are unchanged, and that each target's neighbours, position and content fingerprint still match.
2. Dry-run every operation. `setList` is the exception because SuperDoc 2.38 cannot dry-run it.
3. Apply all operations in one history group, each with the expected revision.
4. Record before and after snapshots of every changed block in the transcript.

If an operation fails halfway, DocPilot undoes the group and verifies the result. If that fails too, saving is blocked and the user is offered recovery from the last checkpoint.

With **Track AI Changes** on (the default), edits are written as tracked changes.

There are two kinds of undo:

- **Undo DocPilot edit** reverses the last AI turn. It's only offered while the document revision equals the revision right after that edit.
- **Document session** undo reverses one recorded edit. It is refused if the block no longer matches the recorded result, its review state changed, or a comment now anchors to it. That's why an older edit can be undone while later edits elsewhere stay.

Continuations appear as a temporary SuperDoc mutation that cancels itself on any native edit. Only an accepted continuation becomes part of the document and the transcript. After two cold timeouts, automatic continuations switch to manual. The caret context sent is at most 1,500 characters before and 300 after.

## Reference folders

The scan walks the folder through a capability handle and does not follow links:

- It skips hidden files, Office lock files (`~$`), symlinks, junctions, reparse points and anything that isn't a regular file. Each opened file is checked again after opening, in case it was swapped for a link.
- It reads `.docx` (validated with the DOCX validator first), `.md` and `.txt`. `.pdf` is listed but reported as unextractable.
- It stops at 500 files, 5,000 entries, depth 32, 512,000 characters per file or 16 million characters in total, and reports which limit it reached.
- Text is split into 2,000-character excerpts with random ids. Each scan gets a new revision id.

During a request, the AI never sees the folder itself. It gets excerpts from the broker:

- Up to 12,000 excerpt characters per request (120,000 for a skill draft).
- `search` takes a query of 1 to 256 characters and returns at most 6 excerpts, at most 2 per file.
- `read` returns only excerpts already issued in this request and this scan revision.
- At most two follow-up rounds per request.

Consent is stored as `{root, provider}` and is cleared whenever the folder changes. The UI disables every AI action while a folder is selected without consent for the selected provider. The Rust request pipeline checks again: it enables the broker only when the stored consent names the request's provider and the current folder. Without it, the request runs with no excerpts.

## Writing skill

The skill is Markdown with YAML front matter. Front matter must have exactly `name` (`writing-formatting`), `description`, `schema_version` (`1`), `language` and `audience`. The body must have exactly four non-empty sections: `## Voice and terminology`, `## Structure and headings`, `## Formatting, lists and tables` and `## Generalized examples`. An AI-generated draft needs at least 12 numbered examples. The hard limit is 256 KiB.

Warnings don't block approval:

- more than 12 KiB. The full text is still sent.
- something that looks like an email address, an identifier or a name that also appears in the references
- a 12-word passage copied from the references

`save_and_activate_skill` requires explicit approval. Activation writes the current skill to `previous.md` and the new one to `SKILL.md`, both atomically. Rollback activates `previous.md`, which swaps the two. The skill hash is SHA-256 over the text with normalized line endings. Changing it cancels running requests, and a request that started with an older skill fails with `skill_changed`.

## Providers

DocPilot looks for `claude`, `codex`, `agy` and `pi` on `PATH`, in common user install folders and, on Windows, in the WinGet links folder and the registry `PATH`. On Windows, Pi is a Node script: DocPilot runs Pi's managed launcher (`%USERPROFILE%\.pi\agent\bin\pi-launcher.js`) or the npm package entry with `node.exe` from `PATH` or Pi's own Node in `%LOCALAPPDATA%\pi-node`.

| Tool | Sign-in check |
|:---|:---|
| Claude Code | `claude auth status --json` |
| Codex | `codex login status` |
| Antigravity | none; status stays unknown until a probe succeeds |
| Pi | per provider: `pi --offline --no-extensions --list-models` names the providers Pi holds credentials for, then `pi auth check --provider <p> --json` reports each as ready, not ready or invalid (OAuth tokens are refreshed as a real request would). Pi counts as signed in when any login is ready. Both commands run in the isolated request environment, so keys that only exist in the shell environment are not counted, and `--credentials` is never passed. A failed probe of the default model does not mark the whole of Pi signed out |

A connection is `Ready` only after a successful probe. A new executable or version drops the earlier probe result.

The in-app installer in **Settings** works on Windows only. It downloads the vendor's install script without redirects, with a 30 s timeout and a 2 MiB limit, and refuses to run it unless its SHA-256 matches an approved digest.

## Windows installer

The installer is NSIS, built by Tauri with `installMode: currentUser`, so it needs no admin rights. WebView2 is bundled as the offline installer and downgrades are refused.

`src-tauri/windows/installer.nsi` is a copy of Tauri's NSIS template. `npm run check:installer` makes sure its recorded version matches the pinned Tauri CLI. `src-tauri/windows/hooks.nsh` adds the four optional, unticked components. Each runs `dependencies.ps1 -Component <name>` with a 960 s limit:

- **Claude Code:** `winget install --exact --id Anthropic.ClaudeCode --scope user`. If WinGet is missing, the script installs Microsoft App Installer from the `microsoft/winget-cli` release first.
- **Codex, Antigravity and Pi:** the vendor's `install.ps1`, downloaded over HTTPS with a 2 MiB limit. Pi's script installs Node.js only when it can ask in a terminal, so setup stops early with a clear message when no `node.exe` is found.

The scripts run with a process-only execution-policy bypass, so the machine's persistent policy is unchanged. A small C# process runner (`ProcessRunner.cs`) starts them without console windows. Exit codes 0, 1641 and 3010 count as success. Unlike the in-app installer, this path doesn't pin script digests. Microsoft App Installer packages go through Windows package-signature validation.

An installed CLI isn't automatically a working connection. The app still has to probe it.

## Protocol schemas

`protocol/generate-schemas.py` generates the JSON schemas in `protocol/schemas/` and their test fixtures. Rust embeds the same files with `include_str!`. The webview's CSP forbids `eval`, so `protocol/generate-validators.mjs` precompiles them with Ajv into `protocol/src/validators.generated.ts`. Run `npm run protocol:validators` after changing a schema; `--check` fails when the generated file is stale.

| Field | Limit |
|:---|:---|
| Text fields | 4,096 characters, no control characters |
| Operations per proposal | 64 |
| Sources per proposal | 12 |
| Table | 50 rows × 12 columns |
| Continuation | 160 characters |
| Answer | 24,000 characters |
| Skill draft | 65,536 characters |
