# ONLYOFFICE Desktop qualification

Milestone 0 is **blocked** on ONLYOFFICE Desktop Editors 10.0.0-1.
This directory contains a diagnostic harness, not a qualified DocPilot product.

The installed background plugin loads offline, reads its private pairing file,
mutually authenticates against a loopback WebSocket, and reads the real document
through a fixed `callCommand`. `GetFullName()` returns the basename, including the
unique managed filename. The synthetic memo's `GetParaId()` values are all zero;
`GetInternalId()` is available and differs between paragraphs. Do not use the
OOXML paragraph ID alone for live targeting.

`GetFileToDownload("docx")` shows a document-error warning with a downloading
spinner and never invokes its callback within 20 seconds. This reproduces with
both the synthetic memo and the unmodified blank DOCX supplied by ONLYOFFICE.
The [vendor confirms the Desktop bug](https://community.onlyoffice.com/t/desktop-version-editor-error-when-using-getfiletodownload/15161).

Native Ctrl+S then Ctrl+W preserves the final typed marker. Closing and choosing
No discards it. Both plugin sockets close with code 1001; a disconnect does not
acknowledge save. No supported session-specific save/close acknowledgement has
been qualified. These observations do not prove every possible native integration
cannot work. They block the approved current-save contract in this implementation.
Do not publish based on mtime, process death, a socket close, or an assumed delay.

## Reproduce

On Linux with Node, Python 3, Xvnc, xauth, xdpyinfo, xdotool, ImageMagick and
ONLYOFFICE Desktop Editors installed:

```sh
npm ci
npm run test:protocol
npm run build:plugin
npm run test:host
npm run test:host -- --fixture vendor-empty
npm run test:host -- --case native-save --fixture vendor-empty
npm run test:host -- --case native-discard --fixture vendor-empty
```

On FirstpickEOS prefix dependency, build and test commands with `t3-build`.
The qualification cases return exit 1 on the current export failure. Native cases
return 0 only for their narrow marker/ZIP assertion, not for overall qualification.
The remaining autocomplete/edit/undo/revision/publication gates are not implemented.
No Rust backend, launcher or production installer is present at this checkpoint.

Each run creates a mode-0700 directory under `$TMPDIR` (the host launcher chooses
NVMe build temp). HOME, XDG directories and D-Bus are private. X authentication is
required. VNC uses a private Unix socket, `-localhost` and no TCP listener. Keyboard,
mouse and screenshots target that display explicitly. Owned process groups are
terminated after screenshots are captured. No foreground window is opened on the user's
desktop and no live ONLYOFFICE profile is changed.

The actual plugin path in this build is
`$XDG_DATA_HOME/onlyoffice/desktopeditors/data/sdkjs-plugins/{GUID}`.
The host copies its `v1/plugins.js` SDK into that directory; the probe uses that
local host-owned SDK, with no CDN. The documented Linux path without `data` did not
load this probe. An eventual production installer must resolve the actual host path
instead of assuming the documented location. The fixture generator creates eight
small packages, including two deliberately malformed negative inputs; the encrypted
negative is a signature-only synthetic rejection fixture, not a usable encrypted DOCX.

Every run prints its `report.json` path and saves logs and PNG screenshots there.
Reports omit pairing credentials but contain synthetic document text and diagnostic
API inventories. The prototype `probe` messages are diagnostic traffic and are not
the production v1 WebSocket contract.
