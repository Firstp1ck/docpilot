import { describe, expect, it } from "vitest";
import {
  scopeTargets,
  type InlineContext,
} from "../../apps/desktop/src/editor/InlineContext";
import type {
  EditorSnapshot,
  EditorTarget,
} from "../../apps/desktop/src/editor/EditorCore";
import { createDemoBridge } from "../../apps/desktop/src/api/demo";
const target = (
  id: string,
  allowed: EditorTarget["allowed"] = [
    "replaceText",
    "setParagraphStyle",
    "setList",
    "replaceWithTable",
  ],
): EditorTarget => ({
  handle: id,
  nativeId: id,
  nodeType: "paragraph",
  ordinal: Number(id.slice(1)),
  text: `Paragraph ${id}`,
  style: "Normal",
  fingerprint: id,
  range: { start: 0, end: 5 },
  allowed,
});
const snapshot: EditorSnapshot = {
  id: "snapshot",
  sessionId: "doc",
  skillHash: "skill",
  revision: "r1",
  targets: [target("b0"), target("b1", []), target("b2"), target("b3")],
  styles: ["Normal"],
  covered: 4,
  total: 210,
};
const context: InlineContext = {
  revision: "r1",
  ids: ["b2"],
  collapsed: true,
  excerpt: "",
  target: {
    kind: "selection",
    start: { kind: "text", blockId: "b2", offset: 1 },
    end: { kind: "text", blockId: "b2", offset: 1 },
  },
};
describe("inline request privacy and edit scope", () => {
  it("sends the addressed paragraph rather than redirecting to a nearby eligible target", () => {
    expect(
      scopeTargets(snapshot, context, false, false).map((t) => t.handle),
    ).toEqual(["b2"]);
    expect(
      scopeTargets(snapshot, { ...context, ids: ["b1"] }, false, false),
    ).toEqual([snapshot.targets[1]]);
    expect(
      scopeTargets(
        snapshot,
        { ...context, collapsed: false, ids: ["b1", "b2"] },
        false,
        false,
      ).map((t) => t.handle),
    ).toEqual(["b1", "b2"]);
  });
  it("requires an explicit document scope and rejects stale or out-of-coverage selections", () => {
    expect(() => scopeTargets(snapshot, undefined, false, false)).toThrow(
      /fresh/,
    );
    expect(() =>
      scopeTargets(snapshot, { ...context, revision: "old" }, false, false),
    ).toThrow(/fresh/);
    expect(() =>
      scopeTargets(snapshot, { ...context, ids: ["table"] }, false, false),
    ).toThrow(/unsupported/);
    expect(scopeTargets(snapshot, undefined, true, false)).toHaveLength(4);
  });
  it("narrows formatting to paragraph styles and lists without expanding protected targets", () => {
    const scoped = scopeTargets(snapshot, context, true, true);
    expect(scoped[0].allowed).toEqual(["setParagraphStyle", "setList"]);
    expect(scoped[1].allowed).toEqual([]);
    expect(snapshot.targets[0].allowed).toContain("replaceText");
  });
  it("allows document questions when all content is in tables without granting edit targets", () => {
    expect(scopeTargets({ ...snapshot, targets: [] }, undefined, true, false)).toEqual([]);
  });
  it("retains a validated default provider and folder across demo restart", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => {
        values.set(k, v);
      },
    };
    const bridge = createDemoBridge(storage);
    expect(await bridge.call("get_default_provider")).toBe("claude");
    await bridge.call("set_default_provider", { provider: "codex" });
    await bridge.call("select_reference_root");
    const restarted = createDemoBridge(storage);
    expect(await restarted.call("get_default_provider")).toBe("codex");
    expect(await restarted.call("get_diagnostics")).toMatchObject({
      referenceRoot: "Demo reference folder",
    });
    await expect(
      bridge.call("set_default_provider", { provider: "bad" as "claude" }),
    ).rejects.toMatchObject({ code: "provider" });
  });
});
