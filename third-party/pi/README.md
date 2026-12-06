# Pi compaction

The summary prompts and compaction policy in DocPilot are adapted from [Pi](https://github.com/earendil-works/pi), commit `38884a82562f5dade0a86ba838e3c6c32c440462`, under the included MIT license.

Sources: `packages/coding-agent/src/core/compaction/compaction.ts` and `utils.ts`.

DocPilot uses Pi's 16,384 token reserve, 20,000 recent-token retention, chars/4 fallback estimate, backwards boundary selection and iterative summary prompts. It keeps complete document turns together, so tool-call and split-turn handling are unnecessary. The current document and writing skill are supplied separately from compacted history.
