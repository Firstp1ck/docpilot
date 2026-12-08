# DocPilot

<p align="center">
  <img src="images/docpilot-logo.png" alt="DocPilot logo" width="160" height="160" />
</p>

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Made with Rust](https://img.shields.io/badge/Made%20with-Rust-orange.svg)](https://www.rust-lang.org/)
[![Made with React](https://img.shields.io/badge/Made%20with-React-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![Built with Tauri](https://img.shields.io/badge/Built%20with-Tauri%202-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Target: Windows](https://img.shields.io/badge/Target-Windows-0078D4)](https://www.microsoft.com/windows)

[![x86_64](https://img.shields.io/badge/CPU-x86__64-blue.svg)](.)

DocPilot is a desktop editor for Word documents with an AI assistant built in. Open a `.docx`, edit it like in any word processor and ask the AI to rewrite a paragraph, fix formatting or answer questions about the document. Every change the AI suggests appears beside the text, and nothing lands in the document until you accept it.

Your original file never changes. DocPilot edits a separate working copy, saves checkpoints you can recover from and writes the result as a new reviewed copy. You can also use it without AI.

> [!NOTE]
> Current prerelease: **v0.1.2**. See the [release notes](dev/RELEASES/RELEASE_v0.1.2.md).
>
> DocPilot is a prerelease. The builds on the [Releases page](https://github.com/Firstp1ck/docpilot/releases) are early test builds. They haven't been qualified on Windows, against Microsoft Word or with real company documents yet. See [Roadmap](#roadmap).

## Community

Idea or bug? [Open an issue](https://github.com/Firstp1ck/docpilot/issues). Contributions are welcome; see [Contributing](#contributing).

## Supported platforms

| Platform | Package | Languages |
|:---|:---|:---|
| [![Windows 10/11](https://img.shields.io/badge/Windows%2010%2F11-0078D4)](https://www.microsoft.com/windows) | Setup `.exe` (NSIS) | [![English](https://img.shields.io/badge/English-1793D1)](#) |
| [![Linux](https://img.shields.io/badge/Linux-FCC624?logo=linux&logoColor=black)](https://kernel.org/) | `.AppImage` | [![German](https://img.shields.io/badge/German-1793D1)](#) |

AI features work through a command-line tool you already have an account for:

| AI tool | Command |
|:---|:---|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code) | `claude` |
| [OpenAI Codex](https://developers.openai.com/codex/cli) | `codex` |
| [Antigravity](https://antigravity.google/) | `agy` |
| [Pi](https://pi.dev/) | `pi` |

Pi works with any model it is signed in for. **Settings → AI provider** lists the models from `enabledModels` in Pi's `settings.json` (the set you cycle through in Pi) and names Pi's default model. Pick one, enter any other ID as a custom model, or leave it on the default. **Check connections** also lists each Pi login (Anthropic, OpenRouter and so on) as active or not; models whose login isn't active are greyed out, and the card shows the `pi auth login <provider>` command to fix them.

### Review an AI edit

![Reviewing an AI edit (v0.1.1)](images/AI_Edit_Review_v0.1.1.png "Reviewing an AI edit (v0.1.1)")

## Table of contents

- [Quick start](#quick-start)
- [Features](#features)
- [Screenshots](#screenshots)
- [Usage](#usage)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [What the AI receives](#what-the-ai-receives)
- [Windows setup in detail](#windows-setup-in-detail)
- [Troubleshooting](#troubleshooting)
- [Roadmap](#roadmap)
- [Credits](#credits)
- [License](#license)
- [Contributing](#contributing)

## Quick start

1. Download the latest build from the [Releases page](https://github.com/Firstp1ck/docpilot/releases):
   - **Windows:** `DocPilot_<version>_x64-setup.exe`
   - **Linux:** `DocPilot_<version>_amd64.AppImage`

   `SHA256SUMS.txt` lists the checksum of each file.

2. Install or run it.
   - **Windows:** run the setup file. It installs DocPilot for your user and adds WebView2 if it's missing. On **Choose components** you can tick the AI tools you want it to install.
   - **Linux:** make the AppImage executable and start it:

     ```bash
     chmod +x DocPilot_*_amd64.AppImage
     ./DocPilot_*_amd64.AppImage
     ```

3. Follow the setup screen. Check your AI connections, then create your writing skill or write one yourself. To skip AI completely, choose **Open a document without AI**.

4. Choose **Open .docx** and start editing.

## Features

- **Edits you review first.** The AI proposes changes in a review panel with **Before** and **Proposed** text. Accept or reject each change, or all of them at once.
- **Your original stays untouched.** DocPilot works on a copy, saves checkpoints and writes a new reviewed copy. It never overwrites an existing file.
- **A writing skill for your documents.** You create reusable writing and formatting rules once, approve them and every AI request follows them.
- **Chat about the document.** Ask questions and get answers in a chat thread beside the text, with follow-ups and Markdown formatting.
- **Change history with undo.** Every accepted AI edit is listed with its instruction, model and a before/after view. You can undo an older edit and keep the later ones.
- **Continuation suggestions.** DocPilot can suggest how a sentence continues, shown in grey until you accept it.
- **Context files.** Drag DOCX or PDF files onto the window, or press **+** to pick several, and the AI reads them alongside your document.
- **Reference folders.** Point DocPilot at sample documents so the AI can match their style. Nothing is shared until you approve it for the selected AI tool.
- **Prompt templates.** Save instructions you use often and insert them from a dropdown.
- **Sessions survive restarts.** Reopening the same document brings back its working copy, conversation and edit history.
- **Light and dark mode, English and German.**

## Screenshots

### First-run setup

Check which AI tools are installed and signed in before you start.

![First-run setup (v0.1.1)](images/Setup_v0.1.1.png "First-run setup (v0.1.1)")

### Editor

![Editor with an open document (v0.1.1)](images/Editor_v0.1.1.png "Editor with an open document (v0.1.1)")

### Change history

Open **Document session** in the footer to see every accepted AI edit. Select one to compare before and after, jump to the paragraph or undo it.

![Change history (v0.1.1)](images/Change_History_v0.1.1.png "Change history (v0.1.1)")

### Chat

![Chat about the document (v0.1.1)](images/AI_Chat_v0.1.1.png "Chat about the document (v0.1.1)")

![Chat in dark mode (v0.1.1)](images/AI_Chat_Dark_v0.1.1.png "Chat in dark mode (v0.1.1)")

### Settings

Choose the AI tool, the model and the thinking effort, separately for edits and continuations.

![AI provider settings (v0.1.1)](images/Settings_v0.1.1.png "AI provider settings (v0.1.1)")

The document in these screenshots is a page from the [digital.gov Plain Language Guide Series](https://digital.gov/guides/plain-language/principles/organize). See [Credits](#credits).

## Usage

### Create your writing skill

The writing skill is a set of rules about how your documents should read and look. It's general guidance, not a copy of a company document. The setup screen walks you through it:

1. **Connect AI.** Install, sign in and test the AI tool you want to use. You can also write the skill by hand without a connection.
2. **Reference folder.** Optionally select example `.docx`, `.md` or `.txt` files. The scan reports which files it read and which it skipped. Symlinks, lock files and unsupported files are skipped, and PDFs can't be read yet. Leaving the folder empty is fine.
3. **Your preferences.** Enter the language, audience, tone and document types. Let the AI draft the skill with at least 12 general examples, or choose **Write Manually** to start from a template.
4. **Review & approve.** Edit the Markdown and check the preview. Remove names, identifiers and copied passages. The size meter recommends staying under 12 KiB but never shortens the skill for you. You can try the draft on a test paragraph before you choose **Approve & Activate Skill**.

Change the skill later under **Settings → Writing skill**. You can edit and reactivate it, roll back to the previous approved version or regenerate it from references. A new version is only used after you approve it. The check for personal data and copied text is a heuristic, so read the skill yourself.

The same page has an optional **System prompt**: standing instructions of your own, such as "Explain each change in one sentence". DocPilot sends it with every AI action alongside the skill. You can change it at any time without approval, and the scratch-paragraph test uses your unsaved text. Where it conflicts with the skill on writing style, the skill wins, and it can't override DocPilot's output or safety rules.

### Edit with AI

1. Click into a paragraph or select text. A small **AI** button appears next to it. You can also use the **AI** button in the top bar or press `Ctrl+K`.
2. Choose **Edit**, type what you want and choose **Preview changes**. The scope defaults to **This paragraph** or **Selected paragraphs (N)**. Choose **Document (bounded)** for broader edits within the first 128 blocks of the document.
3. Review the proposal. Use **Previous**, **Next** or **All changes (N)** to move between changes, then **Accept**, **Reject**, **Accept all (N)** or **Reject all (N)**.

Accepted AI edits are recorded as tracked changes by default (**Track AI Changes**). Existing human revisions and comments stay protected. If you edit the text yourself while a proposal is open, the proposal is cleared but your instruction stays.

The **Templates** dropdown inserts saved instructions, including the built-in **Format headings & lists**, which only changes paragraph styles and lists. Manage your own under **Settings → Templates**.

### Ask questions

Open the AI composer and choose **Ask**. The answer opens in a chat panel beside the document. Type follow-up questions at the bottom of the panel. Ask never changes the document.

### Add context files

Give the AI other documents to work from, such as a brief, a policy or last year's report:

- Drag one or more `.docx` or `.pdf` files onto the window while a document is open, or
- press **+** (**Add files**) above the instruction field, or next to the follow-up box in the chat panel, and pick several files at once.

Each file appears as a chip with its name and type, plus the page count for PDFs. Choose **×** on a chip to remove it. The files go with every edit, question and formatting request for this document until you remove them; continuation suggestions don't use them. The AI treats them as read-only reference material and can't edit them.

Limits: 20 files and 1,000,000 characters per document, 25 MiB and 512,000 characters per file. Scanned PDFs without a text layer, password-protected files and other file types are rejected with a reason, and a file you already added is skipped. Attached files are not saved with the session, so add them again after restarting DocPilot.

### Continue writing

Press `Ctrl+Space` at the cursor, or use the arrow icon next to the **AI** button. The suggestion appears in grey inside the paragraph. Press `Enter` to accept it. Typing, `Escape` or moving the cursor dismisses it. Grey text is never saved.

### Undo an AI edit

Choose **Document session** in the footer to list every accepted AI change. Select an edit to see it before and after. The locate icon jumps to the paragraph and the undo icon reverses that edit. You can undo an older edit and keep later edits elsewhere in the document. If the paragraph has changed since, undo is disabled and DocPilot explains why.

### Save your work

- **Auto-save** in the top bar saves a working checkpoint after each accepted AI change or AI undo. Turn it off if you prefer to save by hand.
- **File → Save working checkpoint** saves the current state for recovery.
- **Save Reviewed Copy** asks for a new `.docx` file name and saves the document there, including your last keystroke. Open AI proposals are left out.

DocPilot never overwrites an existing file. If the name is taken, choose **Save Reviewed Copy** again and pick another one. When you close with unsaved changes, DocPilot asks whether to save or discard them.

After a crash or restart, **File → Saved drafts** offers **Resume Draft** for verified checkpoints. Edits after the last checkpoint can't be recovered from it.

### Settings

**Settings** has four tabs: **AI provider**, **Writing skill**, **Reference sharing** and **Templates**. **Back to document** returns to the editor exactly as you left it, including unsaved edits.

Under **AI provider → Models & thinking effort** you pick a model and thinking effort for **AI edits & questions** and for **Continuation**, separately for each AI tool. Leaving them on **Provider default** uses the tool's own default. Lower effort can make short continuations faster.

## Keyboard shortcuts

| Keys | Action |
|:---|:---|
| `Ctrl+K` | Open the AI composer for the current paragraph or selection |
| `Ctrl+Enter` | Send the AI instruction (`Enter` adds a new line) |
| `Ctrl+Space` | Suggest a continuation at the cursor |
| `Enter` | Accept the grey continuation |
| `Escape` | Close the AI composer or dismiss the continuation |
| `Enter` / `Shift+Enter` | In the chat: send a follow-up / add a new line |

## What the AI receives

Each AI request sends these to the AI service through the selected command-line tool:

- the complete current document text, including unsaved changes, tables, headers, footers, notes and comments
- the document's conversation history
- your approved writing skill
- your system prompt, if you set one
- the text of any context files you attached to the document
- your instruction

The AI gets a text version of the document. It doesn't see images. The selected scope only limits which paragraphs an edit may change; the rest of the document is still sent as context.

The footer shows how much of the model's context the conversation uses. When it gets too long, DocPilot summarizes older turns. The document itself is always sent in full, and the full history stays on your computer. Summaries can lose detail, so keep important rules in the writing skill or the document.

Reference folders are only shared after you approve sharing for that AI tool. Switching to another tool asks again. Even then, the AI only gets short excerpts, never the folder itself.

The AI tools run with their own tools, plugins and web access turned off, in an empty folder. DocPilot replaces their agent system prompts with its own, so your personal agent files (`CLAUDE.md`, Codex's `AGENTS.md`, Pi's `SYSTEM.md`) stay out of requests. Claude Code still adds a short note about the environment, and Antigravity has no way to replace its prompt. [TECHNICAL.md](TECHNICAL.md#ai-requests) lists the exact limits and checks.

## Windows setup in detail

The setup file installs DocPilot for the current user and installs the bundled WebView2 runtime if it's missing. You don't need Word, Office, Python, Node.js or npm.

**Choose components** lists **Codex CLI**, **Claude Code**, **Antigravity CLI** and **Pi CLI**, all unticked by default. Setup checks what's already installed, installs the missing ones in the background and verifies each afterward. Optional downloads need internet access; DocPilot and WebView2 install offline.

| AI tool | Installed from | Sign in with |
|:---|:---|:---|
| Claude Code (`claude`) | WinGet package `Anthropic.ClaudeCode` | `claude auth login` |
| OpenAI Codex (`codex`) | `https://chatgpt.com/codex/install.ps1` | `codex login` |
| Antigravity (`agy`) | `https://antigravity.google/cli/install.ps1` | `agy` |
| Pi (`pi`) | `https://pi.dev/install.ps1` | `pi`, then `/login` |

Pi needs Node.js 22.19 or newer. Its installer only offers to add Node.js in a terminal, so install Node.js first or run Pi's installer yourself.

If an optional tool fails, choose **Retry**, **Ignore** to skip it or **Abort** to stop. Setup lists skipped tools before it closes; run it again to add them later. Company policies can block these installs, and setup reports that instead of claiming success.

Setup never signs you in. After installing, open DocPilot, go to **Settings → AI provider**, sign in to your tool and choose **Check connections**.

Uninstalling DocPilot keeps the AI tools and your application data. For silent installs and building the installer yourself, see [DEVELOPMENT.md](DEVELOPMENT.md#build-the-windows-installer). [TECHNICAL.md](TECHNICAL.md#windows-installer) explains how setup installs the tools.

## Troubleshooting

- **An AI tool shows as not ready.** Sign in from a terminal with the command in the table above, then choose **Check connections** again. An installed tool is not the same as a working connection.
- **A document won't open.** DocPilot rejects macros, encrypted or signed files, corrupt packages and some unusual package parts. Its DOCX support is deliberately conservative and doesn't cover every Word document. See the [supported DOCX profile](TECHNICAL.md#supported-docx-profile).
- **Save Reviewed Copy fails because the file exists.** DocPilot doesn't overwrite files. Pick a new name.
- **The working copy is damaged.** **Draft recovery** shows drafts that need attention. Open the original again with **Open .docx**; it is never modified.
- **A reference PDF is skipped.** PDF text extraction isn't supported yet. Use `.docx`, `.md` or `.txt`.
- **A request is too large.** Requests that don't fit the model's context even after summarizing fail with a message. Narrow the scope or pick a model with a larger context.

## Roadmap

Before a stable release, DocPilot needs:

- Windows qualification: installer, upgrade and uninstall, native dialogs and file paths
- tests with real Claude Code, Codex, Antigravity and Pi versions
- comparison of exported documents in Microsoft Word
- testing with a representative set of real company documents
- accessibility checks: keyboard, screen reader, IME input and zoom
- resolving the `pdfjs-dist` advisory from the editor engine

The full checklist is in [DEVELOPMENT.md](DEVELOPMENT.md#release-qualification).

## Credits

- Editor: [SuperDoc](https://github.com/superdoc/docx-editor)
- Desktop shell: [Tauri](https://tauri.app/) with [React](https://react.dev/)
- Context compaction prompts: [Pi](https://github.com/earendil-works/pi), see [third-party/pi](third-party/pi/)
- Windows installer template: adapted from Tauri's NSIS template, see [third-party/tauri](third-party/tauri/)
- Screenshot document: "Organize the information" from the [digital.gov Plain Language Guide Series](https://digital.gov/guides/plain-language/principles/organize), U.S. General Services Administration, public domain

## License

DocPilot is licensed under the GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE).

The editor uses `superdoc@2.38.0` and `@superdoc/react@2.33.0`, which are dual-licensed under AGPL-3.0 or a commercial license. SuperDoc depends on `@superdoc/docx-engine`, a proprietary component with its own license (`node_modules/@superdoc/docx-engine/DOCX-ENGINE-LICENSE.md`).

The SuperDoc maintainers confirmed in [superdoc/docx-editor#3927](https://github.com/superdoc/docx-editor/issues/3927) that an AGPL-3.0 application may deploy the engine and its runtime assets as a dependency of SuperDoc without a commercial license. That's how DocPilot ships it: the app stays AGPL-3.0 and uses the engine only through SuperDoc, unmodified. Redistributing the engine on its own, modifying it or using it outside SuperDoc is not allowed. A closed-source fork of DocPilot needs a commercial SuperDoc license. This repository grants no rights to the engine.

The Windows installer script is adapted from the Tauri NSIS template (MIT or Apache-2.0, see [third-party/tauri](third-party/tauri/)). The Pi prompt texts in [third-party/pi](third-party/pi/) are MIT-licensed. React is MIT-licensed and Tauri is MIT/Apache-2.0. Keep upstream notices when you package the app.

## Contributing

Contributions are welcome. Open an issue first for larger changes. Run `npm run check` before you open a pull request.

- [DEVELOPMENT.md](DEVELOPMENT.md): run the browser demo, run the checks, build the installer and regenerate these screenshots
- [TECHNICAL.md](TECHNICAL.md): architecture, stored data, DOCX validation, the AI request pipeline and its limits
