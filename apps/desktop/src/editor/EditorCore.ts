import type { SuperDoc } from 'superdoc';
import type { BrowserDocumentApi, SelectionTarget } from 'superdoc/ui';
import { validateProposal, type EditOp, type EditProposal } from '../../../../protocol/src/index';
import type { AppliedEdit } from '../api/types';
import { readHistoryBlock, validateHistorySize, captureReviewState, isDocumentChange } from './change-history';

type ParagraphType = 'paragraph' | 'heading' | 'listItem';
export interface EditorTarget {
  handle: string; nativeId: string; nodeType: ParagraphType; ordinal: number; text: string; style: string;
  fingerprint: string; beforeId?: string; afterId?: string; range: { start: number; end: number }; allowed: EditOp['op'][]; unsupportedReason?: string;
}
export interface EditorSnapshot { id: string; sessionId: string; skillHash: string; revision: string; targets: EditorTarget[]; styles: string[]; covered: number; total: number }
export async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2,'0')).join('');
}
function paragraphType(value: string): value is ParagraphType { return ['paragraph','heading','listItem'].includes(value); }
function mixedRunFormatting(node: unknown): boolean {
  const formats=new Set<string>();
  function visit(value:unknown) {
    if(!value||typeof value!=='object')return;
    const record=value as Record<string,unknown>;
    if(record.kind==='run'&&record.run&&typeof record.run==='object') {
      const run=record.run as Record<string,unknown>; formats.add(JSON.stringify({style:run.styleRef,props:run.props}));
    }
    Object.values(record).forEach(visit);
  }
  visit(node);return formats.size>1;
}
function checked<T extends { success: boolean; failure?: unknown }>(receipt: T): T {
  if (!receipt.success) throw new Error(`The editor refused the change: ${JSON.stringify(receipt.failure)}`);
  return receipt;
}
export class EditorCore {
  publicationBlocked = false;
  busy = false;
  private snapshots = new Map<string, EditorSnapshot>();
  constructor(readonly instance: SuperDoc, readonly sessionId: string, private skillHash: string) {}
  get doc(): BrowserDocumentApi {
    const doc = this.instance.activeEditor?.doc;
    if (!doc) throw new Error('The document is not ready.');
    return doc;
  }
  invalidateSnapshots() { this.snapshots.clear(); }
  /** Rebase guards only after the engine confirms restoration of the identical preview baseline. */
  rebaseAfterPreviewRollback(baselineRevision: string, restoredRevision: string) {
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.revision === baselineRevision) snapshot.revision = restoredRevision;
    }
  }
  setSkillHash(hash: string) { this.skillHash = hash; this.snapshots.clear(); }
  private async protectedBlocks() {
    const [changes, comments] = await Promise.all([
      this.doc.trackChanges.list({limit:500}), this.doc.comments.list({includeResolved:true,limit:500}),
    ]);
    if (changes.total > changes.items.length || comments.total > comments.items.length) throw new Error('The review inventory exceeds the qualified AI edit limit.');
    const ids = new Set<string>();
    for (const comment of comments.items) {
      if (!comment.target?.segments.length) throw new Error('A comment has no safe text address. AI edits are unavailable for this document.');
      for (const segment of comment.target.segments) ids.add(segment.blockId);
    }
    for (const change of changes.items) {
      const info = change.target ? change : await this.doc.trackChanges.get({id:change.id});
      const target = info.target;
      if (!target || !('segments' in target) || !target.segments?.length) throw new Error('A human revision has no qualified text address. AI edits are unavailable for this document.');
      for (const segment of target.segments) ids.add(segment.blockId);
    }
    return ids;
  }
  async snapshot(): Promise<EditorSnapshot> {
    const blocks = await this.doc.blocks.list({ includeText: true, limit: 128 });
    const protectedBlocks = await this.protectedBlocks();
    const styles = await this.doc.styles.getCatalog({ types: ['paragraph'] });
    const targets: EditorTarget[] = [];
    for (const [index, block] of blocks.blocks.entries()) {
      if (!paragraphType(block.nodeType)) continue;
      const node = await this.doc.getNode({ kind: 'block', nodeType: block.nodeType, nodeId: block.nodeId });
      // Fields, controls, links and review-bearing paragraphs need a richer target contract.
      const projected = JSON.stringify(node.node);
      const plain = !protectedBlocks.has(block.nodeId) && !mixedRunFormatting(node.node) && !/"(?:hyperlink|field|crossRef|sdt|customXml|drawing|image|comment|trackedChange|revision)"/.test(projected);
      const target: EditorTarget = {
        handle: `b${index}`, nativeId: block.nodeId, nodeType: block.nodeType, ordinal: block.ordinal,
        text: block.text ?? block.textPreview ?? '', style: block.styleId ?? 'Normal',
        fingerprint: await fingerprint(node.node), beforeId: blocks.blocks[index-1]?.nodeId, afterId: blocks.blocks[index+1]?.nodeId,
        range: { start: 0, end: (block.text ?? block.textPreview ?? '').length },
        allowed: plain ? ['replaceText','setParagraphStyle', ...(block.nodeType === 'heading' ? [] : ['setList' as const]),'insertParagraphAfter','replaceWithTable'] : [],
        unsupportedReason: plain ? undefined : 'AI edits require an ordinary paragraph without mixed run formatting, fields, links, controls, images, human revisions or comments. Manual editing remains available.',
      };
      targets.push(target);
    }
    const after = await this.doc.blocks.list({ limit: 1 });
    if (after.revision !== blocks.revision) throw new Error('The document changed while capturing the snapshot. Try again.');
    const snapshot = { id: crypto.randomUUID(), sessionId: this.sessionId, skillHash: this.skillHash, revision: blocks.revision, targets, styles: styles.styles.map(s => s.id), covered: blocks.blocks.length, total: blocks.total };
    this.snapshots.set(snapshot.id, snapshot);
    while (this.snapshots.size > 8) this.snapshots.delete(this.snapshots.keys().next().value!);
    return snapshot;
  }
  restrictSnapshot(
    snapshot: EditorSnapshot,
    targets: EditorTarget[],
  ): EditorSnapshot {
    const scoped = { ...snapshot, targets };
    this.snapshots.set(snapshot.id, scoped);
    return scoped;
  }
  private async verify(snapshot: EditorSnapshot, targets: EditorTarget[]) {
    if (snapshot.sessionId !== this.sessionId || snapshot.skillHash !== this.skillHash) throw new Error('Document or approved skill changed. Request a fresh preview.');
    const blocks = await this.doc.blocks.list({ includeText: true, limit: 128 });
    if (blocks.revision !== snapshot.revision) throw new Error('Stale snapshot: the document changed. Request a fresh preview.');
    const protectedBlocks = await this.protectedBlocks();
    for (const target of targets) {
      if (protectedBlocks.has(target.nativeId)) throw new Error('The target contains a human revision or comment. Choose an ordinary paragraph.');
      const i = blocks.blocks.findIndex(b => b.nodeId === target.nativeId);
      if (i < 0 || blocks.blocks[i].ordinal !== target.ordinal || blocks.blocks[i-1]?.nodeId !== target.beforeId || blocks.blocks[i+1]?.nodeId !== target.afterId) throw new Error('The target moved or disappeared. Request a fresh preview.');
      const node = await this.doc.getNode({ kind: 'block', nodeType: target.nodeType, nodeId: target.nativeId });
      if (await fingerprint(node.node) !== target.fingerprint) throw new Error('The target text or formatting changed. Request a fresh preview.');
    }
    return blocks.revision;
  }
  async apply(proposal: EditProposal, tracked = false, issuedSources: ReadonlySet<string> = new Set()) {
    if (this.busy || this.publicationBlocked) throw new Error('An edit is still running or needs recovery.');
    const snapshot = this.snapshots.get(proposal.snapshot);
    if (!snapshot) throw new Error('Snapshot expired. Request a fresh preview.');
    validateProposal(proposal, {
      snapshot: snapshot.id, styles: new Set(snapshot.styles), issuedSources: new Set(issuedSources),
      targets: Object.fromEntries(snapshot.targets.map(t => [t.handle, { allowed: t.allowed, start: t.ordinal * 2, end: t.ordinal * 2 + 1, story:'body' }])),
    });
    const actionable = proposal.ops.filter(op => op.op !== 'replaceText' || op.text !== snapshot.targets.find(target => target.handle === op.target)!.text);
    const targets = snapshot.targets.filter(t => actionable.some(op => op.target === t.handle));
    this.busy = true;
    let mutated = false;
    let group: Awaited<ReturnType<BrowserDocumentApi['history']['beginGroup']>> | undefined;
    try {
      let revision = await this.verify(snapshot, targets);
      for (const op of actionable) await this.operation(op, snapshot.targets.find(t => t.handle === op.target)!, tracked, revision, true);
      revision = await this.verify(snapshot, targets);
      group = await this.doc.history.beginGroup();
      const edits: AppliedEdit[] = [];
      for (const target of targets) {
        const ops = actionable.filter(op => op.target === target.handle);
        const before = await readHistoryBlock(this.doc, target.nativeId);
        const previousReviews = new Set((await this.doc.trackChanges.list({ limit: 500 })).items.map((change) => change.id));
        const ids = new Set<string>();
        if (ops.some(op => op.op !== 'insertParagraphAfter' && op.op !== 'replaceWithTable')) ids.add(target.nativeId);
        for (const op of ops) {
          const result = await this.operation(op, target, tracked, revision, false);
          mutated = true;
          if (op.op === 'insertParagraphAfter' || op.op === 'replaceWithTable') {
            const created = result?.effects?.insertedBlocks?.[0]?.target.nodeId;
            if (!created) throw new Error('The editor did not identify the created content.');
            ids.add(created);
          }
          revision = (await this.doc.blocks.list({ limit: 1 })).revision;
        }
        if (ops.some(op => op.op === 'replaceWithTable')) ids.delete(target.nativeId);
        const after = await Promise.all([...ids].map(id => readHistoryBlock(this.doc, id)));
        const edit: AppliedEdit = { reviews: await captureReviewState(this.doc, previousReviews), id: crypto.randomUUID(), target: target.handle, createdAt: Date.now(), operations: ops.map(op => op.op), before: ops.every(op => op.op === 'insertParagraphAfter') ? null : before, after };
        validateHistorySize(edit);
        if (isDocumentChange(edit)) edits.push(edit);
      }
      await this.doc.history.endGroup(group); group = undefined;
      this.snapshots.delete(snapshot.id);
      return edits;
    } catch (error) {
      const commitAttempted = !!group;
      let groupClosed = true;
      if (group) {
        try { await this.doc.history.endGroup(group); }
        catch { this.publicationBlocked = true; groupClosed = false; }
        group = undefined;
      }
      if (mutated && groupClosed) {
        try { await this.doc.history.undo(); await this.verify({ ...snapshot, revision: (await this.doc.blocks.list({ limit: 1 })).revision }, targets); }
        catch { this.publicationBlocked = true; }
      }
      if (!mutated && commitAttempted) {
        try { await this.verify(snapshot, targets); }
        catch { this.publicationBlocked = true; }
      }
      throw error;
    } finally { this.busy = false; }
  }
  private async operation(op: EditOp, target: EditorTarget, tracked: boolean, revision: string, dryRun: boolean): Promise<{effects?: {insertedBlocks?: {target: {nodeId: string}}[]}} | undefined> {
    const address = { kind: 'block' as const, nodeType: target.nodeType, nodeId: target.nativeId };
    const options = { changeMode: tracked ? 'tracked' as const : 'direct' as const, expectedRevision: revision, dryRun };
    // SuperDoc 2.38 rejects dry-run for lists.apply; its single guarded commit remains atomic.
    if (dryRun && op.op === 'setList') return;
    switch (op.op) {
      case 'replaceText': {
        const selection: SelectionTarget = { kind:'selection', start:{kind:'text',blockId:target.nativeId,offset:0}, end:{kind:'text',blockId:target.nativeId,offset:target.text.length} };
        return checked(await this.doc.replace({ target: selection, text: op.text, expectedText: target.text }, options));
      }
      case 'setParagraphStyle': checked(await this.doc.styles.paragraph.setStyleRef({ target: address, styleId: op.style }, options)); return undefined;
      case 'setList': {
        if (address.nodeType === 'heading') throw new Error('Numbering a heading is outside the qualified list profile.');
        checked(await this.doc.lists.apply({ target: { ...address, nodeType: address.nodeType }, seed: op.kind === 'number' ? 'ordered' : 'bullet' }, options)); return undefined;
      }
      case 'insertParagraphAfter': return checked(await this.doc.insert({ target: address, placement:'after', content:{kind:'paragraph',paragraph:{styleRef:op.style,inlines:[{kind:'run',run:{text:op.text}}]}} }, options));
      case 'replaceWithTable': return checked(await this.doc.replace({ target: address, content: {kind:'table',table:{rows:op.rows.map(row => ({cells:row.map(text => ({content:[{kind:'paragraph',paragraph:{inlines:[{kind:'run',run:{text}}]}}]}))}))}} }, options));
    }
  }
  async undo() { if (this.busy) throw new Error('Wait for the current edit to finish.'); this.snapshots.clear(); return this.doc.history.undo(); }
}
