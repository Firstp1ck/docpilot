## Release v0.1.2

## Highlights

- Use Pi as an AI provider, with your configured models and a sign-in check for each provider.
- Attach DOCX and PDF files as context for AI edits and questions.
- Resume your saved chat, cite text from the document or an answer, and add personal system instructions.
- See startup progress and installation steps for missing AI tools. Windows no longer opens an extra terminal beside the app.

## Full Change Summary

### AI providers and instructions

- Pi is available alongside Claude Code, Codex and Antigravity, including model selection, thinking effort and optional Windows setup installation.
- Pi model choices come from your settings. The connection check reports which provider logins are ready and shows sign-in commands for those that need attention.
- Add personal instructions under **Settings > Writing skill > System prompt**. They apply alongside your approved writing skill to every AI action.
- Codex requests run with a separate configuration home so your personal agent instructions stay out of document requests. DocPilot reuses your sign-in where the operating system permits it.
- Windows detects npm-installed Codex outside the default npm folder and Codex installed by its standalone installer.
- Codex requests on Windows stay qualified after a successful connection check. Escaped temporary paths no longer make an unchanged restriction policy appear different on every request.
- A missing AI tool shows its installation command followed by its sign-in command.
- AI requests have more time to finish. Pi context limits use the selected provider and model's configured window.

### Context files and chat

- Drop DOCX or PDF files onto an open document, or use **Add files**, to include them as reference material for edits and questions. Remove them individually when they are no longer needed. Reattach files after restarting DocPilot.
- The **AI** button reopens the document's saved chat at its newest turn. **Clear chat** starts a fresh conversation and keeps the edit history available for undo.
- Select text in an answer or the document and cite it in a follow-up. Citation previews show the quote highlighted in its surrounding text.
- A resumed chat stays open when the startup connection check finishes, and it stays at the end until you scroll.
- The AI panel sits beside reviewer comments so both remain readable.

### Startup, editing and Windows

- A centered startup card shows progress through interface loading, settings, the writing skill and AI connection checks. Failed steps show an error and offer **Retry**.
- The landing screen loads less code, long chats show their newest turns first, and local document preparation reuses cached snapshots. Opening a document immediately after launch can still take longer while the editor loads.
- Windows keeps the app and background provider commands from opening extra consoles. A sign-in terminal still opens when requested.
- The document caret stays visible in dark mode, and selecting a change-history preview jumps to its paragraph.
- Auto-save keeps the explanation visible when an accepted edit makes other previews stale.
- Reference excerpts require consent for the selected provider in the backend as well as the interface.
- DocPilot now has its own application icon.

## Upgrade Notes

- Windows: run the new setup over the existing installation. Your documents, drafts and settings are kept.
- Linux: replace the old AppImage with the new one.
- This remains a prerelease. Native Windows installation, real AI inference, Microsoft Word fidelity and company-document qualification are still pending. The dependency advisory and remaining gates are listed in [DEVELOPMENT.md](https://github.com/Firstp1ck/docpilot/blob/v0.1.2/DEVELOPMENT.md#release-qualification).
