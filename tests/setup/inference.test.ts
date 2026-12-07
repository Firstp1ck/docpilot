import { describe, expect, it } from "vitest";
import { providers } from "../../apps/desktop/src/api/types";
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
    for (const saved of [undefined, null, {}]) {
      const defaults = inferenceProfiles(saved);
      for (const provider of providers) {
        for (const purpose of ["ai", "continuation"] as const) {
          expect(inferenceParams(defaults[provider][purpose])).toEqual({
            model: undefined,
            thinkingEffort: undefined,
          });
        }
      }
    }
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
