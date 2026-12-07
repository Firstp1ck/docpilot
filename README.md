# DocPilot

DocPilot is a desktop Word-document editor for company users. Open a `.docx`, edit it in the app, and ask an AI assistant to improve text or formatting. Every AI request uses your approved writing skill. Proposed edits appear beside the document for you to accept or reject.

Your original file stays untouched. DocPilot keeps a separate working copy, saves checkpoints for recovery, and saves a reviewed copy under a new name. You can edit and save without connecting AI.

**Current status:** development build, verified with synthetic documents on Linux Chromium. NSIS installer source is available; no qualified Windows release package is available yet. Windows, native WebView and Microsoft Word qualification must pass before company deployment.

## Windows setup

Run the DocPilot NSIS setup executable. It installs DocPilot for the current user, checks WebView2 and installs the bundled runtime if missing. The embedded editor needs no Word, Office add-in, Python, Node.js or npm on the user's computer.

The **Choose components** page offers **Codex CLI**, **Claude Code** and **Antigravity CLI** as optional, initially unchecked selections. Choose any tools you want to connect. Setup checks existing installations, installs missing selections without terminal windows, shows progress and output in its details view, and verifies each executable afterward. Claude Code uses WinGet; setup installs Microsoft's App Installer and its dependencies if WinGet is missing. Codex and Antigravity use their vendors' standalone Windows installers. Optional downloads require internet access; the core app and bundled WebView2 can be installed offline.

A required runtime failure stops setup. For an optional tool failure, **Retry** tries again, **Ignore** skips that tool, and **Abort** stops setup. Skipped tools are reported before setup closes. Run setup again to add them later. Existing CLIs and shared runtimes remain installed when you uninstall DocPilot; application data is preserved by default. Managed Windows policies can prevent dependency installation; setup reports the failure rather than silently marking the component installed.

After setup, open DocPilot, sign in to your selected providers from **AI provider** settings and choose **Test connection**. Authentication remains a separate user action and may open the provider's sign-in terminal or browser. The installer never starts authentication. To use DocPilot without AI, choose **Open a document without AI**.

| Optional tool | Installation source | Authentication command |
| --- | --- | --- |
| Claude Code (`claude`) | WinGet package `Anthropic.ClaudeCode` | `claude auth login` |
| OpenAI Codex (`codex`) | `https://chatgpt.com/codex/install.ps1` | `codex login` |
| Antigravity (`agy`) | `https://antigravity.google/cli/install.ps1` | `agy` |

Setup stages vendor scripts locally and runs them with a process-only execution-policy bypass. It does not change the machine's persistent execution policy or ask users to supply hashes. Microsoft App Installer packages are registered through Windows package-signature validation. Provider compatibility and isolation requirements are still checked by the app; an installed CLI is not automatically a qualified connection.

### Build the Windows installer

On **x64 Windows**, install the project's pinned Node/npm versions, a compatible Rust MSVC toolchain, Visual Studio C++ Build Tools and the Windows SDK. These are build-machine tools. From the repository root:

```powershell
npm ci
npm run check:installer
npm run build:windows
```

