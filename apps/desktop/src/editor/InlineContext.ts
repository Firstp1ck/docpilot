import type { SuperDoc } from "superdoc";
import type { SelectionTarget } from "superdoc/ui";
import type { EditorSnapshot } from "./EditorCore";
export interface InlineContext {
  target: SelectionTarget;
  revision: string;
  ids: string[];
  excerpt: string;
  collapsed: boolean;
  coverage?: { covered: number; total: number };
}
/** Capture logical text addresses before application controls move browser focus. */
export async function captureInline(
  instance: SuperDoc,
): Promise<InlineContext> {
  const doc = instance.activeEditor?.doc;
  if (!doc) throw new Error("The document is not ready.");
  const selection = await doc.selection.current({ includeText: true });
  const target = selection.selectionTarget;
  if (
    !target ||
    target.start.kind !== "text" ||
    target.end.kind !== "text" ||
    selection.tableSelection
  )
    throw new Error(
      "Choose ordinary body text, or explicitly choose Document (bounded).",
    );
  const startId = target.start.blockId,
    endId = target.end.blockId;
  const blocks = await doc.blocks.list({ limit: 128 });
  const a = blocks.blocks.findIndex((b) => b.nodeId === startId);
  const b = blocks.blocks.findIndex((b) => b.nodeId === endId);
  if (a < 0 || b < 0)
    throw new Error(
      "This selection is outside the inspected body blocks. Choose Document (bounded) or another paragraph.",
    );
  return {
    target,
    revision: blocks.revision,
    ids: blocks.blocks
      .slice(Math.min(a, b), Math.max(a, b) + 1)
      .map((b) => b.nodeId),
    excerpt: selection.empty ? "" : (selection.text ?? ""),
    collapsed: selection.empty,
    coverage: { covered: blocks.blocks.length, total: blocks.total },
  };
}
export function scopeTargets(
  snapshot: EditorSnapshot,
  context: InlineContext | undefined,
  documentScope: boolean,
  formatting: boolean,
) {
  if (!documentScope && (!context || context.revision !== snapshot.revision))
    throw new Error("Choose a fresh body paragraph or Document (bounded).");
  const targets = documentScope
    ? snapshot.targets
    : snapshot.targets.filter((t) => context!.ids.includes(t.nativeId));
  if (
    !targets.length ||
    (!documentScope && targets.length !== context!.ids.length)
  )
    throw new Error(
      "This selection contains unsupported body blocks. Choose another scope.",
    );
  return targets.map((t) => ({
    ...t,
    allowed: formatting
      ? t.allowed.filter((op) => op === "setParagraphStyle" || op === "setList")
      : [...t.allowed],
  }));
}
