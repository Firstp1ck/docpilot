import { describe, expect, it } from "vitest";
import { documentHistory, resolveBlockId, semanticNode } from "../../apps/desktop/src/editor/change-history";
import type { AppliedEdit, SessionHistory } from "../../apps/desktop/src/api/types";
const edit: AppliedEdit = {
  id: "edit-a", target: "b0", createdAt: 1000, operations: ["replaceText"], before: null,
  after: [{ nodeId: "p0", nodeType: "paragraph", text: "After", node: { kind: "paragraph", text: "After" } }],
};
describe("applied document history", () => {
  it("shows applied cards and legacy acceptance, merges queued decisions once and marks only the selected edit undone", () => {
    const history: SessionHistory = {
      turns: [{ requestId: "r0", provider: "codex", instruction: "Edit both", action: "edit" }],
      decisions: [
        { eventId: "rejected", requestId: "r0", outcome: "rejected", targets: [] },
        { eventId: "legacy", requestId: "r0", outcome: "accepted", targets: ["b2"] },
        { eventId: "accept", requestId: "r0", outcome: "accepted", targets: ["b0", "b1"], edits: [edit, { ...edit, id: "edit-b", target: "b1" }] },
      ],
    };
    const undo = { eventId: "undo", requestId: "r0", outcome: "undone" as const, targets: ["b0"], undoneEditIds: ["edit-a"] };
    const rows = documentHistory(history, [history.decisions[2], undo]).rows;
    expect(rows.map(({ id, undone }) => ({ id, undone }))).toEqual([
      { id: "edit-b", undone: false }, { id: "edit-a", undone: true }, { id: "legacy", undone: false },
    ]);
  });
  it("follows fresh identities after multiple reversals and repeat undo from an older checkpoint", () => {
    const aliases = [{ from: "p0", to: "p1" }, { from: "p0", to: "p2" }, { from: "p1", to: "p2" }, { from: "p2", to: "p3" }];
    expect(resolveBlockId("p0", aliases)).toBe("p3");
    expect(resolveBlockId("p1", aliases)).toBe("p3");
    expect(resolveBlockId("unrelated", aliases)).toBe("unrelated");
  });
  it("ignores regenerated addresses while retaining content, formatting and order", () => {
    const paragraph = { kind: "paragraph", paragraphIds: { paraId: "old" }, paragraph: { styleRef: "Normal", inlines: [{ kind: "run", run: { text: "Keep" } }] } };
    expect(semanticNode(paragraph)).toBe(semanticNode({ ...paragraph, paragraphIds: { paraId: "new" } }));
    expect(semanticNode(paragraph)).not.toBe(semanticNode({ ...paragraph, paragraph: { ...paragraph.paragraph, styleRef: "Heading1" } }));
  });
});
