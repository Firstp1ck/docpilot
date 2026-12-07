## Release v0.1.0

First pre-release of DocPilot, a desktop editor for Word documents with an AI assistant that follows your approved writing skill. It ships as a Windows setup (`DocPilot_0.1.0_x64-setup.exe`) and a Linux AppImage. This build is not qualified for company deployment yet.

> **Known issue:** the packaged app opens to an empty window on both Windows and Linux. Use v0.1.1 or later.

## Highlights

- Open a `.docx` and edit it in the app. Your original file stays untouched: DocPilot works on a separate working copy, saves recovery checkpoints and saves the reviewed result under a new name.
- Set up a reusable writing skill from your preferences and optional reference documents. You review and approve it before any AI request uses it.
- Ask the AI to edit or reformat a paragraph, a selection or the whole document. Proposed changes appear beside the document, one at a time, for you to accept or reject.
- Ask questions about the document and get Markdown answers you can continue as a chat, citing parts of an earlier answer.
- Inline continuations suggest how to finish the sentence you are typing.
- Connect Claude Code, OpenAI Codex or Antigravity. The Windows setup can install any of them for you.

## Full Change Summary

### Documents and review
- Working copies and checkpoints protect the source file. Closing with unsaved changes asks what to do.
- A change history lists every applied edit. You can jump to a change, see the added and removed text, undo it selectively and redo it while it is still in the history.
- Accepted AI edits can be tracked as Word revisions. Existing human revisions and comments are protected from AI edits.
- Ctrl+mouse wheel zooms the document. Dark mode covers the document pages and comments.

### AI assistant
- The assistant opens as a bubble beside the document. You can place it left or right and resize it.
- Every request sends the complete current document, its conversation history and your writing skill. Conversations survive restarts and are compacted automatically when they grow too long for the model.
- Prompt templates in Settings fill in instructions you use often.
- An activity pill shows which AI run is in progress, its stage and how long it has taken.

### References
- Choose a reference folder. The scan shows which files were indexed and how much of each.
- Sharing references with a provider needs your explicit consent. The folder and consent are kept across restarts.

### Setup and settings
- Setup checks each AI tool's installation and sign-in, and connections are checked once at launch.
- Choose a model for each provider. The footer shows how much of its context the document uses.
- Settings opens over the live document.

### Windows setup
- Installs for the current user, including the WebView2 runtime when it is missing.
- Optional Claude Code, Codex and Antigravity components, with Retry, Ignore and Abort when an install fails.
- Unattended installs with `/S`, plus `/CLAUDE`, `/CODEX` or `/ANTIGRAVITY` for the optional tools.
