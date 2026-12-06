import { useEffect, useMemo, useState } from "react";
import { message, providerNames, type BlockRemap, type HistoryBlock } from "../api";
import type { EditorCore } from "../editor/EditorCore";
import { documentHistory, inspectUndo, type HistoryRow } from "../editor/change-history";
import { usePreferences, type TranslationKey } from "../preferences";
import { IconClose, IconUndo } from "./icons";
import { textDiff } from "../editor/text-diff";

function blockFormat(block?: HistoryBlock | null) {
  const node = block?.node as { kind?: string; paragraph?: {styleRef?: string}; heading?: {styleRef?: string}; list?: {styleRef?: string; items?: {marker?: string}[]} } | undefined;
  return { style: node?.paragraph?.styleRef ?? node?.heading?.styleRef ?? node?.list?.styleRef,
    marker: node?.kind === "list" ? node.list?.items?.map((item) => item.marker).filter(Boolean).slice(0, 3).join(" ") : undefined };
}
function instructionFor(row: HistoryRow) {
  return row.edit.continuation?.suffix.trim() || row.turn.instruction;
}
function HistoryDetails({ row }: { row: HistoryRow }) {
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
  const instruction = instructionFor(row);
  const operations = [...new Set(row.edit.operations)].filter((op) => op !== "autocomplete");
  return <>
    {instruction.length > 160 && <p>{instruction}</p>}
    {operations.length > 0 && <p>{operations.map((op) => t(`history.op.${op}` as TranslationKey)).join(" · ")}</p>}
    <div className="session-history-diff">
      <div><strong>{t("history.before")}</strong><p>{before == null ? t("history.inserted") : diff.before.map((part, i) => part.changed ? <del key={i}>{part.text}</del> : <span key={i}>{part.text}</span>)}</p>{formatting && <small>{formatLabel(row.edit.before)}</small>}</div>
      <div><strong>{t("history.after")}</strong><p>{diff.after.map((part, i) => part.changed ? <ins key={i}>{part.text}</ins> : <span key={i}>{part.text}</span>)}</p>{formatting && <small>{formatLabel(row.edit.after[0])}</small>}</div>
    </div>
  </>;
}
export function DocumentChangeHistory({ core, refresh, model, loading, loadError, retryHistory, locked, close, onUndo }: {
  core?: EditorCore; refresh: number; model: ReturnType<typeof documentHistory>; loading: boolean; loadError: string; retryHistory: () => void; locked: boolean;
  close: () => void; onUndo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
}) {
  const { t, locale } = usePreferences();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string>();
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(50);
  const [expanded, setExpanded] = useState<string>();
  const [availability, setAvailability] = useState<Record<string, string | null>>({});
  const rows = useMemo(() => model.rows.slice(0, limit), [model, limit]);
  const selected = rows.find((row) => row.id === expanded);
  useEffect(() => {
    let disposed = false;
    setAvailability({});
    if (!core) return;
    const timer = setTimeout(() => {
      void Promise.all(rows.map(async (row) => [row.id, await inspectUndo(core.doc, row.edit, model.remaps) ?? null] as const))
      .then((entries) => { if (!disposed) setAvailability(Object.fromEntries(entries)); })
      .catch((e) => { if (!disposed) setError(message(e)); });
    }, 150);
    return () => { disposed = true; clearTimeout(timer); };
  }, [core, model, rows, refresh]);
  async function undo(row: HistoryRow) {
    if (pending || locked) return;
    setPending(row.id);
    setError("");
    setNotice("");
    try { await onUndo(row, model.remaps); setNotice(t("history.undoSuccess")); }
    catch (e) { const detail = message(e); setError(detail.startsWith("history.") ? t(detail as TranslationKey) : detail); }
    finally { setPending(undefined); }
  }
  return <section className={`session-history-panel${selected ? " has-details" : ""}`} id="document-change-history" role="region" aria-label={t("history.title")} aria-busy={loading || !!pending}>
    <div className="session-history-browser">
    <div className="session-history-heading">
      <h2>{t("history.title")}</h2>
      <button type="button" className="bar-button icon-button" aria-label={t("history.close")} onClick={close}><IconClose /></button>
    </div>
    {(error || loadError) && <div className="feedback error" role="alert">{error || loadError}<button type="button" onClick={() => { setError(""); retryHistory(); }}>{t("history.retry")}</button></div>}
    <div role="status" className="sr-only">{notice}</div>
    <div className="session-history-list">
      {loading && !model.rows.length ? <p role="status">{t("history.loading")}</p> : !model.rows.length ? !error && !loadError && <p>{t("history.empty")}</p> : rows.map((row, index) => {
        const available = availability[row.id] === null;
        const reason = availability[row.id];
        const undone = row.undone && !available;
        const instruction = instructionFor(row);
        const effort = row.turn.inference
          ? row.turn.inference.thinkingEffort ? t(`app.effort.${row.turn.inference.thinkingEffort}`) : t("app.providerDefault")
          : t("history.notRecorded");
        return <article className={`session-history-entry${selected?.id === row.id ? " is-selected" : ""}`} key={row.id} aria-label={t("history.edit", { num: model.rows.length - index })}>
          <div className="session-history-entry-heading">
            <span>{t("history.edit", { num: model.rows.length - index })} · {providerNames[row.turn.provider]} · {row.turn.model || t(row.turn.inference ? "app.providerDefault" : "history.notRecorded")} · {t("app.effort")}: {effort}{undone && ` · ${t("history.undone")}`}</span>
            {row.edit && <time dateTime={new Date(row.edit.createdAt).toISOString()}>{new Date(row.edit.createdAt).toLocaleString(locale)}</time>}
          </div>
          <button type="button" className="session-history-summary" id={`history-summary-${row.id}`} aria-expanded={selected?.id === row.id} aria-controls={selected?.id === row.id ? "history-change-details" : undefined} onClick={() => setExpanded(selected?.id === row.id ? undefined : row.id)}>
            {instruction.slice(0, 160) || t("history.details")}{instruction.length > 160 ? "…" : ""}
          </button>
          <div className="session-history-entry-actions">
            <button type="button" className="bar-button icon-button" aria-label={t(pending === row.id ? "history.undoing" : "history.undo")} title={t(pending === row.id ? "history.undoing" : "history.undo")} aria-busy={pending === row.id} disabled={!available || locked || !!pending} onClick={() => void undo(row)}>{pending === row.id ? <span className="session-spinner" aria-hidden="true" /> : <IconUndo />}</button>
            {!undone && reason && <small>{t(reason as TranslationKey)}</small>}
          </div>
        </article>;
      })}
      {model.rows.length > limit && <button type="button" className="secondary" onClick={() => setLimit((value) => value + 50)}>{t("history.more")}</button>}
    </div>
    </div>
    {selected && <div className="session-history-bubble" id="history-change-details" role="region" aria-labelledby={`history-summary-${selected.id}`}>
      <div className="session-history-heading">
        <h3>{instructionFor(selected).slice(0, 160) || t("history.details")}{instructionFor(selected).length > 160 ? "…" : ""}</h3>
        <button type="button" className="bar-button icon-button" aria-label={t("history.closeDetails")} onClick={() => {
          setExpanded(undefined);
          document.getElementById(`history-summary-${selected.id}`)?.focus();
        }}><IconClose /></button>
      </div>
      <div className="session-history-bubble-content"><HistoryDetails row={selected} /></div>
    </div>}
  </section>;
}
