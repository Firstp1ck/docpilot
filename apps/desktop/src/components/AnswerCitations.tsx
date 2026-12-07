// Citation UI for AI answers, adapted from T3 Code (MIT, T3 Tools Inc.):
// AssistantSelectionToolbar.tsx, AssistantCitationCommentEditor.tsx and
// AssistantCitationChip.tsx. Behavior is kept; T3's Tailwind, base-ui popover
// and router pieces are replaced with DocPilot's own buttons and an inline
// comment editor, because DocPilot cites into the AI bubble's follow-up box.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import type { SuperDoc } from "superdoc";
import {
  ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  DOCUMENT_CITATION_CONTEXT_LENGTH,
  captureAssistantTextSelection,
  findAssistantCitationSourceAnchor,
  isDocumentCitation,
  type AssistantCitation,
  type ChatCitation,
  type DocumentCitation,
} from "../lib/assistantTextSelection";
import {
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "../lib/selectionActions";
import { usePreferences } from "../preferences";
import { IconClose, IconEdit, IconFile, IconQuote } from "./icons";

/**
 * Builds the follow-up message sent to the model: each cited quote as a
 * Markdown blockquote with its optional comment, then the typed question.
 * Document quotes start with `documentLabel`, so the model can tell the user's
 * document from its own earlier answers.
 */
export function formatCitedMessage(
  citations: readonly ChatCitation[],
  question: string,
  documentLabel: string,
): string {
  const parts = citations.map((citation) => {
    const quote = citation.text
      .trim()
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    const labelled = isDocumentCitation(citation)
      ? `${documentLabel}\n${quote}`
      : quote;
    const comment = citation.comment?.trim();
    return comment ? `${labelled}\n\n${comment}` : labelled;
  });
  const trimmed = question.trim();
  if (trimmed) parts.push(trimmed);
  return parts.join("\n\n");
}

export const AssistantSelectionToolbar = memo(function AssistantSelectionToolbar({
  viewport,
  onCite,
}: {
  viewport: HTMLElement | null;
  onCite: (citation: AssistantCitation) => boolean;
}) {
  const { t } = usePreferences();
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    position: SelectionActionPoint;
  } | null>(null);
  const toolbarRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(
    null,
  );

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const rect = toolbar.getBoundingClientRect();
    toolbar.style.left = `${Math.max(8, Math.min(selection.position.x, window.innerWidth - rect.width - 8))}px`;
    toolbar.style.top = `${Math.max(8, Math.min(selection.position.y, window.innerHeight - rect.height - 8))}px`;
  }, [selection]);

  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (pointer: SelectionActionPoint | null) => {
      const captured = captureAssistantTextSelection(
        viewport,
        window.getSelection(),
      );
      const sourceId = captured?.source.dataset.assistantCitationSource;
      if (!captured || !sourceId) {
        clear();
        return;
      }
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (
        rect.bottom < viewportRect.top ||
        rect.top > viewportRect.bottom ||
        rect.width === 0
      ) {
        clear();
        return;
      }
      const rects = captured.range.getClientRects();
      setSelection({
        citation: { id: crypto.randomUUID(), sourceId, ...captured.selector },
        position: resolveSelectionActionPosition({
          bounds: viewportRect,
          selectionRect: rects.item(rects.length - 1) ?? rect,
          pointer,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }),
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const focusActions = (event: KeyboardEvent) => {
      const toolbar = toolbarRef.current;
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !toolbar ||
        toolbar.contains(event.target as Node)
      ) {
        return;
      }
      if (toolbar.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      toolbar.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", focusActions, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("keydown", focusActions, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [viewport]);

  if (!selection) return null;
  const tooLong =
    selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const cite = () => {
    if (tooLong || !onCite(selection.citation)) return false;
    window.getSelection()?.removeAllRanges();
    dismiss();
    return true;
  };
  return createPortal(
    <button
      ref={toolbarRef}
      type="button"
      className="citation-toolbar"
      disabled={tooLong}
      aria-label={tooLong ? t("editor.citeTooLong") : t("editor.citeSelection")}
      style={{ left: selection.position.x, top: selection.position.y }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={cite}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      <IconQuote size={13} />
      {tooLong ? t("editor.shortenSelection") : t("editor.cite")}
    </button>,
    document.body,
  );
});

/**
 * Offers Cite at the end of a document selection while the chat is open. It reads the selection
 * through SuperDoc's UI handle, because the painted pages are not a DOM text selection the
 * answer toolbar could capture.
 */
export const DocumentSelectionCite = memo(function DocumentSelectionCite({
  instance,
  scrollport,
  citations,
  onCite,
}: {
  instance: SuperDoc | undefined;
  /** The editor's scrolling element; the button follows the selection while it scrolls. */
  scrollport: HTMLElement | null;
  /** Quotes already in the follow-up; a selected passage among them is not offered again. */
  citations: readonly ChatCitation[];
  onCite: (citation: DocumentCitation) => boolean;
}) {
  const { t } = usePreferences();
  const [selection, setSelection] = useState<{
    key: string;
    targetKey: string;
    text: string;
    /** The selection as SuperDoc reports it, before trimming, to check offsets against. */
    raw: string;
    target: DocumentCitation["documentTarget"];
    scrollTarget: DocumentCitation["scrollTarget"];
    left: number;
    top: number;
  } | null>(null);
  const citedTargetKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of citations) {
      if (isDocumentCitation(item)) keys.add(JSON.stringify(item.documentTarget));
    }
    return keys;
  }, [citations]);
  const citedKeysRef = useRef(citedTargetKeys);
  citedKeysRef.current = citedTargetKeys;
  const updateRef = useRef<(() => void) | null>(null);
  const prefetchedContextRef = useRef<{
    key: string;
    promise: Promise<{ prefix: string; suffix: string }>;
  } | null>(null);

  useEffect(() => {
    if (!instance) return;
    const ui = instance.ui;
    const update = () => {
      const snapshot = ui.selection.getSnapshot();
      const target = snapshot.selectionTarget;
      const text = snapshot.quotedText.trim();
      const end = ui.selection.getAnchorRect({ placement: "end" });
      if (
        snapshot.status !== "ready" ||
        snapshot.empty ||
        !target ||
        !snapshot.target ||
        !text ||
        !end
      ) {
        setSelection((prev) => (prev === null ? prev : null));
        return;
      }
      const scrollTarget = snapshot.target;
      const targetKey = JSON.stringify(target);
      if (citedKeysRef.current.has(targetKey)) {
        setSelection((prev) => (prev === null ? prev : null));
        return;
      }
      const below = end.bottom + 38 <= window.innerHeight;
      const left = Math.max(8, Math.min(end.left, window.innerWidth - 120));
      const top = below ? end.bottom + 6 : Math.max(8, end.top - 32);
      const key = `${targetKey}\0${snapshot.quotedText}`;
      // Prefetch surrounding block text as soon as a valid selection settles so clicking Cite
      // renders the chip and context preview without waiting on an engine round-trip.
      if (
        text.length <= ASSISTANT_CITATION_MAX_TEXT_LENGTH &&
        prefetchedContextRef.current?.key !== key
      ) {
        prefetchedContextRef.current = {
          key,
          promise: documentQuoteContext(instance, {
            raw: snapshot.quotedText,
            scrollTarget,
          }),
        };
      }
      setSelection((prev) =>
        prev &&
        prev.key === key &&
        prev.left === left &&
        prev.top === top
          ? prev
          : {
              key,
              targetKey,
              text,
              raw: snapshot.quotedText,
              target,
              scrollTarget,
              left,
              top,
            },
      );
    };
    updateRef.current = update;
    update();
    const unsubscribe = ui.selection.subscribe(update);
    scrollport?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      updateRef.current = null;
      unsubscribe();
      scrollport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [instance, scrollport]);

  useEffect(() => {
    updateRef.current?.();
  }, [citedTargetKeys]);

  if (!selection) return null;
  const tooLong = selection.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  return createPortal(
    <button
      type="button"
      className="citation-toolbar"
      disabled={tooLong}
      aria-label={
        tooLong ? t("editor.citeTooLong") : t("editor.citeDocumentSelection")
      }
      style={{ left: selection.left, top: selection.top }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={async () => {
        if (tooLong || !instance) return;
        const current = selection;
        const context = await (prefetchedContextRef.current?.key === current.key
          ? prefetchedContextRef.current.promise
          : documentQuoteContext(instance, current));
        const cited = onCite({
          id: crypto.randomUUID(),
          text: current.text,
          documentTarget: current.target,
          scrollTarget: current.scrollTarget,
          ...context,
        });
        if (cited) setSelection(null);
      }}
    >
      <IconQuote size={13} />
      {tooLong ? t("editor.shortenSelection") : t("editor.cite")}
    </button>,
    document.body,
  );
});

/**
 * Paragraph text around a document quote. The selection's segment offsets index the flattened
 * block text; when that text does not hold the quote at those offsets (tracked deletions, for
 * example), the preview shows the quote alone rather than the wrong neighbours.
 */
async function documentQuoteContext(
  instance: SuperDoc,
  selection: { raw: string; scrollTarget: DocumentCitation["scrollTarget"] },
): Promise<{ prefix: string; suffix: string }> {
  const none = { prefix: "", suffix: "" };
  const segments = selection.scrollTarget.segments;
  const first = segments[0],
    last = segments[segments.length - 1];
  try {
    const listed = await instance.activeEditor?.doc?.blocks.list({
      nodeIds: [...new Set([first.blockId, last.blockId])],
      includeText: true,
    });
    const text = (id: string) =>
      listed?.blocks.find((block) => block.nodeId === id)?.text ?? undefined;
    const start = text(first.blockId),
      end = text(last.blockId);
    if (start === undefined || end === undefined) return none;
    const opening = start.slice(first.range.start, first.range.end);
    if (!opening || !selection.raw.startsWith(opening)) return none;
    return {
      prefix: start.slice(
        Math.max(0, first.range.start - DOCUMENT_CITATION_CONTEXT_LENGTH),
        first.range.start,
      ),
      suffix: end.slice(
        last.range.end,
        last.range.end + DOCUMENT_CITATION_CONTEXT_LENGTH,
      ),
    };
  } catch {
    return none;
  }
}

/** The cited text highlighted within the words around it, so the reader sees what the comment is about. */
function CitationPreview({ citation }: { citation: ChatCitation }) {
  const { t } = usePreferences();
  const prefix = citation.prefix.replace(/\s+/g, " ").trimStart();
  const suffix = citation.suffix.replace(/\s+/g, " ").trimEnd();
  return (
    <blockquote
      className="citation-preview"
      aria-label={t("editor.citationPreview")}
    >
      {prefix && <span className="citation-preview-context">…{prefix}</span>}
      <mark>{citation.text}</mark>
      {suffix && <span className="citation-preview-context">{suffix}…</span>}
    </blockquote>
  );
}

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  onSubmit,
  onSubmitAndSend,
  onCancel,
}: {
  citation: ChatCitation;
  inputRef?: Ref<HTMLTextAreaElement>;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  onCancel: () => void;
}) {
  const { t } = usePreferences();
  const [comment, setComment] = useState(citation.comment ?? "");
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const submit = () => {
    if (!commentTooLong) onSubmit(comment);
  };
  const submitAndSend = () => {
    if (commentTooLong) return;
    if (onSubmitAndSend) onSubmitAndSend(comment);
    else onSubmit(comment);
  };

  return (
    <div
      className="citation-comment-editor"
      data-citation-comment-editor="true"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <CitationPreview citation={citation} />
      <textarea
        ref={inputRef}
        aria-label={t("editor.citationComment")}
        aria-description={t("editor.citationCommentHint")}
        aria-invalid={commentTooLong || undefined}
        placeholder={t("editor.citationCommentPlaceholder")}
        rows={2}
        value={comment}
        onChange={(event) => setComment(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            if (event.metaKey || event.ctrlKey) submitAndSend();
            else submit();
          }
        }}
      />
      {commentTooLong ? (
        <p role="status" className="citation-comment-error">
          {t("editor.citationCommentTooLong", {
            max: ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString(),
          })}
        </p>
      ) : null}
      <div className="citation-comment-actions">
        <button
          type="button"
          className="secondary small"
          onPointerDown={(event) => event.preventDefault()}
          onClick={onCancel}
        >
          {t("editor.cancel")}
        </button>
        <button
          type="button"
          className="small"
          disabled={commentTooLong}
          onPointerDown={(event) => event.preventDefault()}
          onClick={submit}
        >
          {commentTooLong ? t("editor.shortenComment") : t("editor.save")}
        </button>
      </div>
    </div>
  );
}

