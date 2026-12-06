import { describe, expect, it } from "vitest";
import {
  inferenceParams,
  inferenceProfiles,
} from "../../apps/desktop/src/preferences";

describe("inference preferences", () => {
  it("keeps old preferences on provider defaults and separates purposes and providers", () => {
    const profiles = inferenceProfiles({
      claude: {
        ai: { model: "writing-model", thinkingEffort: "high" },
        continuation: { model: "quick-model", thinkingEffort: "low" },
      },
    });
    expect(inferenceParams(profiles.claude.ai)).toEqual({
      model: "writing-model",
      thinkingEffort: "high",
    });
    expect(inferenceParams(profiles.claude.continuation)).toEqual({
      model: "quick-model",
      thinkingEffort: "low",
    });
    expect(inferenceParams(profiles.codex.ai)).toEqual({
      model: undefined,
      thinkingEffort: undefined,
    });
    expect(inferenceProfiles()).toEqual(inferenceProfiles(null));
  });
  it("rejects invalid persisted model and effort values before constructing a request", () => {
    const profiles = inferenceProfiles({
      codex: {
        ai: { model: "model\ninvalid", thinkingEffort: "invented" },
        continuation: { model: " valid-model ", thinkingEffort: "medium" },
      },
    });
    expect(inferenceParams(profiles.codex.ai)).toEqual({
      model: undefined,
      thinkingEffort: undefined,
    });
    expect(inferenceParams(profiles.codex.continuation)).toEqual({
      model: "valid-model",
      thinkingEffort: "medium",
    });
  });
});
