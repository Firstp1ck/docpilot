# DocPilot

DocPilot is a desktop Word-document editor for company users. Open a `.docx`, edit it in the app, and ask an AI assistant to improve text or formatting. Every AI request uses your approved writing skill. Proposed edits appear beside the document for you to accept or reject.

Your original file stays untouched. DocPilot keeps a separate working copy, saves checkpoints for recovery, and saves a reviewed copy under a new name. You can edit and save without connecting AI.

**Current status:** development build, verified with synthetic documents on Linux Chromium. No Windows installer or release package is available yet. Windows, native WebView and Microsoft Word qualification must pass before company deployment.

## Windows setup

When a qualified desktop package is available, install the DocPilot application supplied by your IT team. DocPilot embeds its editor; it does not require Word, an Office add-in, a plugin folder or another desktop editor. AI features require one of the supported command-line tools and an account that can use it.

1. Open DocPilot. The first screen is **Create your writing and formatting skill**.
2. Connect Claude Code, OpenAI Codex or Antigravity. Expand **Install or update CLI** to see the exact installation command. Choose the route your IT team approves.
3. Copy the authentication command, or choose **Open Terminal** and sign in there. Return to DocPilot and choose **Test connection**. Installation, sign-in and service readiness have separate status fields.
4. Continue through the writing-skill setup below. To start editing immediately, choose **Open a document without AI**.

| Tool                   | Windows installation route                           | Authentication command |
| ---------------------- | ---------------------------------------------------- | ---------------------- |
| Claude Code (`claude`) | Native `winget` installer, or verified vendor script | `claude auth login`    |
| OpenAI Codex (`codex`) | Verified vendor script; managed Node/npm fallback    | `codex login`          |
| Antigravity (`agy`)    | Verified vendor script                               | `agy`                  |

The native Claude plan is `winget install --exact --id Anthropic.ClaudeCode --source winget`. The Codex npm fallback is `npm install -g @openai/codex`. Script plans use a private staged file and `powershell.exe -NoLogo -NoProfile -File <private-staging>/installer.ps1`; that placeholder is a preview, not a path to paste into a terminal. The app shows the fixed vendor download URL and requires a matching IT-approved SHA-256 digest before executing a script. Obtain that digest from IT. DocPilot never pipes a download into `iex` or changes execution policy.

On a managed computer, use **Copy command** for IT review or ask IT to install the tool. In-app installation is Windows-only. Authentication opens a neutral app-owned directory, not your document or reference folder. If a connection reports **incompatible**, the installed CLI could not meet DocPilot's isolation requirements. Do not disable those restrictions to make the test pass. Real provider versions and accounts still require qualification; the automated tests use deterministic fake CLIs.

## Create and maintain your writing skill

The writing skill is reusable guidance, not a copy of a company document.

1. **Connect AI.** Install, sign in and test your chosen tool. You can also write the skill manually without a connection.
2. **Reference folder.** Optionally select representative `.docx`, `.md` or `.txt` samples. The scan reports indexed paths, extracted chunks, skipped files and truncation. Symlinks, lock files and unsupported files are skipped. PDFs are reported as unextractable in this build. No references, or an empty folder, are valid choices.
3. **Your preferences.** Enter the language, audience, tone and document types. Generate a draft with at least 12 generalized examples, or choose **Write Manually** to start with an editable template.
4. **Review & approve.** Edit the Markdown and check its escaped preview. Remove names, identifiers and copied passages. The 12 KiB meter is a recommendation; an oversized skill is warned about and never silently shortened. You may test the draft on a scratch paragraph before choosing **Approve & Activate Skill**.

The app stores the approved `skills/writing-formatting/SKILL.md` in its private application-data directory, with its SHA-256 hash and previous approved revision. It includes the full approved skill in every writing request: editing, formatting, research, chat and autocomplete. **Settings → Writing skill** lets you change and activate the guidance, roll back to the previous approved version, or regenerate it from references. Human approval is required for activation. Detection of personal data and copied text is heuristic; review the content yourself.