/** Scrolls the cited answer text into view and briefly marks it. */
function revealCitationSource(citation: AssistantCitation) {
  const anchor = findAssistantCitationSourceAnchor(document, citation);
  if (!anchor) return;
  const start = anchor.range.startContainer;
  const element = start.nodeType === 1 ? (start as Element) : start.parentElement;
  element?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  // The CSS Custom Highlight API marks the exact range without touching the
  // user's selection, which would reopen the Cite action.
  const highlights = (globalThis.CSS as { highlights?: Map<string, unknown> })
    ?.highlights;
  const HighlightCtor = (globalThis as { Highlight?: new (r: Range) => unknown })
    .Highlight;
  if (highlights && HighlightCtor) {
    highlights.set("docpilot-citation", new HighlightCtor(anchor.range));
    window.setTimeout(() => highlights.delete("docpilot-citation"), 1600);
  }
}

export const AssistantCitationChip = memo(function AssistantCitationChip({
  citation,
  onEdit,
  onRemove,
  onRevealDocument,
}: {
  citation: ChatCitation;
  onEdit: () => void;
  onRemove: () => void;
  /** Shows a document quote in the editor; answer quotes are found in the thread. */
  onRevealDocument: (citation: DocumentCitation) => void;
}) {
  const { t } = usePreferences();
  const preview = (citation.comment?.trim() || citation.text).replace(
    /\s+/g,
    " ",
  );
  const label = preview.length > 64 ? `${preview.slice(0, 64)}…` : preview;
  return (
    <span className="citation-chip" data-assistant-citation-chip="true">
      <button
        type="button"
        className="citation-chip-source"
        aria-label={t("editor.viewCitation", { label })}
        title={citation.text}
        onClick={() =>
          isDocumentCitation(citation)
            ? onRevealDocument(citation)
            : revealCitationSource(citation)
        }
      >
        {isDocumentCitation(citation) ? (
          <IconFile size={12} />
        ) : (
          <IconQuote size={12} />
        )}
        <span className="citation-chip-label">{label}</span>
      </button>
      <button
        type="button"
        className="citation-chip-action"
        aria-label={
          citation.comment
            ? t("editor.editCitationComment")
            : t("editor.addCitationComment")
        }
        data-citation-comment-trigger="true"
        onClick={onEdit}
      >
        <IconEdit size={12} />
      </button>
      <button
        type="button"
        className="citation-chip-action"
        aria-label={t("editor.removeCitation")}
        onClick={onRemove}
      >
        <IconClose size={11} />
      </button>
    </span>
  );
});
