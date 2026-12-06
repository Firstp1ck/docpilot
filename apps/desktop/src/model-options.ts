import type { Provider } from "./api/types";

// Suggestions, not an account entitlement list. Custom IDs remain supported.
// Sources: code.claude.com/docs/en/model-config, learn.chatgpt.com/docs/models,
// antigravity.google/docs/models (checked 2026-12-06).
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
};