Selected document text, the full writing skill and your instruction are sent through the selected CLI to its AI service. References require explicit consent naming that provider before the app permits reference-enabled requests. Switching providers requires new consent. Reference excerpts are untrusted data. CLIs run in empty app-owned job directories with their tools disabled. They never receive the reference directory as a filesystem grant; the Rust broker issues only bounded read-only search/read excerpts. The selected reference directory survives restart and Settings shows its full path. If the directory is unavailable, choose it again or clear it before using AI. The browser demo retains its synthetic folder choice. Sharing consent is not saved across application restarts or WebView reloads.

## Edit, review and save

- Choose **Open .docx** from the landing card or **File**. One 48 px document bar leaves the remaining window to the editor. **File** also holds saved drafts, draft recovery and **Save working checkpoint**. At smaller widths, checkpoint saving moves into this menu.
- Click ordinary body text or finish a selection to reveal the small **AI** button. It leaves typing focus in the document. Use that button, the bar's **AI** button or `Ctrl+K` in the document body to open inline instructions.
- Choose **Edit** or **Ask**. The default scope is **This paragraph** or **Selected paragraphs (N)**. Partial selections guide an edit of the full affected paragraphs. Choose **Document (bounded)** explicitly for broader work. The disclosure names the scope, destination provider, approved skill and reference-sharing state. `Enter` adds a newline; `Ctrl+Enter` sends.
- **Format headings & lists** limits edits to paragraph styles and lists. **Research with references** returns an answer through the same reference broker as other document actions. Neither shortcut inserts text without review.
- Review **Before** and **Proposed**, styles, lists, tables and **Sources for this proposal**. Navigate with **Previous**, **Next** or **All changes (N)**. Selecting a list row reveals that paragraph. **Accept**, **Reject**, **Accept all (N)** and **Reject all (N)** operate only on DocPilot's proposal. **Track AI Changes** defaults on. Existing human revisions and comments remain protected.
- `Escape` collapses inline AI and returns focus to the document. The bar keeps **Review (N)** until you resolve or replace the preview. Any human content edit clears stale previews, answers and undo eligibility while retaining the instruction. **Undo DocPilot edit** is available only while its recorded revision is current.
- Use the **Suggest continuation** arrow icon beside the text's **AI** button, or `Ctrl+Space` at a body caret. A loading indicator offers **Cancel** while the suggestion is generated. The continuation appears in grey directly in the paragraph and reflows the following text. `Enter` accepts it once; `Escape`, typing or moving the caret dismisses it. Unaccepted grey text is excluded from saves and undo history. AI edit proposals keep their Before/Proposed review cards. Table navigation keeps its native keys. Opening inline AI cancels completion. Repeated slow automatic responses expose **Retry automatic suggestions**.
- **Settings → AI provider → Models & thinking effort** has separate profiles for **AI edits & questions** and **Continuation**, saved independently for each provider. Enter a model name or ID and choose the thinking effort. Blank fields use the provider default; lower effort can help short continuations respond faster. Supported effort levels depend on the selected model and CLI.
- **Settings** opens three tabs in the same window: **AI provider**, **Writing skill** and **Reference sharing**. **Back to document** returns to the same live editor, including unsaved edits, history and scroll. The default provider survives restart. Model dropdowns offer provider-specific suggestions, a provider default and custom model IDs for AI edits and continuation. Reference-sharing consent is never inferred from that preference and must be approved again after reload.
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

On FirstpickEOS, prefix all npm, Cargo and Playwright commands with `t3-build`, including installation and the development server. Keep that host launcher out of project scripts. Run only one heavy Rust invocation at a time, with at most four Cargo workers. Both browser suites build the Rust `docx-validate` oracle before running their downloaded DOCX checks.

