# Development

Current prerelease: **v0.1.2**. See the [release notes](dev/RELEASES/RELEASE_v0.1.2.md).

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
- For the browser test suites: Python 3 and Chromium at `/usr/bin/chromium` on Linux, or installed Microsoft Edge on Windows. The suites run headlessly and never run real provider inference.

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

On Windows, native checks use the installed Rust toolchain, including GNU/MinGW. The desktop crate produces a Rust library for its executables, without unused C ABI libraries that can exceed MinGW's DLL export limit. The hosted Windows installer build still uses MSVC.

Windows fake-provider tests compile small native launchers under `apps/desktop/src-tauri/target/test-fixtures/`. They run the same deterministic Python fixtures through the production process runner. The Codex fixture uses an inert private sign-in file, so tests need no Windows symlink privileges or real account.

Vite excludes `src-tauri/` from its file watcher, as [Tauri recommends](https://v2.tauri.app/start/frontend/vite/). During Windows release checks, watcher inspection found 2,093 Rust directories among 2,102 watched directories. The exclusion left 9 directories and kept Rust build output out of frontend reloads. Check this setting before retrying browser tests that stall on their first page load after a native build.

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

Medians below come from one session on the same machine, 5 samples per case, comparing a build of `546f97b` with the optimised build. Absolute times vary by machine; the ratios are the useful part.

| Workflow | Before | After |
| --- | ---: | ---: |
| Local AI preparation before the CLI starts, 110-page document, first request | 460 ms | 18 ms |
| Local AI preparation, repeated request | 25 ms | 1 ms |
| Typing 5 keys in the follow-up box with 36 turns open | 136 ms | 23 ms |
| Reopening a 36-turn chat until the newest turns are visible and pinned (cold / warm) | 226 / 142 ms | 163 / 73 ms |
| Reopening a 36-turn chat until every turn has rendered (cold / warm) | 234 / 142 ms | 372 / 267 ms |
| Cite click to preview, document selection (median / p90) | 68 / 509 ms | 39 / 43 ms |
| App start to the first screen (cold) | 100 ms | 61 ms |
| Opening the 110-page document right after start (cold) | 1,455 ms | 1,568 ms |

- **AI preparation:** every request rebuilt the full snapshot block by block and projected the whole document to Markdown. `EditorCore` now caches the snapshot per document revision and reads blocks, styles and nodes in parallel; `DocumentContext` runs its projections in parallel and shares an in-flight capture; the composer starts that capture 50 ms after it opens, so the first request usually finds it ready. In Rust, compiled `jsonschema` validators are cached and size checks count bytes without building strings.
- **Chat:** answers re-parsed their Markdown on every render, including each keystroke. `Markdown` caches rendered trees and skips the parser for plain single-line text; turn cards are memoised. A resumed chat paints the newest 4 turns first and fills in older turns in slices behind them, so the visible chat appears sooner but the full thread finishes later.
- **Citations:** the cite button prefetches the quote's surrounding text when the selection settles, and the footer's full-document projection, which stalled the first interaction after opening, now waits for idle time. The footer's context figure therefore appears 1.2–2 s after opening instead of 0.5 s.
- **Start-up:** SuperDoc, its CSS, Markdown, the protocol validators, the settings panels and the setup wizard load on demand. The landing screen loads 483 KB of JavaScript instead of 2,249 KB.

### Remaining limits

- **Cold document load:** about 1.1 s of the first open is the browser loading SuperDoc's 19 MB `docx-engine` chunk, which this pass did not change. Because SuperDoc now loads after start-up, an open in the first 400 ms after launch takes about 100 ms longer than before (start-to-document 1,587 → 1,641 ms in the benchmark, which clicks Open immediately). With a normal pause before opening, the warm-up has already loaded it.
- **Transcript persistence (~10 ms):** `Transcript::save` keeps its `fsync` for crash safety.
- **Native webviews:** the browser benchmark runs production builds in headless Chromium through the demo bridge. Tauri's WebKitGTK and WebView2 windows have not been measured.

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
DocPilot_0.1.2_x64-setup.exe /S /CODEX /CLAUDE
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
