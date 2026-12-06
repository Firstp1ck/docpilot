import { describe, expect, it } from "vitest";
import type { SuperDoc } from "superdoc";
import { EditorCore } from "../../apps/desktop/src/editor/EditorCore";
import { computeNextZoom, MAX_EDITOR_ZOOM, MIN_EDITOR_ZOOM } from "../../apps/desktop/src/editor/zoom";
import { qualificationEnabled } from "../../apps/desktop/src/entrypoint";

function editor() {
  let revision = 1;
  const texts = ["First paragraph", "Unrelated paragraph"];
  let mutations = 0;
  const blocks = () => texts.map((text, i) => ({nodeId: `p${i}`, nodeType: "paragraph", ordinal: i, text}));
  const doc = {
    blocks: { list: async () => ({blocks: blocks(), revision: `r${revision}`, total: 2}) },
    trackChanges: {list: async () => ({total: 0, items: []})},
    comments: {list: async () => ({total: 0, items: []})},
    styles: {getCatalog: async () => ({styles: [{id: "Normal"}]})},
    getNode: async ({nodeId}: {nodeId: string}) => ({node: {kind: "paragraph", text: texts[Number(nodeId.slice(1))]}}),
    history: {beginGroup: async () => "group", endGroup: async () => {}},
    replace: async (input: {target: {start: {blockId: string}}; text: string}, options: {dryRun: boolean; expectedRevision: string}) => {
      expect(options.expectedRevision).toBe(`r${revision}`);
      if (!options.dryRun) { texts[Number(input.target.start.blockId.slice(1))] = input.text; revision++; mutations++; }
      return {success: true};
    },
  };
  return {core: new EditorCore({activeEditor: {doc}} as unknown as SuperDoc, "session", "skill"),
    typeElsewhere: () => {texts[1] += " human edit"; revision++;}, mutations: () => mutations, texts: () => [...texts]};
}
describe("proposal snapshot lifecycle", () => {
  it("refuses an unchanged target after typing in another paragraph, without mutation", async () => {
    const e = editor();
    const snapshot = await e.core.snapshot();
    e.typeElsewhere();
    await expect(e.core.apply({v: 1, snapshot: snapshot.id, sources: [], ops: [{op: "replaceText", target: "b0", text: "AI text"}]})).rejects.toThrow(/Stale snapshot.*changed/);
    expect(e.mutations()).toBe(0);
    expect(e.texts()).toEqual(["First paragraph", "Unrelated paragraph human edit"]);
  });
  it("invalidates outstanding snapshots on a human update", async () => {
    const e = editor(), snapshot = await e.core.snapshot();
    e.core.invalidateSnapshots();
    await expect(e.core.apply({v: 1, snapshot: snapshot.id, sources: [], ops: [{op: "replaceText", target: "b0", text: "AI text"}]})).rejects.toThrow(/Snapshot expired/);
    expect(e.mutations()).toBe(0);
    expect(e.texts()).toEqual(["First paragraph", "Unrelated paragraph"]);
  });
  it("accepts remaining cards only after binding them to the new owned-transaction snapshot", async () => {
    const e = editor(), first = await e.core.snapshot();
    await e.core.apply({v: 1, snapshot: first.id, sources: [], ops: [{op: "replaceText", target: "b0", text: "First accepted"}]});
    await expect(e.core.apply({v: 1, snapshot: first.id, sources: [], ops: [{op: "replaceText", target: "b1", text: "Second accepted"}]})).rejects.toThrow(/Snapshot expired|Stale snapshot/);
    const rebound = await e.core.snapshot();
    expect(rebound.revision).not.toBe(first.revision);
    await e.core.apply({v: 1, snapshot: rebound.id, sources: [], ops: [{op: "replaceText", target: "b1", text: "Second accepted"}]});
    expect(e.mutations()).toBe(2);
    expect(e.texts()).toEqual(["First accepted", "Second accepted"]);
  });
});
it("always selects App in a Tauri runtime even with the qualification query and test opt-in", () => {
  for (const dev of [true, false]) for (const optIn of [undefined, "1"]) {
    expect(qualificationEnabled("?mode=qualification", true, dev, optIn)).toBe(false);
  }
  expect(qualificationEnabled("?mode=qualification", false, false)).toBe(false);
  expect(qualificationEnabled("?mode=qualification", false, true)).toBe(true);
  expect(qualificationEnabled("?mode=qualification", false, false, "1")).toBe(true);
});

describe("Ctrl+mousewheel document zoom", () => {
  it("steps cleanly in 10% increments on discrete wheel ticks and snaps off-grid fit-width values", () => {
    expect(computeNextZoom(100, -100, 0)).toBe(110);
    expect(computeNextZoom(100, 100, 0)).toBe(90);
    expect(computeNextZoom(93, -100, 0)).toBe(100);
    expect(computeNextZoom(93, 100, 0)).toBe(90);
    expect(computeNextZoom(100, -3, 1)).toBe(110);
  });
  it("scales smoothly for fine trackpad pinch deltas and clamps to min/max bounds", () => {
    expect(computeNextZoom(100, -10, 0)).toBe(104);
    expect(computeNextZoom(100, 10, 0)).toBe(96);
    expect(computeNextZoom(MAX_EDITOR_ZOOM, -120, 0)).toBe(MAX_EDITOR_ZOOM);
    expect(computeNextZoom(MIN_EDITOR_ZOOM, 120, 0)).toBe(MIN_EDITOR_ZOOM);
    expect(computeNextZoom(100, 0, 0)).toBe(100);
  });
});