For native development without a global CLI installation, install a Tauri v2 CLI in an approved external toolchain location and invoke its `dev` command from `apps/desktop/src-tauri/` while the Vite server runs. The root package currently pins only the frontend API package, not a Tauri CLI. A production frontend build alone does not create a desktop executable or an installer.

The browser suites start their own server on port 1421, leaving the development server on port 1420 available. Evidence is written under the system temporary directory, in `docpilot-e2e/` for full-app tests and `docpilot-superdoc-qual/` for editor qualification. On FirstpickEOS, `t3-build` places these under `/mnt/SSD_NVME_4TB/Development/Build/tmp/`. Both suites use one Chromium worker and no retries. Full-app tests assert zero console/page errors and inspect downloaded DOCX bytes with the native validator and an independent Python ZIP/XML oracle. Native backend tests separately exercise skill activation/rollback across restart, hash injection across Claude/Codex/agy fake adapters, A+B reference research excluding C, symlink/escape and broker-scope rejection, cancellation, recovery and publication collisions.

## Dependencies and licensing

The embedded engine is pinned to `superdoc@2.38.0` and `@superdoc/react@2.33.0`. SuperDoc is dual-licensed under AGPL-3.0 or a commercial license. Company distribution, hosted use and modification need a licensing decision before release. Consult the installed package's `LICENSE` and `NOTICE` and the vendor's commercial terms; this repository does not grant a commercial SuperDoc license. Preserve upstream dependency notices when packaging the app. React is MIT-licensed; Tauri is MIT/Apache-2.0 licensed. This repository has not yet declared a separate top-level DocPilot distribution license.

The pinned engine brings `pdfjs-dist@5.7.284` with the high-severity advisory **GHSA-hq66-cqwq-w95j** reported during dependency installation. DocPilot's native opening path is DOCX-only and PDF reference extraction is unavailable, but the dependency remains in the upstream bundle. Review or resolve the advisory before distribution. No unqualified engine upgrade or forced dependency override has been applied. Vite also reports the expected large engine bundle warning.

## Release qualification

Linux verification covers the TypeScript bridge and UI, native backend tests and strict Clippy, full-app browser workflows at 1440×900 and 1024×768, and real SuperDoc round-trips on the synthetic corpus. The corpus includes duplicates, numbering, merged tables, headers/footers, human revisions/comments and corrupt/encrypted rejection cases. This does not establish fidelity on a company's real documents.

Before a Windows release, complete and record each of these gates:

- [ ] Build and package on supported Windows 10/11 versions; test WebView2, application-data permissions, CSP, native open/save dialogs and paths containing spaces or non-ASCII characters.
- [ ] Qualify the native, verified-script and managed-Node install routes with IT-approved script digests, cancellation, policy denial and neutral-directory authentication.
- [ ] Qualify actual supported Claude, Codex and Antigravity versions: required restriction flags, no tools/hooks/plugins/MCP access, independent auth/health errors, Unicode wire formats, timeouts and Windows Job Object process-tree cleanup.
- [ ] Exercise no-replace publication, collisions, interruption at every publication stage, checkpoint recovery, external file changes and blocked-publication recovery on Windows filesystems.
- [ ] Open original and exported copies in Microsoft Word. Compare layout, styles, numbering, tables/merges, headers/footers, sections, fields, images, human revisions and comments, including tracked AI edits. Check final unsaved keystrokes and unchanged source hashes independently.
- [ ] Repeat with a representative, approved company corpus, large accumulated documents and the supported hardware limits. Record unsupported structures rather than weakening validation.
- [ ] Verify keyboard navigation, screen-reader feedback, IME input, zoom and the supported screen sizes in the native Windows app.
- [ ] Resolve the SuperDoc commercial/AGPL distribution decision, dependency advisory, product license and packaging notices before distribution.

No Windows installer execution, native WebView GUI launch, real CLI inference, Microsoft Word comparison or real-company corpus qualification has been performed in this Linux workstream.
