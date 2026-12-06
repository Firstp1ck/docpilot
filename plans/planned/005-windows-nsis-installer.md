# Windows NSIS installer

## Outcome and scope

One NSIS setup installs DocPilot and all missing required runtime components. Users can select Codex CLI, Claude Code and Antigravity CLI as independent optional components, initially unchecked. All dependency commands run without terminal windows, with status and available output inside NSIS. Authentication remains in the app. Node/npm are not end-user dependencies.

Reuse only installer material from `~/Github/TEMPLATE-TauriDjangoReactTailwind`: its version-matched Tauri NSIS template, upgrade defaults and relevant packaging checks. Do not copy its Django backend, shutdown hooks, database, updater or app architecture.

## Decisions

- Use a per-user installation so user-scoped CLIs and App Installer registration belong to the same user. Support Windows 10/11 x64 initially; reject unsupported platform/architecture before changing the machine.
- Bundle WebView2's offline installer and let NSIS check/install the runtime. Required failures block completion.
- Codex uses the official standalone PowerShell installer at `https://chatgpt.com/codex/install.ps1`; Claude uses WinGet's exact `Anthropic.ClaudeCode` package; Antigravity uses `https://antigravity.google/cli/install.ps1`. The Antigravity command originally supplied in chat was a duplicate Claude command and has been corrected.
- Check selected providers before installing and verify their versions afterward. Refresh user/machine PATH and check known per-user binary locations rather than requiring a shell restart.
- Check/bootstrap WinGet only when the Claude selection needs it. Use Microsoft's signed App Installer packages and required dependencies from official release sources, without requiring another package manager or user-entered hashes.
- Vendor scripts may use execution-policy bypass only for their own process, as authorized by the user-provided Codex command. Stage downloads locally; do not alter persistent execution policy. Bound network/process waits, hide console windows throughout child execution, and clean staging files.
- Surface real stages/output rather than invented percentages. Optional failures offer Retry/Skip/Abort; skipped components are clearly reported. A silent installation must never display a question and must return failure when a requested component fails.
- The application owns sign-in and connection checks. Remove the npm fallback from the app's install contracts/UI/tests; update setup guidance to lead to setup for missing Windows providers. Do not redesign unrelated app settings.
- Install/upgrade/uninstall must preserve user documents and app data by default. Do not uninstall shared runtimes or AI CLIs with DocPilot.

## Deliverables and verification

1. Pin the Tauri CLI, enable NSIS packaging, add Windows build entry point, icons and a version-matched custom template with optional sections and background helper scripts.
2. Implement detection, missing prerequisite installation, hidden bounded child processes, progress/error handling and optional-component verification. Provide executable tests for helper behavior where the host supports it and meaningful packaging checks.
3. Remove Node/npm install fallback and align native/demo install contracts and tests. Document build/use/recovery and exact verification limits.
4. Compile the installer and exercise selection, already-installed, failure/retry/skip, paths with spaces, preservation and absence of console windows where possible. Never open foreground windows. Use a headless display for Wine if available; Wine does not establish Windows qualification. Report unavailable Windows/visual checks explicitly.
5. Run affected frontend/native tests and production build. Obtain one independent read-only review of installer process execution, sources, failure paths, scope and data preservation; resolve evidence-backed findings. At most two review rounds. Commit the final changes to `feat/windows-nsis-installer`; no push, PR, release or CI dispatch is requested.

## Ownership and status

The parent owns this plan and final integration. One isolated implementation worker owns the implementation commit. Reviewers are read-only. Untracked `data/` is user state and must remain untouched.

- Planning: complete.
- Implementation: pending.
- Verification and independent review: pending.

Archive this plan only after the implementation has been executed and its completion verified. Keep native Windows qualification gaps explicit.