The pinned Tauri CLI builds the frontend and native executable and bundles NSIS. The installer is written under `apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. The build downloads WebView2's offline installer. The NSIS template comes from `TEMPLATE-TauriDjangoReactTailwind`, matches Tauri CLI 2.12.4, and retains its in-place upgrade default. Its Django backend hooks are not used. Refresh the upstream template and reapply the marked DocPilot changes whenever updating the CLI.

For unattended deployment, `/S` installs only the required app/runtime components. Add `/CODEX`, `/CLAUDE` or `/ANTIGRAVITY` to request optional tools, for example `DocPilot_0.1.0_x64-setup.exe /S /CODEX /CLAUDE`. Requested component failures return a nonzero exit code without prompting. A failed optional component can leave DocPilot installed; rerunning setup verifies installed tools before retrying missing ones.

Installer helper tests use the shipped PowerShell and C# process runner. On Windows, run `powershell -NoProfile -ExecutionPolicy Bypass -File tests/installer/dependencies.Tests.ps1 -Scratch <disposable-directory>`. On Linux, PowerShell 7 can run the portable tests; AppX registration, Windows Job Object cleanup, absence of visible consoles and native installer screens require Windows qualification. `NSIS_BIN=<makensis> npm run test:installer-template -- <disposable-directory>` compiles the actual template with inert fixture payloads and pinned upstream support files; it downloads those support files and requires NSIS to be installed. Set `NSISDIR` if using a portable NSIS installation. The generated fixture is not a DocPilot installer and must not be distributed. `NSIS_BIN=<makensis> npm run test:installer-results -- <disposable-directory>` executes the real required-runtime result gate against success, numeric failure, launch error and timeout. It runs on Windows, or under Wine with a disposable prefix and headless display on Linux.

## Create and maintain your writing skill

The writing skill is reusable guidance, not a copy of a company document.

1. **Connect AI.** Install, sign in and test your chosen tool. You can also write the skill manually without a connection.
2. **Reference folder.** Optionally select representative `.docx`, `.md` or `.txt` samples. The scan reports indexed paths, extracted chunks, skipped files and truncation. Symlinks, lock files and unsupported files are skipped. PDFs are reported as unextractable in this build. No references, or an empty folder, are valid choices.
3. **Your preferences.** Enter the language, audience, tone and document types. Generate a draft with at least 12 generalized examples, or choose **Write Manually** to start with an editable template.
4. **Review & approve.** Edit the Markdown and check its escaped preview. Remove names, identifiers and copied passages. The 12 KiB meter is a recommendation; an oversized skill is warned about and never silently shortened. You may test the draft on a scratch paragraph before choosing **Approve & Activate Skill**.

The app stores the approved `skills/writing-formatting/SKILL.md` in its private application-data directory, with its SHA-256 hash and previous approved revision. It includes the full approved skill in every writing request: editing, formatting, research, chat and autocomplete. **Settings → Writing skill** lets you change and activate the guidance, roll back to the previous approved version, or regenerate it from references. Human approval is required for activation. Detection of personal data and copied text is heuristic; review the content yourself.

Every document AI request sends the complete current document text, its conversation history, your writing skill and your instruction through the selected CLI to its AI service. This includes unsaved changes, tables, headers, footers, notes and comments, for both edits and continuations. The AI receives a text representation of the document; it does not analyze image pixels. The selected scope controls which paragraphs an edit can change. The footer shows estimated context use and the selected model’s context limit. It marks compaction while older conversation turns are summarized using Pi’s compaction prompts and policy. The current document stays complete; raw history and summary checkpoints remain saved locally. Requests that still cannot fit fail clearly. A 64 MiB transport safety limit also applies.

References require explicit consent naming that provider before the app permits reference-enabled requests. Switching providers requires new consent. Reference excerpts are untrusted data. CLIs run in empty app-owned job directories with their tools disabled. They never receive the reference directory as a filesystem grant; the Rust broker issues only bounded read-only search/read excerpts. The selected reference directory and its provider-specific sharing consent survive restart (`reference-root.json` and `reference-consent.json`), and Settings shows the full path. Changing or clearing the directory, or finding it unavailable on restart, clears consent until re-approved. The browser demo retains its synthetic folder choice and consent.

Each unchanged source document resumes the same working copy and agent conversation when reopened. Prompts, responses, proposals and accepted, rejected or undone edits survive application restarts and provider changes. The current document takes precedence over historical proposals. Provider metadata supplies context limits where available; known explicit models have documented fallbacks. For Codex's provider default, the app selects the highest-priority visible model from its local catalog and requests that model's maximum context window, matching the footer's limit. Without usable catalog metadata, the CLI chooses its default. An unknown default or custom limit is shown as unknown, and an explicit context-overflow response triggers one compaction and retry. Earlier stateless requests cannot be recovered. Summaries can lose detail, so keep critical writing rules in the document or approved skill.

## Edit, review and save

- Choose **Open .docx** from the landing card or **File**. A 48 px document bar and compact session footer leave the rest of the window to the editor. **File** also holds saved drafts, draft recovery and **Save working checkpoint**. At smaller widths, checkpoint saving moves into this menu.
- Click **Document session** in the footer to open a narrow list of applied AI changes. Select an edit to open its details in a bubble anchored to the right, or below the list on smaller screens. Before/after bands highlight additions in green and removals in red. Each edit shows its model and thinking setting, and the detail bubble includes a locate icon to jump to the paragraph in the document plus an undo icon to reverse that edit. Older entries show when inference settings were not recorded. You can undo an older independent edit while keeping later edits elsewhere. If its content or review annotations have changed, undo is disabled with an explanation. Only confirmed document changes appear; explanations, unapplied proposals and older records without edit data are excluded. Accepted AI changes and AI undos automatically save a working checkpoint by default; use the **Auto-save** switch in the header to turn automatic checkpoints off. When closing with unsaved changes, DocPilot prompts to save or discard and reverts unsaved edits and session history if discarded. Undo data stays local and is excluded from AI prompts.
- Click ordinary body text or finish a selection to reveal the small **AI** button. It leaves typing focus in the document. Use that button, the bar's **AI** button or `Ctrl+K` in the document body to open inline instructions.
- Choose **Edit** or **Ask**. The default action scope is **This paragraph** or **Selected paragraphs (N)**. Partial selections guide an edit of the full affected paragraphs. Choose **Document (bounded)** explicitly for broader edits within the first 128 document blocks. The complete document text remains available as read-only context in every scope, including text beyond those 128 blocks. The disclosure names the scope, destination provider, approved skill and reference-sharing state. `Enter` adds a newline; `Ctrl+Enter` sends.
- Use the **Templates** dropdown beside **Instruction** to insert reusable prompts directly into the input field, including the built-in **Format headings & lists** template (which limits edits to paragraph styles and lists). Manage custom templates under **Settings → Templates**. **Ask** uses consented references automatically through the same reference broker as other document actions. Neither action inserts text without review.
- Review **Before** and **Proposed**, styles, lists, tables and **Sources for this proposal**. Navigate with **Previous**, **Next** or **All changes (N)**. Selecting a list row reveals that paragraph. **Accept**, **Reject**, **Accept all (N)** and **Reject all (N)** operate only on DocPilot's proposal. **Track AI Changes** defaults on. Existing human revisions and comments remain protected.
- `Escape` collapses inline AI and returns focus to the document. The bar keeps **Review (N)** until you resolve or replace the preview. Any human content edit clears stale previews, answers and undo eligibility while retaining the instruction. **Undo DocPilot edit** is available only while its recorded revision is current.
- Use the **Suggest continuation** arrow icon beside the text's **AI** button, or `Ctrl+Space` at a body caret. A loading indicator offers **Cancel** while the suggestion is generated. The continuation appears in grey directly in the paragraph and reflows the following text. `Enter` accepts it once; `Escape`, typing or moving the caret dismisses it. Unaccepted grey text is excluded from saves and undo history. AI edit proposals keep their Before/Proposed review cards. Table navigation keeps its native keys. Opening inline AI cancels completion. Repeated slow automatic responses expose **Retry automatic suggestions**.
- **Settings → AI provider → Models & thinking effort** has separate profiles for **AI edits & questions** and **Continuation**, saved independently for each provider. Enter a model name or ID and choose the thinking effort. Blank fields keep the provider’s default model; lower effort can help short continuations respond faster. Supported effort levels depend on the selected model and CLI.
- **Settings** opens four tabs in the same window: **AI provider**, **Writing skill**, **Reference sharing**, and **Templates**. **Back to document** returns to the same live editor, including unsaved edits, history and scroll. The default provider, custom prompt templates, and folder-scoped reference-sharing consent survive restart. Model dropdowns offer provider-specific suggestions, a provider default and custom model IDs for AI edits and continuation. Switching providers still requires fresh consent for the newly selected provider.
- **Save checkpoint** stores validated bytes for recovery. **Save Reviewed Copy** asks for a new `.docx` filename and includes the last live keystroke. Saving a reviewed copy leaves **Changes since checkpoint** visible until a checkpoint is saved. Pending AI proposals are excluded from both outputs.

If a destination already exists, choose **Save Reviewed Copy** again and provide another name. DocPilot never overwrites it. A failed save leaves your edits open. A partially applied AI edit that cannot be safely restored blocks saving and offers recovery from the last verified checkpoint. On restart, **Saved drafts** offers **Resume Draft** for verified checkpoints. **Draft recovery** shows drafts that need attention; a damaged working copy directs you to **Open .docx** to reopen the untouched original. Edits after the most recent successful checkpoint are not recoverable from that checkpoint.

The supported DOCX profile is conservative. Macros, encrypted or signed files, corrupt packages and unsupported package changes are rejected. The validator checks original review content, headers/footers, used numbering, sections and opaque package parts. This is not a claim of general compatibility with every Word document or full ECMA-376 XSD validation.

## Linux development and tests

Use the pinned Node `26.13.1`, npm `12.2.3` and a Rust toolchain compatible with the committed Cargo lockfile. Native development needs Tauri v2's Linux dependencies, including WebKitGTK 4.1, GTK 3, OpenSSL and a C compiler. The browser suites use headless `/usr/bin/chromium` and Python 3. They never open a foreground window or run real provider inference.

```bash
npm ci
npm run dev:editor
```

Open the local development URL shown by Vite. Outside Tauri, the app clearly identifies itself as a **browser demo**: synthetic reference files, simulated provider responses and an actual synthetic DOCX in the real SuperDoc editor. Demo state lives in browser local storage. Clear that site's storage to reset first-run setup. Demo publication downloads a file and simulates destination collisions. It does not exercise native pickers, native filesystem security, installation, authentication, process isolation or crash-safe disk publication. The Tauri window always uses the typed native IPC adapter; no URL or demo setting selects an alternative adapter there.

The diagnostic editor harness at `/?mode=qualification` is available only in browser development (`npm run dev:editor`) or browser builds explicitly opted in with `VITE_ENABLE_QUALIFICATION=1`. It is disabled in Tauri and ordinary production builds. The default `/` route renders the full app.

```bash
npm run test:protocol  # JSON schemas and proposal validation
npm run test:oracle    # independent Python OOXML oracle counterexamples
npm run test:setup     # bridge/skill tests plus native fake-CLI, reference and recovery tests
npm run build:desktop  # production frontend bundle
npm run check         # typecheck, protocol, setup, build, Cargo tests, strict Clippy
npm run test:editor   # real-editor DOCX qualification and independent OOXML checks
npm run test:e2e      # full app workflows, responsive checks and screenshots
```

Both browser suites build the Rust `docx-validate` oracle before running their downloaded DOCX checks.

For native development, run the pinned local Tauri CLI with `npx tauri dev` from `apps/desktop/` while the Vite server runs. A production frontend build alone does not create a desktop executable or an installer; use `npm run build:windows` on x64 Windows for NSIS packaging.

The browser suites start their own server on port 1421, leaving the development server on port 1420 available. Evidence is written under the system temporary directory, in `docpilot-e2e/` for full-app tests and `docpilot-superdoc-qual/` for editor qualification. Both suites use one Chromium worker and no retries. Full-app tests stub the SDK telemetry endpoint so an external telemetry timeout cannot fail a local UI check. They assert zero console/page errors and inspect downloaded DOCX bytes with the native validator and an independent Python ZIP/XML oracle. Native backend tests separately exercise skill activation/rollback across restart, hash injection across Claude/Codex/agy fake adapters, A+B reference research excluding C, symlink/escape and broker-scope rejection, cancellation, recovery and publication collisions.

## Dependencies and licensing

DocPilot is licensed under the GNU Affero General Public License v3.0 only; see [LICENSE](LICENSE).

The editor is pinned to `superdoc@2.38.0` and `@superdoc/react@2.33.0`, which are dual-licensed under AGPL-3.0 or a commercial license. SuperDoc depends on `@superdoc/docx-engine`, a proprietary component with its own license (`node_modules/@superdoc/docx-engine/DOCX-ENGINE-LICENSE.md`). That license allows development and evaluation, but it forbids making the engine available to third parties without a written agreement with SuperDoc. The packaged installers contain the engine, so publishing or handing them out requires a commercial SuperDoc agreement that covers it. This repository grants no rights to the engine.

The Windows installer script is adapted from the Tauri NSIS template (MIT or Apache-2.0; see [third-party/tauri](third-party/tauri/)). The Pi prompt texts in [third-party/pi](third-party/pi/) are MIT-licensed. React is MIT-licensed; Tauri is MIT/Apache-2.0 licensed. Preserve upstream dependency notices when packaging the app.

The pinned engine brings `pdfjs-dist@5.7.284` with the high-severity advisory **GHSA-hq66-cqwq-w95j** reported during dependency installation. DocPilot's native opening path is DOCX-only and PDF reference extraction is unavailable, but the dependency remains in the upstream bundle. Review or resolve the advisory before distribution. No unqualified engine upgrade or forced dependency override has been applied. Vite also reports the expected large engine bundle warning.

## Release qualification

Linux verification covers the TypeScript bridge and UI, native backend tests and strict Clippy, full-app browser workflows at 1440×900 and 1024×768, and real SuperDoc round-trips on the synthetic corpus. The corpus includes duplicates, numbering, merged tables, headers/footers, human revisions/comments and corrupt/encrypted rejection cases. This does not establish fidelity on a company's real documents.

Before a Windows release, complete and record each of these gates:

- [ ] Build and package on supported Windows 10/11 x64 versions; test WebView2, application-data permissions, CSP, native open/save dialogs and paths containing spaces or non-ASCII characters.
- [ ] Qualify NSIS fresh install/upgrade/uninstall, missing WebView2 and WinGet, each optional CLI, background progress with no consoles, retry/skip/abort, silent exit codes, policy denial, and neutral-directory authentication.
- [ ] Qualify actual supported Claude, Codex and Antigravity versions: required restriction flags, no tools/hooks/plugins/MCP access, independent auth/health errors, Unicode wire formats, timeouts and Windows Job Object process-tree cleanup.
- [ ] Exercise no-replace publication, collisions, interruption at every publication stage, checkpoint recovery, external file changes and blocked-publication recovery on Windows filesystems.
- [ ] Open original and exported copies in Microsoft Word. Compare layout, styles, numbering, tables/merges, headers/footers, sections, fields, images, human revisions and comments, including tracked AI edits. Check final unsaved keystrokes and unchanged source hashes independently.
- [ ] Repeat with a representative, approved company corpus, large accumulated documents and the supported hardware limits. Record unsupported structures rather than weakening validation.
- [ ] Verify keyboard navigation, screen-reader feedback, IME input, zoom and the supported screen sizes in the native Windows app.
- [ ] Sign a commercial SuperDoc agreement that covers distributing the DOCX engine in the installers, and resolve the dependency advisory and packaging notices before distribution.

No Windows installer execution, native WebView GUI launch, real CLI inference, Microsoft Word comparison or real-company corpus qualification has been performed in this Linux workstream.
