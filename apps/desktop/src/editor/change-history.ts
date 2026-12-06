import type { BrowserDocumentApi } from "superdoc/ui";
import type { AppliedEdit, BlockRemap, HistoryBlock, HistoryTurn, SessionDecision, SessionHistory } from "../api/types";

export interface HistoryRow {
  id: string;
  turn: HistoryTurn;
  edit: AppliedEdit;
  undone: boolean;
}
export function documentHistory(history: SessionHistory, pending: SessionDecision[] = []) {
  const turns = new Map(history.turns.map((turn) => [turn.requestId, turn]));
  const decisions = [...history.decisions];
  const saved = new Set(decisions.map((decision) => decision.eventId));
  decisions.push(...pending.filter((decision) => !saved.has(decision.eventId)));
  const rows: HistoryRow[] = [];
  const remaps: BlockRemap[] = [];
  for (const decision of decisions) {
    const turn = turns.get(decision.requestId);
    if (!turn || !["edit", "formatting", "autocomplete"].includes(turn.action)) continue;
    if (decision.outcome === "accepted") {
      rows.push(...(decision.edits ?? []).filter(isDocumentChange).map((edit) => ({ id: edit.id, turn, edit, undone: false })));
    } else if (decision.outcome === "undone") {
      for (const row of rows) {
        if (row.turn.requestId !== decision.requestId) continue;
        if (decision.undoneEditIds?.length
          ? decision.undoneEditIds.includes(row.id)
          : !decision.targets.length || decision.targets.includes(row.edit.target)) row.undone = true;
      }
      remaps.push(...decision.remaps ?? []);
    }
  }
  return { rows: rows.reverse(), remaps };
}

export function isDocumentChange(edit: AppliedEdit): boolean {
  if (!edit.after.length) return false;
  if (edit.continuation) return edit.continuation.suffix.length > 0;
  return !edit.before || edit.after.length !== 1 || !!edit.reviews?.length
    || semanticNode(edit.before.node) !== semanticNode(edit.after[0].node);
}

