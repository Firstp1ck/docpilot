## Release v0.1.1

## Highlights

- **Fixed:** the installed app (Windows setup and Linux AppImage) opened to an empty white window. It now starts normally.
- AI answers now read as a chat. Your messages appear as bubbles, and a follow-up shows up in the conversation as soon as you send it.

## Full Change Summary

### Fixed
- The installed app no longer shows an empty window on startup. The packaged app's security rules blocked how DocPilot checked AI responses, so the interface never loaded. Development builds were not affected.

### AI chat
- Your instruction and follow-up questions appear as message bubbles. Answers appear as plain text without repeated "Response" headings.
- Under each answer you can copy it and see when it arrived and how long it took.
- While an answer is being written, the conversation shows what the AI is doing (thinking, reading references or compacting the conversation) and for how long.
- The send button turns into **Stop** while an answer is running. Stopping, or a failed request, puts your question and cited text back into the input box.
- You can type your next question while an answer is still running.
- The input box grows as you type. Enter sends, Shift+Enter starts a new line.
- A button takes you back to the newest message after you scroll up in a long conversation.
- The note about protected paragraphs only appears on answers when the AI did not see the whole document.

## Upgrade Notes

- Windows: run the new setup over the existing installation. Your documents, drafts and settings are kept.
- Linux: replace the old AppImage with the new one.
