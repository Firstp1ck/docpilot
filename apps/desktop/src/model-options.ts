import type { Provider } from "./api/types";

// Suggestions, not an account entitlement list. Custom IDs remain supported.
// Sources: code.claude.com/docs/en/model-config, learn.chatgpt.com/docs/models,
// antigravity.google/docs/models (checked 2026-12-06), `pi --list-models` 1.8.0
// (checked 2026-12-07). Pi's list is only a fallback: Settings shows the models from Pi's
// own `enabledModels` when that setting names any.
export const modelOptions: Record<Provider, { id: string; label: string }[]> = {
  claude: [
    { id: "opus", label: "Claude Opus" },
    { id: "sonnet", label: "Claude Sonnet" },
    { id: "haiku", label: "Claude Haiku" },
    { id: "fable", label: "Claude Fable" },
  ],
  codex: [
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
    { id: "gpt-6-astra", label: "GPT-6 Astra" },
    { id: "gpt-6-luna", label: "GPT-6 Luna" },
  ],
  agy: [
    { id: "gemini-4-neon", label: "Gemini 4 Neon" },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  ],
  pi: [
    { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5 (Anthropic)" },
    { id: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5 (Anthropic)" },
    { id: "openai-codex/gpt-6.2-sol", label: "GPT-6.2 Sol (ChatGPT)" },
    { id: "openai-codex/gpt-6.2-astra", label: "GPT-6.2 Astra (ChatGPT)" },
  ],
};
