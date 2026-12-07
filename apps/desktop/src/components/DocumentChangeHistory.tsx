import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { message, providerNames, type BlockRemap, type HistoryBlock } from "../api";
import type { EditorCore } from "../editor/EditorCore";
import { documentHistory, inspectHistoryRow, type HistoryRow, type RowAvailability } from "../editor/change-history";
import { usePreferences, type TranslationKey } from "../preferences";
import { IconCheck, IconChevronRight, IconClose, IconRedo, IconUndo } from "./icons";
import { textDiff } from "../editor/text-diff";

function blockFormat(block?: HistoryBlock | null) {
  const node = block?.node as { kind?: string; paragraph?: { styleRef?: string }; heading?: { styleRef?: string }; list?: { styleRef?: string; items?: { marker?: string }[] } } | undefined;
  return {
    style: node?.paragraph?.styleRef ?? node?.heading?.styleRef ?? node?.list?.styleRef,
    marker: node?.kind === "list" ? node.list?.items?.map((item) => item.marker).filter(Boolean).slice(0, 3).join(" ") : undefined,
  };
}

function instructionFor(row: HistoryRow) {
  return row.edit.continuation?.suffix.trim() || row.turn.instruction;
}

function formatCompactTime(timestamp: number, locale: string) {
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay
    ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * The before/after card for one change. The whole card is the "show in document" control,
 * so it renders as a button and its contents use only phrasing elements (spans).
 */
function HistoryDetails({ row, disabled, onJumpTo }: { row: HistoryRow; disabled: boolean; onJumpTo: () => void }) {
  const { t } = usePreferences();
  const after = row.edit.after.map((block) => block.text).join("\n");
  const before = row.edit.continuation
    ? after.slice(0, row.edit.continuation.offset) + after.slice(row.edit.continuation.offset + row.edit.continuation.suffix.length)
    : row.edit.before?.text;
  const diff = textDiff(before ?? "", after);
  const formatting = row.edit.operations.some((op) => op === "setParagraphStyle" || op === "setList");
  const formatLabel = (block?: HistoryBlock | null) => {
    const format = blockFormat(block);
    return t("history.style", { style: format.style ?? t("history.defaultStyle") }) + (format.marker ? ` · ${t("history.marker", { marker: format.marker })}` : "");
  };
  return (
    <button
      type="button"
      className="session-history-diff"
      aria-label={t("history.jumpTo")}
      aria-describedby="history-diff-before history-diff-after"
      title={t("history.jumpTo")}
      disabled={disabled}
      onClick={onJumpTo}
    >
      <span className="session-history-diff-band is-before" id="history-diff-before">
        <span className="session-history-diff-head">
          <span className="session-history-diff-label">{t("history.before")}</span>
          {formatting && <span className="session-history-diff-format">{formatLabel(row.edit.before)}</span>}
        </span>
        <span className="session-history-diff-text">
          {before == null
            ? <span className="session-history-diff-empty">{t("history.inserted")}</span>
            : diff.before.map((part, i) => part.changed ? <del key={i}>{part.text}</del> : <span key={i}>{part.text}</span>)}
        </span>
      </span>
      <span className="session-history-diff-band is-after" id="history-diff-after">
        <span className="session-history-diff-head">
          <span className="session-history-diff-label">{t("history.after")}</span>
          {formatting && <span className="session-history-diff-format">{formatLabel(row.edit.after[0])}</span>}
        </span>
        <span className="session-history-diff-text">
          {diff.after.map((part, i) => part.changed ? <ins key={i}>{part.text}</ins> : <span key={i}>{part.text}</span>)}
        </span>
      </span>
    </button>
  );
}

export function DocumentChangeHistory({ core, refresh, model, loading, loadError, retryHistory, locked, close, onUndo, onRedo, onJumpTo, onFocusChange }: {
  core?: EditorCore;
  refresh: number;
  model: ReturnType<typeof documentHistory>;
  loading: boolean;
  loadError: string;
  retryHistory: () => void;
  locked: boolean;
  close: () => void;
  onUndo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
  onRedo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
  onJumpTo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
  /** Called with the open change's id, and with nothing once no change is open. */
  onFocusChange?: (rowId?: string) => void;
}) {
  const { t, locale } = usePreferences();
  const [undoError, setUndoError] = useState("");
  const [inspectError, setInspectError] = useState("");
  const [pending, setPending] = useState<string>();
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(50);
  const [expanded, setExpanded] = useState<string>();
  const [availability, setAvailability] = useState<Record<string, RowAvailability>>({});
  const [bubbleAnchor, setBubbleAnchor] = useState<{ offset: number; tailTop: number | null }>({ offset: 0, tailTop: null });

  const panelRef = useRef<HTMLElement>(null);
  const browserRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const rows = useMemo(() => model.rows.slice(0, limit), [model, limit]);
  const selectedIndex = rows.findIndex((row) => row.id === expanded);
  const selected = selectedIndex >= 0 ? rows[selectedIndex] : undefined;
  const focusChange = useRef(onFocusChange);
  focusChange.current = onFocusChange;
  useEffect(() => { focusChange.current?.(selected?.id); }, [selected?.id]);
  useEffect(() => () => focusChange.current?.(undefined), []);

  useEffect(() => {
    let disposed = false;
    setAvailability({});
    if (!core) return;
    const timer = setTimeout(() => {
      void Promise.all(rows.map(async (row) => [row.id, await inspectHistoryRow(core.doc, row, model.remaps)] as const))
        .then((entries) => { if (!disposed) { setAvailability(Object.fromEntries(entries)); setInspectError(""); } })
        .catch((e) => { if (!disposed) setInspectError(message(e)); });
    }, 150);
    return () => { disposed = true; clearTimeout(timer); };
  }, [core, model, rows, refresh]);

  const updateBubbleAnchor = useCallback(() => {
    if (!selected) return;
    const panel = panelRef.current;
    const browser = browserRef.current;
    const list = listRef.current;
    const bubble = bubbleRef.current;
    const rowEl = rowRefs.current[selected.id];
    if (!panel || !browser || !list || !bubble || !rowEl) return;

    const panelRect = panel.getBoundingClientRect();
    const browserRect = browser.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const bubbleRect = bubble.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();

    const rowCenter = rowRect.top + rowRect.height / 2;
    const rowVisible = rowCenter >= listRect.top + 4 && rowCenter <= listRect.bottom - 4;
    const rowCenterFromBottom = panelRect.bottom - rowCenter;
    const maxOffset = Math.max(0, browserRect.height - bubbleRect.height);
    const offset = Math.round(Math.max(0, Math.min(maxOffset, rowCenterFromBottom - bubbleRect.height / 2)));
    const bubbleTop = panelRect.bottom - offset - bubbleRect.height;
    const maxTailTop = Math.max(22, bubbleRect.height - 72);
    const tailTop = rowVisible
      ? Math.round(Math.max(22, Math.min(maxTailTop, rowCenter - bubbleTop)))
      : null;

    setBubbleAnchor((prev) => (prev.offset === offset && prev.tailTop === tailTop ? prev : { offset, tailTop }));
  }, [selected]);

  useLayoutEffect(() => {
    updateBubbleAnchor();
  }, [updateBubbleAnchor, availability, pending, undoError, inspectError, rows.length]);

  useEffect(() => {
    if (!selected) return;
    const list = listRef.current;
    const onUpdate = () => updateBubbleAnchor();
    list?.addEventListener("scroll", onUpdate, { passive: true });
    window.addEventListener("resize", onUpdate);
    return () => {
      list?.removeEventListener("scroll", onUpdate);
      window.removeEventListener("resize", onUpdate);
    };
  }, [selected, updateBubbleAnchor]);

  async function act(row: HistoryRow, action: RowAvailability["action"]) {
    if (pending || locked) return;
    setPending(row.id);
    setUndoError("");
    setNotice("");
    try {
      if (action === "redo") await onRedo(row, model.remaps);
      else await onUndo(row, model.remaps);
      setNotice(t(action === "redo" ? "history.redoSuccess" : "history.undoSuccess"));
    } catch (e) {
      const detail = message(e);
      setUndoError(detail.startsWith("history.") ? t(detail as TranslationKey) : detail);
    } finally {
      setPending(undefined);
    }
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = Math.min(rows.length - 1, index + 1);
    else if (event.key === "ArrowUp") nextIndex = Math.max(0, index - 1);
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = rows.length - 1;
    if (nextIndex === null || nextIndex === index) return;
    event.preventDefault();
    const target = rows[nextIndex];
    rowRefs.current[target.id]?.focus();
    if (selected) setExpanded(target.id);
  }

  function inferenceSummary(row: HistoryRow) {
    const effort = row.turn.inference
      ? row.turn.inference.thinkingEffort ? t(`app.effort.${row.turn.inference.thinkingEffort}`) : t("app.providerDefault")
      : t("history.notRecorded");
    const modelName = row.turn.model || t(row.turn.inference ? "app.providerDefault" : "history.notRecorded");
    return `${providerNames[row.turn.provider]} · ${modelName} · ${t("app.effort")}: ${effort}`;
  }

  const isUndone = (row: HistoryRow) => (availability[row.id]?.action ?? (row.undone ? "redo" : "undo")) === "redo";
  const selectedReason = selected ? availability[selected.id]?.reason : undefined;
  const selectedAvailable = selected ? !!availability[selected.id] && !selectedReason : false;
  const selectedUndone = selected ? isUndone(selected) : false;
  const selectedOperations = selected ? [...new Set(selected.edit.operations)].filter((op) => op !== "autocomplete") : [];
  const selectedNum = selected ? model.rows.length - selectedIndex : 0;

  const bubbleStyle = {
    "--bubble-offset": `${bubbleAnchor.offset}px`,
    "--bubble-tail-top": bubbleAnchor.tailTop === null ? "24px" : `${bubbleAnchor.tailTop}px`,
  } as CSSProperties;

  return (
    <section
      ref={panelRef}
      className={`session-history-panel${selected ? " has-details" : ""}`}
      id="document-change-history"
      role="region"
      aria-label={t("history.title")}
      aria-busy={loading || !!pending}
    >
      <div ref={browserRef} className="session-history-browser">
        <div className="session-history-heading">
          <div className="session-history-title-group">
            <h2>{t("history.title")}</h2>
            {model.rows.length > 0 && <span className="session-history-count">{model.rows.length}</span>}
          </div>
          <button type="button" className="bar-button icon-button" aria-label={t("history.close")} onClick={close}>
            <IconClose />
          </button>
        </div>
        {(loadError || inspectError) && (
          <div className="session-history-alert" role="alert">
            <span>{loadError || inspectError}</span>
            <button type="button" className="secondary small" onClick={() => { setInspectError(""); retryHistory(); }}>
              {t("history.retry")}
            </button>
          </div>
        )}
        <div role="status" className="sr-only">{notice}</div>
        <div ref={listRef} className="session-history-list">
          {loading && !model.rows.length ? (
            <p className="session-history-empty" role="status">{t("history.loading")}</p>
          ) : !model.rows.length ? (
            !loadError && !inspectError && <p className="session-history-empty">{t("history.empty")}</p>
          ) : (
            rows.map((row, index) => {
              const reason = availability[row.id]?.reason;
              const undone = isUndone(row);
              const isSelected = selected?.id === row.id;
              const instruction = instructionFor(row);
              const editNumber = model.rows.length - index;
              const fullTime = row.edit ? new Date(row.edit.createdAt).toLocaleString(locale) : "";
              return (
                <article
                  className={`session-history-entry${isSelected ? " is-selected" : ""}${undone ? " is-undone" : ""}`}
                  key={row.id}
                  aria-label={t("history.edit", { num: editNumber })}
                >
                  <button
                    ref={(el) => { rowRefs.current[row.id] = el; }}
                    type="button"
                    className="session-history-row"
                    id={`history-summary-${row.id}`}
                    aria-expanded={isSelected}
                    aria-controls={isSelected ? "history-change-details" : undefined}
                    onClick={() => { setUndoError(""); setExpanded(isSelected ? undefined : row.id); }}
                    onKeyDown={(e) => handleRowKeyDown(e, index)}
                  >
                    <span className="session-history-row-top">
                      <span className="session-history-row-id">{t("history.edit", { num: editNumber })}</span>
                      <span className="session-history-row-right">
                        {undone && <span className="session-history-pill is-undone">{t("history.undone")}</span>}
                        {!undone && reason && <span className="session-history-dot" title={t(reason as TranslationKey)} aria-hidden="true" />}
                        {row.edit && <time dateTime={new Date(row.edit.createdAt).toISOString()} title={fullTime}>{formatCompactTime(row.edit.createdAt, locale)}</time>}
                      </span>
                    </span>
                    <span className="session-history-row-main">
                      <span className="session-history-summary">
                        {instruction.slice(0, 160) || t("history.details")}{instruction.length > 160 ? "…" : ""}
                      </span>
                      <IconChevronRight size={14} className="session-history-row-chevron" />
                    </span>
                    <span className="session-history-row-meta">{inferenceSummary(row)}</span>
                  </button>
                </article>
              );
            })
          )}
          {model.rows.length > limit && (
            <button type="button" className="secondary small session-history-more" onClick={() => setLimit((value) => value + 50)}>
              {t("history.more")}
            </button>
          )}
        </div>
      </div>

      {selected && (
        <div
          ref={bubbleRef}
          className={`session-history-bubble${bubbleAnchor.tailTop === null ? " no-tail" : ""}`}
          id="history-change-details"
          role="region"
          aria-labelledby="history-bubble-title"
          style={bubbleStyle}
        >
          <div className="session-history-bubble-header">
            <div className="session-history-bubble-title">
              <div className="session-history-bubble-meta">
                <span>{t("history.edit", { num: selectedNum })}</span>
                {selected.edit && (
                  <time dateTime={new Date(selected.edit.createdAt).toISOString()}>
                    {new Date(selected.edit.createdAt).toLocaleString(locale)}
                  </time>
                )}
                {selectedOperations.map((op) => (
                  <span key={op} className="session-history-op-chip">{t(`history.op.${op}` as TranslationKey)}</span>
                ))}
              </div>
              <h3 id="history-bubble-title">{instructionFor(selected) || t("history.details")}</h3>
            </div>
            <button
              type="button"
              className="bar-button icon-button"
              aria-label={t("history.closeDetails")}
              onClick={() => {
                setExpanded(undefined);
                setUndoError("");
                rowRefs.current[selected.id]?.focus();
              }}
            >
              <IconClose />
            </button>
          </div>
          {undoError && (
            <div className="session-history-bubble-error" role="alert">
              <span>{undoError}</span>
            </div>
          )}
          <div className="session-history-bubble-content">
            <HistoryDetails
              row={selected}
              disabled={!core || locked || selectedReason === "history.missing" || selectedReason === "history.redoMissing"}
              onJumpTo={() => void onJumpTo(selected, model.remaps)}
            />
          </div>
          <div className="session-history-bubble-footer">
            <div className="session-history-bubble-status">
              {selectedUndone ? (
                <>
                  <span className="session-history-status-badge is-undone">
                    <IconCheck size={13} />
                    {t("history.undone")}
                  </span>
                  {selectedReason && <small className="session-history-reason">{t(selectedReason as TranslationKey)}</small>}
                </>
              ) : selectedReason ? (
                <small className="session-history-reason">{t(selectedReason as TranslationKey)}</small>
              ) : (
                <span className="session-history-model-meta">{inferenceSummary(selected)}</span>
              )}
            </div>
            <div className="session-history-bubble-actions">
              {selectedUndone ? (
                <button
                  type="button"
                  className="session-history-redo-btn session-history-action-btn icon-button"
                  aria-label={t(pending === selected.id ? "history.redoing" : "history.redo")}
                  title={t(pending === selected.id ? "history.redoing" : "history.redo")}
                  aria-busy={pending === selected.id}
                  disabled={!selectedAvailable || locked || !!pending}
                  onClick={() => void act(selected, "redo")}
                >
                  {pending === selected.id ? <span className="session-spinner" aria-hidden="true" /> : <IconRedo size={15} />}
                </button>
              ) : (
                <button
                  type="button"
                  className="session-history-undo-btn session-history-action-btn icon-button"
                  aria-label={t(pending === selected.id ? "history.undoing" : "history.undo")}
                  title={t(pending === selected.id ? "history.undoing" : "history.undo")}
                  aria-busy={pending === selected.id}
                  disabled={!selectedAvailable || locked || !!pending}
                  onClick={() => void act(selected, "undo")}
                >
                  {pending === selected.id ? <span className="session-spinner" aria-hidden="true" /> : <IconUndo size={15} />}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
