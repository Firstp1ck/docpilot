import { describe, expect, it } from "vitest";
import { documentHistory, inspectUndo, isDocumentChange, resolveBlockId, semanticNode } from "../../apps/desktop/src/editor/change-history";
import type { BrowserDocumentApi } from "superdoc/ui";
import type { AppliedEdit, SessionHistory } from "../../apps/desktop/src/api/types";
const edit: AppliedEdit = {
  id: "edit-a", target: "b0", createdAt: 1000, operations: ["replaceText"], before: null,
  after: [{ nodeId: "p0", nodeType: "paragraph", text: "After", node: { kind: "paragraph", text: "After" } }],
};
describe("applied document history", () => {
  it("shows confirmed applied cards only, merges queued decisions once and marks only the selected edit undone", () => {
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
      { id: "edit-b", undone: false }, { id: "edit-a", undone: true },
    ]);
  });
  it("restores an undone row on redo, keeps its anchor only while undone and collects both remaps", () => {
    const history: SessionHistory = {
      turns: [{ requestId: "r0", provider: "codex", instruction: "Insert", action: "edit" }],
      decisions: [
        { eventId: "accept", requestId: "r0", outcome: "accepted", targets: ["b0"], edits: [edit] },
        { eventId: "undo", requestId: "r0", outcome: "undone", targets: ["b0"], undoneEditIds: ["edit-a"], anchors: [{ editId: "edit-a", blockId: "p9" }], remaps: [{ from: "p0", to: "p1" }] },
      ],
    };
    const undone = documentHistory(history);
    expect(undone.rows[0]).toMatchObject({ undone: true, anchor: "p9" });
    const rewritten = { ...edit, id: "edit-a2", after: [{ ...edit.after[0], nodeId: "p2" }] };
    const redo = { eventId: "redo", requestId: "r0", outcome: "redone" as const, targets: ["b0"], redoneEditIds: ["edit-a"], edits: [rewritten], remaps: [{ from: "p1", to: "p2" }] };
    const redone = documentHistory(history, [redo]);
    expect(redone.rows[0]).toMatchObject({ id: "edit-a", undone: false, anchor: undefined, edit: rewritten });
    const undoAgain = { eventId: "undo-2", requestId: "r0", outcome: "undone" as const, targets: ["b0"], undoneEditIds: ["edit-a2"] };
    expect(documentHistory(history, [redo, undoAgain]).rows[0]).toMatchObject({ id: "edit-a", undone: true });
    expect(resolveBlockId("p0", redone.remaps)).toBe("p2");
    const otherTurn = documentHistory(history, [{ ...redo, requestId: "r1" }]);
    expect(otherTurn.rows[0].undone).toBe(true);
  });
  it("excludes explanations, unaccepted previews, legacy decisions and operations that changed nothing", () => {
    const unchanged = { ...edit, before: edit.after[0] };
    const history: SessionHistory = {
      turns: [
        { requestId: "explain", provider: "codex", instruction: "Explain this", action: "chat" },
        { requestId: "edit", provider: "codex", instruction: "Clarify this", action: "edit" },
        { requestId: "preview", provider: "codex", instruction: "Preview only", action: "edit" },
      ],
      decisions: [
        { eventId: "explanation", requestId: "explain", outcome: "accepted", targets: [], edits: [edit] },
        { eventId: "legacy", requestId: "edit", outcome: "accepted", targets: ["b0"] },
        { eventId: "unchanged", requestId: "edit", outcome: "accepted", targets: ["b0"], edits: [unchanged] },
        { eventId: "rejected", requestId: "preview", outcome: "rejected", targets: ["b0"] },
      ],
    };
    expect(documentHistory(history).rows).toEqual([]);
    expect(isDocumentChange(unchanged)).toBe(false);
    expect(isDocumentChange({ ...unchanged, reviews: [{id: "revision", state: "created revision"}] })).toBe(true);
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
  it("reports missing rather than conflict when the loaded working copy is still at the before state", async () => {
    const beforeNode = { kind: "paragraph", text: "Original text." };
    const afterNode = { kind: "paragraph", text: "Original text. Added sentence." };
    const doc = {
      blocks: { list: async () => ({ blocks: [{ nodeId: "p0", nodeType: "paragraph", text: "Original text." }], revision: "1" }) },
      getNode: async () => ({ node: beforeNode }),
      trackChanges: { list: async () => ({ total: 0, items: [] }) },
      comments: { list: async () => ({ total: 0, items: [] }) },
    } as unknown as BrowserDocumentApi;
    const continuationEdit: AppliedEdit = {
      id: "cont-1",
      target: "p0",
      createdAt: 1000,
      operations: ["autocomplete"],
      before: null,
      after: [{ nodeId: "p0", nodeType: "paragraph", text: "Original text. Added sentence.", node: afterNode }],
      continuation: { offset: 14, suffix: " Added sentence." },
    };
    const replacementEdit: AppliedEdit = {
      id: "rep-1",
      target: "p0",
      createdAt: 1000,
      operations: ["replaceText"],
      before: { nodeId: "p0", nodeType: "paragraph", text: "Original text.", node: beforeNode },
      after: [{ nodeId: "p0", nodeType: "paragraph", text: "Original text. Added sentence.", node: afterNode }],
    };
    expect(await inspectUndo(doc, continuationEdit, [])).toBe("history.missing");
    expect(await inspectUndo(doc, replacementEdit, [])).toBe("history.missing");
  });
});
