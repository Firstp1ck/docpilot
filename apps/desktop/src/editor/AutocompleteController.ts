import type {
  SuperDoc,
  SuperDocVisualHandle,
  SuperDocMutationEvent,
} from "superdoc";
import type { SelectionTarget } from "superdoc/ui";
import { fingerprint } from "./EditorCore";
import { captureDocumentContext, type DocumentContext } from "./DocumentContext";
export interface CaretContext {
  docId: string;
  blockId: string;
  offset: number;
  preceding: string;
  following: string;
  fullDocument: DocumentContext;
  revision: string;
  target: SelectionTarget;
  skillHash: string;
}
export interface Suggestion {
  suffix: string;
  context: CaretContext;
  key: string;
  anchor?: { left: number; top: number };
}
export type CompletionProvider = (
  context: CaretContext,
  signal: AbortSignal,
  manual: boolean,
  onCompaction: (active: boolean) => void,
) => Promise<string>;
interface PreviewLifecycle {
  pending: Promise<void>;
  error?: Error;
}
// Settings replace controllers while retaining the live editor. Cleanup belongs to that editor.
const previewLifecycles = new WeakMap<SuperDoc, PreviewLifecycle>();
export class AutocompleteController {
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private abort?: AbortController;
  private cache = new Map<string, { suffix: string; time: number }>();
  private suggestion?: Suggestion;
  private inserting = false;
  private preview?: { id: string; revision: string; baselineRevision: string };
  private decoration?: SuperDocVisualHandle;
  private lifecycle: PreviewLifecycle;
  private composing = false;
  private coldTimeouts = 0;
  manualOnly = false;
  constructor(
    private instance: SuperDoc,
    private docId: string,
    private skillHash: string,
    private provider: CompletionProvider,
    private changed: (suggestion?: Suggestion) => void,
    private providerKey = "fixture:default",
    private failed: (message: string) => void = () => {},
    private previewFailed: (message: string) => void = failed,
    private restored: (
      baselineRevision: string,
      restoredRevision: string,
    ) => void = () => {},
    private accepted: (suggestion: Suggestion) => void | Promise<void> = () => {},
  ) {
    this.lifecycle = previewLifecycles.get(instance) ?? {
      pending: Promise.resolve(),
    };
    previewLifecycles.set(instance, this.lifecycle);
  }
  private get doc() {
    const doc = this.instance.activeEditor?.doc;
    if (!doc) throw new Error("Document not ready");
    return doc;
  }
  private enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.lifecycle.pending.then(operation);
    this.lifecycle.pending = result.catch((error) => {
      if (!this.preview) {
        this.failed(String(error));
        return;
      }
      this.lifecycle.error = new Error(
        `Could not clear the continuation preview. Reopen the saved checkpoint before saving. ${String(error)}`,
      );
      this.previewFailed(this.lifecycle.error.message);
    });
    return result;
  }
  private async rollback() {
    const preview = this.preview;
    if (!preview) return;
    try {
      const receipt = await this.doc.mutations.rollbackTemporary({
        previewId: preview.id,
      });
      if (!receipt.success) throw new Error(JSON.stringify(receipt.failure));
      if (this.preview === preview)
        this.restored(preview.baselineRevision, receipt.revision.after);
    } catch (error) {
      // Native input may already have cancelled this handle while cleanup awaited the API.
      if (this.preview !== preview) return;
      throw error;
    }
    if (this.preview === preview) this.preview = undefined;
  }
  static async settledFor(instance?: SuperDoc | null) {
    if (!instance) return;
    const lifecycle = previewLifecycles.get(instance);
    if (!lifecycle) return;
    let pending: Promise<void>;
    do {
      pending = lifecycle.pending;
      await pending;
    } while (pending !== lifecycle.pending);
    if (lifecycle.error) throw lifecycle.error;
  }
  async settled() {
    await AutocompleteController.settledFor(this.instance);
  }
  onMutation(event: SuperDocMutationEvent) {
    const temporary = event.receipt?.temporary as
      { id: string; phase: string; cancelledBy?: string } | undefined;
    if (
      temporary &&
      temporary.id === this.preview?.id &&
      temporary.phase === "rollback" &&
      temporary.cancelledBy === "native-edit"
    ) {
      this.preview = undefined;
      this.invalidate();
    }
  }
  invalidate() {
    this.generation++;
    clearTimeout(this.timer);
    this.abort?.abort();
    this.decoration?.dispose();
    this.decoration = undefined;
    if (this.suggestion !== undefined) {
      this.suggestion = undefined;
      this.changed();
    }
    // enqueue records cleanup failures and blocks subsequent export through settled().
    if (this.preview) {
      void this.enqueue(() => this.rollback()).catch(() => {});
    }
  }
  reposition() {
    if (!this.suggestion) return;
    const rect = this.instance.ui.selection.getAnchorRect({ placement: "end" });
    if (!rect) {
      this.invalidate();
      return;
    }
    this.suggestion = {
      ...this.suggestion,
      anchor: {
        left: Math.max(8, Math.min(window.innerWidth - 100, rect.left)),
        top: Math.max(52, Math.min(window.innerHeight - 8, rect.top - 6)),
      },
    };
    this.changed(this.suggestion);
  }
  setSkillHash(hash: string) {
    if (hash !== this.skillHash) {
      this.skillHash = hash;
      this.cache.clear();
      this.invalidate();
    }
  }
  retryAutomatic() {
    this.manualOnly = false;
    this.coldTimeouts = 0;
    this.invalidate();
  }
  composition(active: boolean) {
    this.composing = active;
    this.invalidate();
  }
  input() {
    // Temporary begin/rollback do not emit editor-update. A real edit cancels the preview
    // in the engine before this callback, even when input arrives without a keydown.
    this.preview = undefined;
    this.invalidate();
    if (!this.composing && !this.manualOnly)
      this.timer = setTimeout(() => void this.trigger(false), 450);
  }
  async capture(): Promise<CaretContext | undefined> {
    const selection = await this.doc.selection.current();
    const target = selection.selectionTarget;
    const review = this.instance.ui.selection.getSnapshot();
    if (review.activeCommentIds.length || review.activeChangeIds.length) return;
    if (
      !selection.empty ||
      !target ||
      target.start.kind !== "text" ||
      target.end.kind !== "text" ||
      target.start.blockId !== target.end.blockId ||
      target.start.offset !== target.end.offset
    )
      return;
    const list = await this.doc.blocks.list({
      nodeIds: [target.start.blockId],
      includeText: true,
      limit: 1,
    });
    const text = list.blocks[0]?.text;
    if (text == null) return;
    const fullDocument = await captureDocumentContext(this.doc);
    if (fullDocument.revision !== list.revision)
      throw new Error("The document changed while capturing AI context. Try again.");
    const offset = target.start.offset;
    return {
      docId: this.docId,
      blockId: target.start.blockId,
      offset,
      preceding: Array.from(text.slice(0, offset)).slice(-1500).join(""),
      following: Array.from(text.slice(offset)).slice(0, 300).join(""),
      fullDocument,
      revision: list.revision,
      target,
      skillHash: this.skillHash,
    };
  }
  async trigger(manual = true) {
    this.invalidate();
    if (this.composing || this.inserting) return;
    const generation = this.generation;
    let context: CaretContext | undefined;
    try {
      await this.settled();
      context = await this.capture();
    } catch (error) {
      if (manual) this.failed(String(error));
      return;
    }
    if (generation !== this.generation) return;
    if (!context) {
      if (manual)
        this.failed(
          "Place a caret in ordinary body text to suggest a continuation.",
        );
      return;
    }
    const key = await fingerprint({
      providerModel: this.providerKey,
      ...context,
    });
    if (generation !== this.generation) return;
    const abort = new AbortController();
    this.abort = abort;
    let expired = false;
    let finished = false;
    const expire = () => {
      expired = true;
      abort.abort();
    };
    let deadline = setTimeout(expire, manual ? 15000 : 4000);
    const onCompaction = (active: boolean) => {
      if (finished || abort.signal.aborted) return;
      clearTimeout(deadline);
      deadline = setTimeout(expire, active ? 300000 : manual ? 15000 : 4000);
    };
    try {
      const hit = this.cache.get(key);
      const suffix =
        hit && Date.now() - hit.time < 30000
          ? hit.suffix
          : await Promise.race([
              this.provider(context, abort.signal, manual, onCompaction),
              new Promise<never>((_, reject) =>
                abort.signal.addEventListener(
                  "abort",
                  () => reject(new Error("Completion cancelled")),
                  { once: true },
                ),
              ),
            ]);
      if (abort.signal.aborted || generation !== this.generation) return;
      if (
        !suffix ||
        !suffix.trim() ||
        Array.from(suffix).length > 160 ||
        /[\u0000-\u0008\u000A-\u001F\u0085\u2028\u2029\uFFFE\uFFFF]/u.test(
          suffix,
        ) ||
        !suffix.isWellFormed()
      )
        throw new Error("No usable continuation was returned. Try again.");
      const sameCaret =
        (await fingerprint(await this.capture())) ===
        (await fingerprint(context));
      if (abort.signal.aborted || generation !== this.generation) return;
      if (!sameCaret) {
        if (manual)
          this.failed("The caret changed. Request another suggestion.");
        return;
      }
      this.cache.set(key, { suffix, time: Date.now() });
      while (this.cache.size > 32)
        this.cache.delete(this.cache.keys().next().value!);
      await this.enqueue(async () => {
        if (abort.signal.aborted || generation !== this.generation) return;
        const receipt = await this.doc.mutations.beginTemporary({
          tag: "docpilot-continuation",
          onNativeEdit: "cancel",
          expectedRevision: context!.revision,
          operations: [
            {
              operation: "insert",
              input: { target: context!.target, value: suffix, type: "text" },
            },
          ],
        });
        if (!receipt.success) throw new Error(JSON.stringify(receipt.failure));
        this.preview = {
          id: receipt.temporary.id,
          revision: receipt.revision.after,
          baselineRevision: receipt.revision.before,
        };
        if (abort.signal.aborted || generation !== this.generation) {
          await this.rollback();
          return;
        }
        // Keep the typing caret before the ghost suffix, rather than moving it into the preview.
        const restored = await this.instance.ui.selection.applyAndWait(
          context!.target,
        );
        if (!restored.ok) {
          await this.rollback();
          throw new Error("The caret changed. Request another suggestion.");
        }
        if (abort.signal.aborted || generation !== this.generation) {
          await this.rollback();
          return;
        }
        this.decoration = this.instance.ui.decorations.highlight(
          "docpilot-continuation",
          { scope: "text", className: "docpilot-continuation-ghost" },
        );
        this.decoration.replace([
          {
            kind: "selection",
            start: context!.target.start,
            end: {
              kind: "text",
              blockId: context!.blockId,
              offset: context!.offset + suffix.length,
            },
          },
        ]);
        const rect = this.instance.ui.selection.getAnchorRect({
          placement: "end",
        });
        this.suggestion = {
          suffix,
          context: context!,
          key,
          anchor: rect
            ? {
                left: Math.max(8, Math.min(window.innerWidth - 100, rect.left)),
                top: Math.max(52, Math.min(window.innerHeight - 8, rect.top - 6)),
              }
            : undefined,
        };
        this.changed(this.suggestion);
        this.coldTimeouts = 0;
      });
    } catch (error) {
      if (expired && !manual && ++this.coldTimeouts >= 2) {
        this.manualOnly = true;
        this.failed(
          "Automatic suggestions paused after two slow responses. Use Suggest continuation or retry automatic suggestions.",
        );
      }
      if (manual && (expired || !abort.signal.aborted))
        this.failed(
          expired
            ? "The manual suggestion exceeded 15 seconds. Try again."
            : String(error),
        );
    } finally {
      finished = true;
      clearTimeout(deadline);
    }
  }
  async accept() {
    const suggestion = this.suggestion;
    if (!suggestion || this.inserting) return;
    this.inserting = true;
    this.generation++;
    clearTimeout(this.timer);
    this.abort?.abort();
    this.suggestion = undefined;
    this.changed();
    this.decoration?.dispose();
    this.decoration = undefined;
    try {
      await this.enqueue(async () => {
        const preview = this.preview;
        if (!preview) return;
        // Commit the displayed suffix once, as a single ordinary undo entry.
        this.preview = undefined;
        try {
          const receipt = await this.doc.mutations.commitTemporary({
            previewId: preview.id,
            expectedRevision: preview.revision,
          });
          if (!receipt.success)
            throw new Error(JSON.stringify(receipt.failure));
        } catch (error) {
          this.preview = preview;
          throw error;
        }
        await this.accepted(suggestion);
        const end = {
          kind: "text" as const,
          blockId: suggestion.context.blockId,
          offset: suggestion.context.offset + suggestion.suffix.length,
        };
        await this.instance.ui.selection.applyAndWait({
          kind: "selection",
          start: end,
          end,
        });
      });
    } finally {
      this.inserting = false;
    }
  }
  dispose() {
    this.invalidate();
    this.cache.clear();
  }
  clearCache() { this.cache.clear(); }
}
