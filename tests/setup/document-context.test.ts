import { describe, expect, it, vi } from "vitest";
import type { BrowserDocumentApi } from "superdoc/ui";
import type { SuperDoc } from "superdoc";
import { captureDocumentContext } from "../../apps/desktop/src/editor/DocumentContext";
import { AutocompleteController } from "../../apps/desktop/src/editor/AutocompleteController";

function fixture() {
  let revision = "r1";
  let body = "Introduction\n\n| Quantity | Unit |\n| --- | --- |\n| 42 | mL |\n\nFinal paragraph 250";
  const doc = {
    blocks: { list: vi.fn(async () => ({ revision, blocks: [{ text: "Local paragraph" }] })) },
    projectMarkdown: vi.fn(async (input: { in?: { storyType: string; refId?: string } }) => ({
      content: input.in?.refId === "h" ? "Company header"
        : input.in?.refId === "f" ? "Confidential footer"
        : input.in?.storyType === "footnote" ? "Footnote details"
        : input.in?.storyType === "endnote" ? "Endnote details"
        : body,
      evaluatedRevision: revision,
      status: "success",
      diagnostics: [],
    })),
    headerFooters: { parts: { list: async () => ({ total: 2, items: [{ kind: "header", refId: "h" }, { kind: "footer", refId: "f" }] }) } },
    footnotes: { list: async () => ({ total: 2, items: [{ type: "footnote", noteId: "n1" }, { type: "endnote", noteId: "n2" }] }) },
    comments: { list: async () => ({ total: 1, items: [{ id: "c", text: "Check this unit" }] }) },
    selection: { current: async () => ({ empty: true, selectionTarget: {
      kind: "selection", start: { kind: "text", blockId: "b", offset: 5 }, end: { kind: "text", blockId: "b", offset: 5 },
    } }) },
  };
  return {
    doc, api: doc as unknown as BrowserDocumentApi,
    editElsewhere: () => { body = body.replace("42", "73"); revision = "r2"; },
  };
}

describe("complete live document context", () => {
  it("includes distant paragraphs, table cells, headers, footers, notes and comments", async () => {
    const f = fixture();
    const context = await captureDocumentContext(f.api);
    expect(context.stories.map(({ kind, content }) => [kind, content])).toEqual([
      ["body", expect.stringContaining("Final paragraph 250")],
      ["header", "Company header"], ["footer", "Confidential footer"],
      ["footnote", "Footnote details"], ["endnote", "Endnote details"],
    ]);
    expect(context.stories[0].content).toContain("| 42 | mL |");
    expect(context.comments).toEqual([{ id: "c", text: "Check this unit" }]);
    expect(f.doc.projectMarkdown).toHaveBeenCalledWith({ reviewMode: "redline", includeTextboxes: true });
  });
  it("reuses a revision but refreshes after an unsaved distant edit", async () => {
    const f = fixture();
    const first = await captureDocumentContext(f.api);
    expect(await captureDocumentContext(f.api)).toBe(first);
    f.editElsewhere();
    const next = await captureDocumentContext(f.api);
    expect(next.revision).toBe("r2");
    expect(next.stories[0].content).toContain("| 73 | mL |");
    expect(next).not.toBe(first);
  });
  it("reads every discovery page instead of omitting later comments", async () => {
    const f = fixture();
    const comments = Array.from({ length: 205 }, (_, i) => ({ id: `c${i}`, text: `Comment ${i}` }));
    Object.assign(f.doc.comments, { list: async ({ offset, limit }: { offset: number; limit: number }) => ({ total: comments.length, items: comments.slice(offset, offset + limit) }) });
    expect((await captureDocumentContext(f.api)).comments).toEqual(comments);
  });
  it("rejects incomplete discovery rather than sending the available prefix", async () => {
    const f = fixture();
    Object.assign(f.doc.comments, { list: async () => ({ total: 2, items: [] }) });
    await expect(captureDocumentContext(f.api)).rejects.toThrow(/complete document context/);
  });
  it("rejects a revision change during capture", async () => {
    const f = fixture();
    const read = f.doc.projectMarkdown.getMockImplementation()!;
    f.doc.projectMarkdown.mockImplementationOnce(async (input) => {
      const result = await read(input);
      f.editElsewhere();
      return result;
    });
    await expect(captureDocumentContext(f.api)).rejects.toThrow(/document changed/);
  });
  it("rejects a projection that reports omitted source content", async () => {
    const f = fixture();
    f.doc.projectMarkdown.mockResolvedValueOnce({ content: "Prefix", evaluatedRevision: "r1", status: "warning", diagnostics: [{ code: "projection-source-coverage-incomplete" }] } as never);
    await expect(captureDocumentContext(f.api)).rejects.toThrow(/complete document context/);
  });
  it("keeps lossy-formatting diagnostics out of the context sent to the model", async () => {
    const f = fixture();
    const warning = { code: "projection-downgraded-construct", severity: "warning", message: "Unsupported direct visual formatting was omitted from the semantic projection." };
    f.doc.projectMarkdown.mockResolvedValueOnce({ content: "Body", evaluatedRevision: "r1", status: "warning", diagnostics: [warning] } as never);
    const context = await captureDocumentContext(f.api);
    expect(context.stories[0]).toEqual({ kind: "body", id: undefined, content: "Body" });
    expect(JSON.stringify(context)).not.toContain("projection-downgraded-construct");
  });
  it("invalidates continuation context after a distant edit with the same caret and local text", async () => {
    const f = fixture();
    const instance = { activeEditor: { doc: f.api }, ui: { selection: { getSnapshot: () => ({ activeCommentIds: [], activeChangeIds: [] }) } } } as unknown as SuperDoc;
    const controller = new AutocompleteController(instance, "doc", "skill", async () => " suffix", () => {});
    const first = await controller.capture();
    f.editElsewhere();
    const next = await controller.capture();
    expect(next?.preceding).toBe(first?.preceding);
    expect(next?.following).toBe(first?.following);
    expect(next?.target).toEqual(first?.target);
    expect(next?.fullDocument.stories[0].content).toContain("| 73 | mL |");
    expect(next).not.toEqual(first);
  });
});
