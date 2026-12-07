# Development

This page is for people who build, test or package DocPilot. The [README](README.md) covers using the app, and [TECHNICAL.md](TECHNICAL.md) explains how it works inside.

## Contents

- [Requirements](#requirements)
- [Run the browser demo](#run-the-browser-demo)
- [Checks and tests](#checks-and-tests)
- [Performance](#performance)
- [Native development](#native-development)
- [Build the Windows installer](#build-the-windows-installer)
- [Installer tests](#installer-tests)
- [README screenshots](#readme-screenshots)
- [App icon](#app-icon)
- [Dependency notes](#dependency-notes)
- [Release qualification](#release-qualification)

## Requirements

- Node `26.13.1` and npm `12.2.3` (pinned).
- A Rust toolchain compatible with the committed `Cargo.lock`.
- For native Linux builds: Tauri v2's Linux dependencies, including WebKitGTK 4.1, GTK 3, OpenSSL and a C compiler.
- For the browser test suites: headless `/usr/bin/chromium` and Python 3. The suites never open a foreground window and never run real provider inference.

## Run the browser demo

```bash
npm ci
npm run dev:editor
```

Open the local URL that Vite prints. Outside Tauri the app labels itself as a **browser demo**. It uses synthetic reference files, simulated provider responses and a synthetic DOCX in the real SuperDoc editor.

Demo state lives in the browser's local storage. Clear that site's storage to reset first-run setup. Saving a reviewed copy downloads a file and simulates destination collisions. The demo does not exercise native file pickers, native filesystem security, installation, authentication, process isolation or crash-safe publication.

The diagnostic editor harness at `/?mode=qualification` only exists in browser development (`npm run dev:editor`) or in browser builds that opt in with `VITE_ENABLE_QUALIFICATION=1`. Tauri and ordinary production builds disable it. The default `/` route renders the full app.

## Checks and tests

```bash
npm run test:protocol  # JSON schemas and proposal validation
npm run test:oracle    # independent Python OOXML oracle counterexamples
npm run test:setup     # bridge/skill tests plus native fake-CLI, reference and recovery tests
npm run build:desktop  # production frontend bundle
npm run check          # typecheck, protocol, setup, build, Cargo tests, strict Clippy
npm run test:editor    # real-editor DOCX qualification and independent OOXML checks
npm run test:e2e       # full app workflows, responsive checks and screenshots
```

Both browser suites build the Rust `docx-validate` oracle before they check downloaded DOCX files.

The browser suites start their own server on port 1421, so the development server on port 1420 stays available. Evidence goes to the system temporary directory: `docpilot-e2e/` for full-app tests and `docpilot-superdoc-qual/` for editor qualification. Both suites use one Chromium worker and no retries.

Full-app tests stub the SDK telemetry endpoint, so an external telemetry timeout cannot fail a local UI check. They assert zero console and page errors, and inspect downloaded DOCX bytes with the native validator and an independent Python ZIP/XML oracle.

Native backend tests separately cover:

- skill activation and rollback across restart
- hash injection across the Claude, Codex, Antigravity and Pi fake adapters
- reference research that includes folders A and B but excludes C
- symlink, path escape and broker-scope rejection
- cancellation, recovery and publication collisions

## Performance

Reproducible headless benchmarks measure cold start, document load, selection-to-cite, long saved chat resume (36 turns with rich Markdown tables, lists and code blocks on a synthetic 110-page DOCX), and local AI request preparation in both the browser production bundle and the Rust backend:

```bash
# 1. Build the production frontend bundle and run the headless Chromium benchmark
npm run build:desktop
PERF_LABEL=current PERF_SAMPLES=5 npx playwright test --config tests/perf/perf.config.ts

# 2. Generate the synthetic 110-page DOCX (also created automatically by the browser bench)
#    and run the release-mode Rust backend benchmark
python3 tests/perf/generate_large_docx.py "${TMPDIR:-/tmp}/docpilot-perf/large-100p.docx" 110
cargo run --manifest-path apps/desktop/src-tauri/Cargo.toml --release --example perf_bench
```

Set `PERF_OUT_DIR` to point the browser benchmark at an alternate production `dist/` directory for before/after comparisons, and `PERF_TMP_DIR` to override the scratch directory (defaults to `${TMPDIR}/docpilot-perf`).

### Measured bottlenecks and changes

- **Cold start and bundle splitting:** `EditorWorkspace` previously imported `superdoc`, `superdoc/style.css`, `Markdown`, and `protocol` validators statically, and `App` eagerly imported and mounted `SkillWizard` and every settings panel. Moving `superdoc` and its CSS behind `loadSuperDocModule()`, lazy-loading settings/history/setup views and protocol validators, and adding a 400 ms idle grace period to `scheduleSuperDocWarmup()` cut initial landing JS from 2,249 KB to 483 KB (~4.7×) and CSS from 232 KB to 84 KB (~2.8×), reducing cold landing time from ~111 ms to ~64 ms without regressing total cold-start-to-loaded-document time.
- **Chat resume and long-thread responsiveness:** Memoizing `AnswerTurnCard`, `Citations`, `UserBubble`, `AnswerMeta`, `Markdown` (with an LRU render cache, plain-text fast path, and conditional `remark-gfm`), pre-sizing the docked bubble width before mount, switching `scrollToLatest` to `useLayoutEffect`, and hydrating older turns progressively behind the newest visible tail reduced 36-turn warm resume (~142 ms → ~71 ms), cold resume (~233 ms → ~154 ms), and typing latency with 36 turns open (~153 ms → ~23 ms).
- **Selection-to-cite:** Prefetching `documentQuoteContext` as soon as a valid editor selection settles, stabilizing `DocumentSelectionCite` listeners across citation edits, replacing CSS `.matches()` calls in `readAssistantText` with tag-set lookups, and deferring `DocumentSessionFooter`'s background full-document projection until post-open idle cut cite-click-to-preview median from ~68 ms to ~39 ms and eliminated the ~520 ms p90 first-interaction stall.
- **Local AI request preparation:** Caching snapshots and coverage by document revision in `EditorCore`, parallelizing block/style/node reads and `DocumentContext` projections (with in-flight coalescing), running snapshot and document context capture concurrently, caching compiled `jsonschema` validators with `OnceLock` in Rust (`prompt.rs`), and using zero-allocation byte/UTF-16 counters in `prompt.rs` and `agent_session.rs` cut local frontend pre-CLI prep on a 110-page document from ~474 ms cold / ~25 ms warm to ~21 ms cold / ~1 ms warm, and Rust output schema validation from ~0.12 ms to ~0.008 ms.

### Remaining limits

- **Cold document load floor (~1.1–1.6 s):** `@superdoc/docx-engine` ships as a 19.1 MB chunk containing the proprietary engine and embedded fonts. Because DocPilot uses the engine strictly unmodified through SuperDoc, cold fetch/parse/compile on first open in a fresh process remains the dominant cost; warm reopens take ~93 ms (small) and ~429 ms (110-page).
- **Transcript persistence floor (~10 ms):** `Transcript::save` calls `fsync` inside `atomic_write` for crash safety; that durability guarantee is intentionally preserved.
- **Native WebKitGTK / WebView2 gap:** The browser benchmark measures production builds in headless Chromium via the browser demo bridge, not a live Tauri WebKitGTK or Windows WebView2 window.

## Native development

Run the pinned Tauri CLI with `npx tauri dev` from `apps/desktop/` while the Vite server runs. A production frontend build alone does not create a desktop executable or an installer.

## Build the Windows installer

On **x64 Windows**, install the pinned Node and npm versions, a compatible Rust MSVC toolchain, Visual Studio C++ Build Tools and the Windows SDK. These are only needed on the build machine. From the repository root:

```powershell
npm ci
npm run check:installer
npm run build:windows
```

The pinned Tauri CLI builds the frontend and native executable, then bundles NSIS. The installer is written to `apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. The build downloads WebView2's offline installer.

The NSIS template comes from `TEMPLATE-TauriDjangoReactTailwind`, matches Tauri CLI 2.12.4 and keeps its in-place upgrade default. Its Django backend hooks are unused. When you update the Tauri CLI, refresh the upstream template and reapply the marked DocPilot changes.

### Silent install

`/S` installs only the required app and runtime components. Add `/CODEX`, `/CLAUDE`, `/ANTIGRAVITY` or `/INSTALLPI` to request optional tools. Pi's switch is not `/PI` because NSIS option matching would also read it as `/P` (passive mode):

```powershell
DocPilot_0.1.1_x64-setup.exe /S /CODEX /CLAUDE
```

A failed requested component returns a nonzero exit code without prompting. DocPilot can stay installed after an optional component fails. Running setup again verifies the installed tools before it retries the missing ones.

[TECHNICAL.md](TECHNICAL.md#windows-installer) explains how setup installs the optional tools.

## Installer tests

The installer helper tests use the shipped PowerShell and C# process runner.

- **Windows:** `powershell -NoProfile -ExecutionPolicy Bypass -File tests/installer/dependencies.Tests.ps1 -Scratch <disposable-directory>`
- **Linux:** PowerShell 7 runs the portable tests. AppX registration, Windows Job Object cleanup, hidden consoles and the native installer screens still need Windows qualification.

`NSIS_BIN=<makensis> npm run test:installer-template -- <disposable-directory>` compiles the real template with inert fixture payloads and pinned upstream support files. It downloads those support files and needs NSIS installed. Set `NSISDIR` for a portable NSIS. The generated fixture is not a DocPilot installer, so don't distribute it.

`NSIS_BIN=<makensis> npm run test:installer-results -- <disposable-directory>` runs the real required-runtime result gate against success, numeric failure, launch error and timeout. It runs on Windows, or on Linux under Wine with a disposable prefix and a headless display.

## README screenshots

```bash
npm run screenshots
```

This starts the browser demo on port 1421 and writes `images/<Name>_v<version>.png`, taking the version from `package.json`. The spec replaces the demo's built-in sample with [`tests/screenshots/organize-the-information.docx`](tests/screenshots/organize-the-information.docx) and swaps the simulated AI answers for realistic ones. No provider is called. Delete the previous version's images after you update the README links.

The sample document is the "Organize the information" page from the [digital.gov Plain Language Guide Series](https://digital.gov/guides/plain-language/principles/organize), published by the U.S. General Services Administration. U.S. federal government works are in the public domain. [`tests/screenshots/build_document.py`](tests/screenshots/build_document.py) rebuilds the file and needs `python-docx`.

## App icon

The icon is drawn in two SVGs under `apps/desktop/src-tauri/icons/`. `icon.svg` is the full design. `icon-small.svg` drops the text lines and enlarges the sparkle for 16 to 32 px, where the detail would blur. After editing either one, run:

```bash
scripts/icons.sh
```

It needs `rsvg-convert` (librsvg) and ImageMagick 7. It rebuilds `icon.ico` (16 to 256 px), the PNG sizes Tauri bundles, the browser favicon in `apps/desktop/public/` and the README logo. The in-app brand mark (`IconDocBrand` in `apps/desktop/src/components/icons.tsx`) repeats `icon-small.svg` inline, so update it as well.

## Dependency notes

The editor is pinned to `superdoc@2.38.0` and `@superdoc/react@2.33.0`. See [License](README.md#license) in the README for how the proprietary `@superdoc/docx-engine` dependency is covered.

The pinned engine brings `pdfjs-dist@5.7.284`, which has the high-severity advisory **GHSA-hq66-cqwq-w95j**. DocPilot only opens DOCX files and has no PDF reference extraction, but the dependency stays in the upstream bundle. Review or resolve the advisory before a stable release. No unqualified engine upgrade or forced dependency override has been applied. Vite also warns about the large engine bundle; that warning is expected.

## Release qualification

Linux verification covers the TypeScript bridge and UI, native backend tests and strict Clippy, full-app browser workflows at 1440×900 and 1024×768, and real SuperDoc round-trips on the synthetic corpus. The corpus includes duplicates, numbering, merged tables, headers and footers, human revisions and comments, and corrupt or encrypted files that must be rejected. This does not prove fidelity on a company's real documents.

Before a stable Windows release, complete and record each gate:

- [ ] Build and package on supported Windows 10/11 x64 versions. Test WebView2, application-data permissions, CSP, native open/save dialogs and paths with spaces or non-ASCII characters.
- [ ] Qualify NSIS fresh install, upgrade and uninstall, missing WebView2 and WinGet, each optional CLI, background progress with no consoles, retry/skip/abort, silent exit codes, policy denial and neutral-directory authentication.
- [ ] Qualify the supported Claude, Codex, Antigravity and Pi versions: required restriction flags, no tool, hook, plugin or MCP access, separate auth and health errors, Unicode wire formats, timeouts and Windows Job Object process-tree cleanup.
- [ ] Exercise no-replace publication, collisions, interruption at every publication stage, checkpoint recovery, external file changes and blocked-publication recovery on Windows filesystems.
- [ ] Open original and exported copies in Microsoft Word. Compare layout, styles, numbering, tables and merges, headers and footers, sections, fields, images, human revisions and comments, including tracked AI edits. Check final unsaved keystrokes and unchanged source hashes independently.
- [ ] Repeat with a representative, approved company corpus, large accumulated documents and the supported hardware limits. Record unsupported structures instead of weakening validation.
- [ ] Verify keyboard navigation, screen-reader feedback, IME input, zoom and the supported screen sizes in the native Windows app.
- [ ] Resolve the dependency advisory and check the packaging notices before a stable release.

So far, no Windows installer execution, real CLI inference, Microsoft Word comparison or company-corpus qualification has been recorded.
