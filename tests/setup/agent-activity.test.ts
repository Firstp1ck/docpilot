import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AiProgress, AiRequest, Bridge } from "../../apps/desktop/src/api/types";
import { summarize, trackAgentBridge, useAgentActivity } from "../../apps/desktop/src/lib/agentActivity";

function Probe() {
  return createElement("pre", null, JSON.stringify(useAgentActivity().map(({ action, summary, stage }) => ({ action, summary, stage }))));
}
function running() {
  const html = renderToStaticMarkup(createElement(Probe));
  return JSON.parse(html.slice("<pre>".length, -"</pre>".length).replaceAll("&quot;", "\"")) as { action: string; summary: string; stage?: string }[];
}
function request(action: AiRequest["action"], intent: string): AiRequest {
  return { requestId: `r-${action}`, provider: "codex", action, snapshot: "s", context: {}, intent, manual: true };
}

describe("agent activity", () => {
  it("shortens an instruction to one line", () => {
    expect(summarize("  Make this\n\n  shorter  ")).toBe("Make this shorter");
    expect(summarize("a".repeat(100), 10)).toBe(`${"a".repeat(9)}…`);
  });

  it("shows every agent command while it runs, forwards progress and clears on failure", async () => {
    const pending: { resolve: () => void; reject: (error: Error) => void; onProgress: (event: AiProgress) => void }[] = [];
    const inner = {
      demo: false,
      call: vi.fn((command: string, payload?: { onProgress: (event: AiProgress) => void }) => {
        if (command === "list_documents") return Promise.resolve([]);
        return new Promise<void>((resolve, reject) => { pending.push({ resolve, reject, onProgress: payload!.onProgress }); });
      }),
      install: vi.fn(),
      generateSkillDraft: vi.fn(),
    } as unknown as Bridge;
    const bridge = trackAgentBridge(inner) as unknown as { call: (command: string, payload?: unknown) => Promise<unknown> };
    const seen: AiProgress[] = [];

    await bridge.call("list_documents");
    expect(running()).toEqual([]);

    const edit = bridge.call("request_proposal", { request: request("edit", "Tighten\nthe intro"), onProgress: (event: AiProgress) => seen.push(event) });
    const chat = bridge.call("request_completion", { request: request("chat", "What changed?") });
    expect(running()).toEqual([
      { action: "edit", summary: "Tighten the intro" },
      { action: "chat", summary: "What changed?" },
    ]);

    pending[0].onProgress({ stage: "references", detail: "" });
    expect(seen).toEqual([{ stage: "references", detail: "" }]);
    expect(running()[0].stage).toBe("references");

    pending[0].resolve();
    await edit;
    expect(running()).toEqual([{ action: "chat", summary: "What changed?" }]);

    pending[1].reject(new Error("provider failed"));
    await expect(chat).rejects.toThrow("provider failed");
    expect(running()).toEqual([]);
  });
});