// Structural restoration assigns fresh paragraph identities. They are addresses,
// not content, so exclude them when comparing an edit with its restored baseline.
export function semanticNode(node: unknown): string {
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "id" && key !== "paragraphIds")
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, normalize(child)]));
  }
  return JSON.stringify(normalize(node));
}
export function resolveBlockId(id: string, remaps: BlockRemap[]): string {
  const aliases = new Map(remaps.map(({ from, to }) => [from, to]));
  const seen = new Set<string>();
  while (aliases.has(id) && !seen.has(id)) { seen.add(id); id = aliases.get(id)!; }
  return id;
}
type BlockType = HistoryBlock["nodeType"];
function address(block: Pick<HistoryBlock, "nodeId" | "nodeType">) {
  return { kind: "block" as const, nodeId: block.nodeId, nodeType: block.nodeType };
}
function blockIds(node: unknown, nodeId: string): Set<string> {
  const owned = new Set([nodeId]);
  const visit = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if ("paragraphIds" in value) {
      const ids = value.paragraphIds as { paraId?: string };
      if (ids.paraId) owned.add(ids.paraId);
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(node);
  return owned;
}
async function revisionIds(doc: BrowserDocumentApi, node: unknown, nodeId: string): Promise<string[]> {
  const changes = await doc.trackChanges.list({ limit: 500 });
  if (changes.total > changes.items.length) throw new Error("history.reviewLimit");
  const owned = blockIds(node, nodeId);
  const ids: string[] = [];
  for (const change of changes.items) {
    const info = change.target ? change : await doc.trackChanges.get({ id: change.id });
    const target = info.target;
    const blocks = target && "segments" in target && target.segments?.length
      ? target.segments.map((segment) => segment.blockId)
      : info.navigationTarget?.kind === "block" ? [info.navigationTarget.blockId] : undefined;
    if (!blocks) throw new Error("history.reviewLimit");
    if (blocks.some((id) => owned.has(id))) ids.push(change.id);
  }
  return ids.sort();
}
export async function captureReviewState(doc: BrowserDocumentApi, existing = new Set<string>()) {
  const changes = await doc.trackChanges.list({ limit: 500 });
  if (changes.total > changes.items.length) throw new Error("history.reviewLimit");
  return Promise.all(changes.items.filter((change) => !existing.has(change.id)).map(async (change) => ({
    id: change.id, state: semanticNode(await doc.trackChanges.get({ id: change.id })),
  })));
}
export async function readHistoryBlock(doc: BrowserDocumentApi, nodeId: string): Promise<HistoryBlock> {
  const result = await doc.blocks.list({ nodeIds: [nodeId], includeText: true, limit: 1 });
  const block = result.blocks.find((block) => block.nodeId === nodeId);
  if (!block || !["paragraph", "heading", "listItem", "table"].includes(block.nodeType)) throw new Error("history.missing");
  const node = (await doc.getNode({ kind: "block", nodeType: block.nodeType, nodeId })).node;
  return { nodeId, revisions: await revisionIds(doc, node, nodeId), nodeType: block.nodeType as BlockType, text: block.text ?? block.textPreview ?? "", node };
}
export async function inspectUndo(doc: BrowserDocumentApi, edit: AppliedEdit, remaps: BlockRemap[]): Promise<string | undefined> {
  try {
    for (const review of edit.reviews ?? []) {
      try { if (semanticNode(await doc.trackChanges.get({ id: review.id })) !== review.state) return "history.conflict"; }
      catch { return "history.conflict"; }
    }
    const owned = new Set<string>();
    for (const after of edit.after) {
      const current = await readHistoryBlock(doc, resolveBlockId(after.nodeId, remaps));
      for (const id of blockIds(current.node, current.nodeId)) owned.add(id);
      if (semanticNode(current.node) !== semanticNode(after.node) || JSON.stringify(current.revisions ?? []) !== JSON.stringify(after.revisions ?? [])) {
        if (edit.before && semanticNode(current.node) === semanticNode(edit.before.node) && JSON.stringify(current.revisions ?? []) === JSON.stringify(edit.before.revisions ?? [])) {
          return "history.missing";
        }
        if (edit.continuation) {
          const expectedBefore = after.text.slice(0, edit.continuation.offset) + after.text.slice(edit.continuation.offset + edit.continuation.suffix.length);
          if (current.text === expectedBefore) return "history.missing";
        }
        return "history.conflict";
      }
    }
    if (edit.before) {
      const beforeId = resolveBlockId(edit.before.nodeId, remaps);
      for (const id of blockIds(edit.before.node, beforeId)) owned.add(id);
      const allowed = new Set([...(edit.reviews ?? []).map((review) => review.id), ...(edit.before.revisions ?? [])]);
      if ((await revisionIds(doc, edit.before.node, beforeId)).some((id) => !allowed.has(id))) return "history.conflict";
    }
    const comments = await doc.comments.list({ includeResolved: true, limit: 500 });
    if (comments.total > comments.items.length) return "history.reviewLimit";
    if (comments.items.some((comment) => !comment.target?.segments.length || comment.target.segments.some((segment) => owned.has(segment.blockId)))) return "history.commented";
    return undefined;
  } catch (error) {
    if (error instanceof Error && error.message === "history.missing") return "history.missing";
    throw error;
  }
}
function receipt<T extends { success: boolean; failure?: unknown }>(result: T): T & { success: true } {
  if (!result.success) throw new Error(`The editor refused undo: ${JSON.stringify(result.failure)}`);
  return result as T & { success: true };
}
export class UndoRecoveryError extends Error {}

/** Reverse one owned change. Preconditions and rollback protect all later work. */
export async function undoAppliedEdit(doc: BrowserDocumentApi, edit: AppliedEdit, remaps: BlockRemap[]): Promise<BlockRemap[]> {
  const baseline = (await doc.blocks.list({ limit: 1 })).revision;
  const conflict = await inspectUndo(doc, edit, remaps);
  if (conflict) throw new Error(conflict);
  if ((await doc.blocks.list({ limit: 1 })).revision !== baseline) throw new Error("history.conflict");
  const current = await Promise.all(edit.after.map((block) => readHistoryBlock(doc, resolveBlockId(block.nodeId, remaps))));
  let revision = baseline;
  let group: Awaited<ReturnType<BrowserDocumentApi["history"]["beginGroup"]>> | undefined;
  let attempted = false;
  const mapped: BlockRemap[] = [];
  try {
    group = await doc.history.beginGroup();
    if ((await doc.blocks.list({ limit: 1 })).revision !== baseline) throw new Error("history.conflict");
    const revisions = (edit.reviews ?? []).map((review) => review.id);
    if (revisions.length && !edit.continuation) {
      attempted = true;
      receipt(await doc.trackChanges.decide({ decision: "reject", target: { kind: "ids", ids: revisions } }, { expectedRevision: revision }));
      if (edit.before) {
        const restored = await readHistoryBlock(doc, resolveBlockId(edit.before.nodeId, remaps));
        if (semanticNode(restored.node) !== semanticNode(edit.before.node) || restored.revisions?.length) throw new Error("The rejected revisions did not restore the saved paragraph.");
      } else {
        const remaining = await doc.blocks.list({ nodeIds: current.map((block) => block.nodeId), limit: 128 });
        if (remaining.blocks.length) throw new Error("The rejected insertion is still present.");
      }
    } else if (edit.continuation) {
      const { offset, suffix } = edit.continuation;
      if (current[0].text.slice(offset, offset + suffix.length) !== suffix) throw new Error("history.conflict");
      attempted = true;
      receipt(await doc.delete({ target: { kind: "selection", start: { kind: "text", blockId: current[0].nodeId, offset }, end: { kind: "text", blockId: current[0].nodeId, offset: offset + suffix.length } }, behavior: "exact" }, { changeMode: "direct", expectedRevision: revision }));
    } else {
      if (edit.before) {
        type Content = Extract<Awaited<ReturnType<BrowserDocumentApi["getNode"]>>["node"], {kind: "paragraph" | "heading" | "list" | "table"}>;
        let restoreTarget = address(current[0]);
        if (current[0].nodeType === "table") {
          // The rich-write adapter cannot replace tables. The create API can
          // place a paragraph before one without touching its neighbours.
          receipt(await doc.create.paragraph({ at: { kind: "before", target: restoreTarget } }, { changeMode: "direct", expectedRevision: revision, dryRun: true }));
          attempted = true;
          const created = receipt(await doc.create.paragraph({ at: { kind: "before", target: restoreTarget } }, { changeMode: "direct", expectedRevision: revision }));
          restoreTarget = { kind: "block", nodeId: created.paragraph.nodeId, nodeType: "paragraph" };
          revision = (await doc.blocks.list({ limit: 1 })).revision;
        }
        const restore = (dryRun: boolean) => current[0].nodeType === "table"
          ? doc.insert({ target: restoreTarget, placement: "before", content: edit.before!.node as Content }, { changeMode: "direct", expectedRevision: revision, dryRun })
          : doc.replace({ target: restoreTarget, content: edit.before!.node as Content }, { changeMode: "direct", expectedRevision: revision, dryRun });
        receipt(await restore(true));
        attempted = true;
        const restored = receipt(await restore(false));
        const block = restored.effects?.insertedBlocks?.[0]?.target;
        if (!block) throw new Error("The editor did not identify the restored paragraph.");
        const state = await readHistoryBlock(doc, block.nodeId);
        if (semanticNode(state.node) !== semanticNode(edit.before.node)) throw new Error("The restored paragraph did not match the saved edit.");
        for (const from of new Set([edit.before.nodeId, resolveBlockId(edit.before.nodeId, remaps)])) {
          if (block.nodeId !== from) mapped.push({ from, to: block.nodeId });
        }
        revision = (await doc.blocks.list({ limit: 1 })).revision;
        if (current[0].nodeType === "table") {
          receipt(await doc.blocks.delete({ target: restoreTarget }, { changeMode: "direct", expectedRevision: revision }));
          revision = (await doc.blocks.list({ limit: 1 })).revision;
        }
      }
      for (const block of current.slice(edit.before && current[0].nodeType !== "table" ? 1 : 0).reverse()) {
        attempted = true;
        receipt(await doc.blocks.delete({ target: address(block) }, { changeMode: "direct", expectedRevision: revision }));
        revision = (await doc.blocks.list({ limit: 1 })).revision;
      }
    }
    await doc.history.endGroup(group);
    group = undefined;
    return mapped;
  } catch (error) {
    if (group) {
      try { await doc.history.endGroup(group); }
      catch { throw new UndoRecoveryError("Undo could not close its transaction. Reopen the saved checkpoint before saving."); }
    }
    if (attempted) {
      try {
        if ((await doc.blocks.list({ limit: 1 })).revision !== baseline) {
          await doc.history.undo();
        }
        for (const block of current) {
          const restored = await readHistoryBlock(doc, block.nodeId);
          if (semanticNode(restored.node) !== semanticNode(block.node) || JSON.stringify(restored.revisions) !== JSON.stringify(block.revisions)) throw new Error("Undo rollback mismatch");
        }
      } catch { throw new UndoRecoveryError("Undo could not restore its baseline. Reopen the saved checkpoint before saving."); }
    }
    throw error;
  }
}

export function validateHistorySize(edit: AppliedEdit) {
  if (new TextEncoder().encode(JSON.stringify(edit)).length > 2 * 1024 * 1024) throw new Error("This edit exceeds the recoverable history limit. Choose a smaller paragraph.");
}
