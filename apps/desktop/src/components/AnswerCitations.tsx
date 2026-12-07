// Citation UI for AI answers, adapted from T3 Code (MIT, T3 Tools Inc.):
// AssistantSelectionToolbar.tsx, AssistantCitationCommentEditor.tsx and
// AssistantCitationChip.tsx. Behavior is kept; T3's Tailwind, base-ui popover
// and router pieces are replaced with DocPilot's own buttons and an inline
// comment editor, because DocPilot cites into the AI bubble's follow-up box.
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import {
  ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  captureAssistantTextSelection,
  findAssistantCitationSourceAnchor,
  type AssistantCitation,
} from "../lib/assistantTextSelection";
import {
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "../lib/selectionActions";
import { usePreferences } from "../preferences";
import { IconClose, IconEdit, IconQuote } from "./icons";

/**
 * Builds the follow-up message sent to the model: each cited quote as a
 * Markdown blockquote with its optional comment, then the typed question.
 */
export function formatCitedMessage(
  citations: readonly AssistantCitation[],
  question: string,
): string {
  const parts = citations.map((citation) => {
    const quote = citation.text
      .trim()
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join("\n");
    const comment = citation.comment?.trim();
    return comment ? `${quote}\n\n${comment}` : quote;
  });
  const trimmed = question.trim();
  if (trimmed) parts.push(trimmed);
  return parts.join("\n\n");
}

export function AssistantSelectionToolbar({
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
}

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  onSubmit,
  onSubmitAndSend,
  onCancel,
}: {
  citation: AssistantCitation;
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

export function AssistantCitationChip({
  citation,
  onEdit,
  onRemove,
}: {
  citation: AssistantCitation;
  onEdit: () => void;
  onRemove: () => void;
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
        onClick={() => revealCitationSource(citation)}
      >
        <IconQuote size={12} />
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
}
