import type { BrowserDocumentApi } from "superdoc/ui";
import type { AppliedEdit, BlockRemap, EditAnchor, HistoryBlock, HistoryTurn, SessionDecision, SessionHistory } from "../api/types";

export interface HistoryRow {
  id: string;
  turn: HistoryTurn;
  edit: AppliedEdit;
  undone: boolean;
  /** The block an undone insertion followed, recorded when it was undone. */
  anchor?: string;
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
          ? decision.undoneEditIds.includes(row.edit.id)
          : !decision.targets.length || decision.targets.includes(row.edit.target)) {
          row.undone = true;
          row.anchor = decision.anchors?.find((anchor) => anchor.editId === row.id)?.blockId;
        }
      }
      remaps.push(...decision.remaps ?? []);
    } else if (decision.outcome === "redone") {
      for (const row of rows) {
        const index = row.turn.requestId === decision.requestId ? decision.redoneEditIds?.indexOf(row.edit.id) ?? -1 : -1;
        if (index < 0) continue;
        // A redo records the edit as it was written again; the row keeps its
        // original identity so the list stays stable.
        row.edit = decision.edits?.[index] ?? row.edit;
        row.undone = false;
        row.anchor = undefined;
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
  if (!result.success) throw new Error(`The editor refused the change: ${JSON.stringify(result.failure)}`);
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

type BlockContent = Extract<Awaited<ReturnType<BrowserDocumentApi["getNode"]>>["node"], { kind: "paragraph" | "heading" | "list" | "table" }>;

// SuperDoc reads tables without a width for auto-sized columns, but refuses
// those zero shares when the same node is written back. Dropping the column
// list lets it derive the grid again, as it did when the table was created.
function writableContent(node: unknown): BlockContent {
  const content = node as BlockContent;
  if (content.kind !== "table") return content;
  const columns = (content.table as { columns?: { width?: unknown }[] }).columns;
  if (!columns?.some((column) => typeof column.width !== "number" || !(column.width > 0) || !Number.isFinite(column.width))) return content;
  const { columns: _ignored, ...table } = content.table as { columns?: unknown };
  return { ...content, table } as BlockContent;
}

/** The block an insertion follows, read before undo removes it, so a redo can put it back. */
export async function insertionAnchor(doc: BrowserDocumentApi, edit: AppliedEdit, remaps: BlockRemap[]): Promise<EditAnchor | undefined> {
  if (edit.before || edit.continuation) return undefined;
  const listed = await doc.blocks.list({ nodeIds: edit.after.map((block) => resolveBlockId(block.nodeId, remaps)), limit: 128 });
  if (!listed.blocks.length) return undefined;
  const first = Math.min(...listed.blocks.map((block) => block.ordinal));
  if (first === 0) return undefined;
  const previous = (await doc.blocks.list({ offset: first - 1, limit: 1 })).blocks[0];
  return previous ? { editId: edit.id, blockId: previous.nodeId } : undefined;
}

/** Why an undone edit cannot be applied again, or `undefined` when it can. */
export async function inspectRedo(doc: BrowserDocumentApi, edit: AppliedEdit, anchor: string | undefined, remaps: BlockRemap[]): Promise<string | undefined> {
  // A continuation is plain text and can be typed again as a tracked
  // insertion. A tracked rewrite cannot be rebuilt from its saved snapshot,
  // and writing it directly would silently turn a suggestion into accepted text.
  if (!edit.continuation && (edit.reviews?.length || edit.before?.revisions?.length || edit.after.some((block) => block.revisions?.length))) return "history.redoTracked";
  try {
    const owned = new Set<string>();
    if (edit.continuation) {
      const { offset, suffix } = edit.continuation;
      const current = await readHistoryBlock(doc, resolveBlockId(edit.after[0].nodeId, remaps));
      const expected = edit.after[0].text.slice(0, offset) + edit.after[0].text.slice(offset + suffix.length);
      if (current.text !== expected) return "history.redoConflict";
      for (const id of blockIds(current.node, current.nodeId)) owned.add(id);
    } else if (edit.before) {
      const current = await readHistoryBlock(doc, resolveBlockId(edit.before.nodeId, remaps));
      if (semanticNode(current.node) !== semanticNode(edit.before.node) || current.revisions?.length) return "history.redoConflict";
      for (const id of blockIds(current.node, current.nodeId)) owned.add(id);
    } else {
      if (!anchor) return "history.redoMissing";
      const listed = await doc.blocks.list({ nodeIds: [resolveBlockId(anchor, remaps)], limit: 1 });
      if (!listed.blocks.length) return "history.redoMissing";
      const present = await doc.blocks.list({ nodeIds: edit.after.map((block) => resolveBlockId(block.nodeId, remaps)), limit: 128 });
      if (present.blocks.length) return "history.redoConflict";
    }
    const comments = await doc.comments.list({ includeResolved: true, limit: 500 });
    if (comments.total > comments.items.length) return "history.reviewLimit";
    if (owned.size && comments.items.some((comment) => !comment.target?.segments.length || comment.target.segments.some((segment) => owned.has(segment.blockId)))) return "history.redoCommented";
    return undefined;
  } catch (error) {
    if (error instanceof Error && error.message === "history.missing") return "history.redoMissing";
    throw error;
  }
}

export interface RowAvailability {
  /** The action this row offers: undo an applied edit, or redo an undone one. */
  action: "undo" | "redo";
  /** Why that action is unavailable, if it is. */
  reason?: string;
}
export async function inspectHistoryRow(doc: BrowserDocumentApi, row: HistoryRow, remaps: BlockRemap[]): Promise<RowAvailability> {
  if (!row.undone) return { action: "undo", reason: await inspectUndo(doc, row.edit, remaps) };
  const reason = await inspectRedo(doc, row.edit, row.anchor, remaps);
  // The editor's own redo can bring an undone edit back. The row then offers
  // undo again instead of a redo that would conflict with itself.
  if (reason === "history.redoConflict" && !(await inspectUndo(doc, row.edit, remaps))) return { action: "undo" };
  return { action: "redo", reason };
}

function assertAcyclic(remaps: BlockRemap[]) {
  const aliases = new Map(remaps.map(({ from, to }) => [from, to]));
  for (const start of aliases.keys()) {
    const seen = new Set<string>();
    for (let id: string | undefined = start; id !== undefined; id = aliases.get(id)) {
      if (seen.has(id)) throw new Error("The editor reused a block identity, so the change history could not follow it.");
      seen.add(id);
    }
  }
}

/**
 * Apply an undone edit again. Preconditions and rollback mirror `undoAppliedEdit`.
 * Returns the edit as it now stands in the document, with fresh block ids and
 * revisions, so a later undo verifies against what redo actually wrote.
 */
export async function reapplyUndoneEdit(doc: BrowserDocumentApi, edit: AppliedEdit, anchor: string | undefined, remaps: BlockRemap[]): Promise<{ edit: AppliedEdit; remaps: BlockRemap[] }> {
  const baseline = (await doc.blocks.list({ limit: 1 })).revision;
  const conflict = await inspectRedo(doc, edit, anchor, remaps);
  if (conflict) throw new Error(conflict);
  const before = edit.before ? await readHistoryBlock(doc, resolveBlockId(edit.before.nodeId, remaps)) : undefined;
  let revision = baseline;
  let group: Awaited<ReturnType<BrowserDocumentApi["history"]["beginGroup"]>> | undefined;
  let attempted = false;
  const created: HistoryBlock[] = [];
  const mapped: BlockRemap[] = [];
  try {
    group = await doc.history.beginGroup();
    if ((await doc.blocks.list({ limit: 1 })).revision !== baseline) throw new Error("history.redoConflict");
    if (edit.continuation) {
      const { offset, suffix } = edit.continuation;
      const blockId = resolveBlockId(edit.after[0].nodeId, remaps);
      const current = await readHistoryBlock(doc, blockId);
      // Undo deletes the suffix outright, so a tracked continuation leaves one
      // revision fewer behind than it recorded.
      const tracked = (edit.after[0].revisions?.length ?? 0) > (current.revisions?.length ?? 0);
      const at = { kind: "text" as const, blockId, offset };
      attempted = true;
      receipt(await doc.insert({ target: { kind: "selection", start: at, end: at }, value: suffix }, { changeMode: tracked ? "tracked" : "direct", expectedRevision: revision }));
      const restored = await readHistoryBlock(doc, blockId);
      if (restored.text !== edit.after[0].text) throw new Error("The restored continuation did not match the saved edit.");
      created.push(restored);
    } else {
      // The proposal protocol allows one insertion per target and nothing else
      // beside it, so `after` lists result blocks in document order.
      const order = edit.after;
      let previous: { kind: "block"; nodeId: string; nodeType: BlockType };
      if (before) {
        previous = address(before);
      } else {
        const listed = await doc.blocks.list({ nodeIds: [resolveBlockId(anchor!, remaps)], limit: 1 });
        const block = listed.blocks[0];
        if (!block) throw new Error("history.redoMissing");
        previous = { kind: "block", nodeId: block.nodeId, nodeType: block.nodeType as BlockType };
      }
      for (const [index, block] of order.entries()) {
        // Replacing keeps list membership and numbering. Tables cannot be
        // replaced in place, so the result goes after them and they are removed.
        const replace = index === 0 && before && before.nodeType !== "table";
        const write = (dryRun: boolean) => replace
          ? doc.replace({ target: previous, content: writableContent(block.node) }, { changeMode: "direct", expectedRevision: revision, dryRun })
          : doc.insert({ target: previous, placement: "after", content: writableContent(block.node) }, { changeMode: "direct", expectedRevision: revision, dryRun });
        receipt(await write(true));
        attempted = true;
        const inserted = receipt(await write(false)).effects?.insertedBlocks?.[0]?.target;
        if (!inserted) throw new Error("The editor did not identify the restored content.");
        const state = await readHistoryBlock(doc, inserted.nodeId);
        if (semanticNode(state.node) !== semanticNode(block.node)) throw new Error("The restored content did not match the saved edit.");
        created.push(state);
        previous = address(state);
        revision = (await doc.blocks.list({ limit: 1 })).revision;
      }
      if (before?.nodeType === "table") {
        receipt(await doc.blocks.delete({ target: address(before) }, { changeMode: "direct", expectedRevision: revision }));
      }
      const push = (from: string, to: string) => {
        if (from !== to && !mapped.some((remap) => remap.from === from)) mapped.push({ from, to });
      };
      for (const [index, block] of order.entries()) {
        push(block.nodeId, created[index].nodeId);
        push(resolveBlockId(block.nodeId, remaps), created[index].nodeId);
      }
      if (before) push(before.nodeId, created[0].nodeId);
      assertAcyclic([...remaps, ...mapped]);
    }
    const { reviews: _reviews, ...rest } = edit;
    const reapplied: AppliedEdit = { ...rest, id: crypto.randomUUID(), before: edit.continuation ? null : before ?? null, after: created };
    validateHistorySize(reapplied);
    await doc.history.endGroup(group);
    group = undefined;
    return { edit: reapplied, remaps: mapped };
  } catch (error) {
    if (group) {
      try { await doc.history.endGroup(group); }
      catch { throw new UndoRecoveryError("Redo could not close its transaction. Reopen the saved checkpoint before saving."); }
    }
    if (attempted) {
      try {
        if ((await doc.blocks.list({ limit: 1 })).revision !== baseline) await doc.history.undo();
        if ((await inspectRedo(doc, edit, anchor, remaps)) === "history.redoConflict") throw new Error("Redo rollback mismatch");
      } catch { throw new UndoRecoveryError("Redo could not restore its baseline. Reopen the saved checkpoint before saving."); }
    }
    throw error;
  }
}

export function validateHistorySize(edit: AppliedEdit) {
  if (new TextEncoder().encode(JSON.stringify(edit)).length > 2 * 1024 * 1024) throw new Error("This edit exceeds the recoverable history limit. Choose a smaller paragraph.");
}
