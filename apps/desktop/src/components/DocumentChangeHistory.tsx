import { useEffect, useMemo, useState } from "react";
import { api, message, providerNames, type BlockRemap, type HistoryBlock, type SessionDecision, type SessionHistory } from "../api";
import type { EditorCore } from "../editor/EditorCore";
import { documentHistory, inspectUndo, type HistoryRow } from "../editor/change-history";
import { usePreferences, type TranslationKey } from "../preferences";
import { IconClose } from "./icons";

function blockFormat(block?: HistoryBlock | null) {
  const node = block?.node as { kind?: string; paragraph?: {styleRef?: string}; heading?: {styleRef?: string}; list?: {styleRef?: string; items?: {marker?: string}[]} } | undefined;
  return { style: node?.paragraph?.styleRef ?? node?.heading?.styleRef ?? node?.list?.styleRef,
    marker: node?.kind === "list" ? node.list?.items?.map((item) => item.marker).filter(Boolean).slice(0, 3).join(" ") : undefined };
}
export function DocumentChangeHistory({ docId, core, refresh, pendingDecisions, locked, close, onUndo }: {
  docId: string; core?: EditorCore; refresh: number; pendingDecisions: SessionDecision[]; locked: boolean;
  close: () => void; onUndo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
}) {
  const { t, locale } = usePreferences();
  const [history, setHistory] = useState<SessionHistory>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState<string>();
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(50);
  const [availability, setAvailability] = useState<Record<string, string | null>>({});
  const model = useMemo(() => history ? documentHistory(history, pendingDecisions) : { rows: [], remaps: [] }, [history, pendingDecisions]);
  const rows = useMemo(() => model.rows.slice(0, limit), [model, limit]);
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => {
      setLoading(true);
      void api.call("get_session_history", { docId }).then((next) => {
      if (!disposed) { setHistory(next); setError(""); }
    }).catch((e) => { if (!disposed) setError(message(e)); })
      .finally(() => { if (!disposed) setLoading(false); });
    }, 150);
    return () => { disposed = true; clearTimeout(timer); };
  }, [docId, refresh, reload]);
  useEffect(() => {
    let disposed = false;
    setAvailability({});
    if (!core) return;
    const timer = setTimeout(() => {
      void Promise.all(rows.map(async (row) => [row.id, row.edit ? await inspectUndo(core.doc, row.edit, model.remaps) ?? null : "history.legacy"] as const))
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
  return <section className="session-history-panel" id="document-change-history" role="region" aria-label={t("history.title")} aria-busy={loading || !!pending}>
    <div className="session-history-heading">
      <h2>{t("history.title")}</h2>
      <button type="button" className="bar-button icon-button" aria-label={t("history.close")} onClick={close}><IconClose /></button>
    </div>
    <p className="session-history-help">{t("history.unsaved")}</p>
    {error && <div className="feedback error" role="alert">{error}<button type="button" onClick={() => setReload((n) => n + 1)}>{t("history.retry")}</button></div>}
    <div role="status" className="sr-only">{notice}</div>
    <div className="session-history-list">
      {loading && !history ? <p role="status">{t("history.loading")}</p> : !model.rows.length ? !error && <p>{t("history.empty")}</p> : rows.map((row, index) => {
        const available = availability[row.id] === null;
        const reason = availability[row.id];
        const undone = row.undone && !available;
        const after = row.edit?.after.map((block) => block.text).join("\n");
        const beforeFormat = blockFormat(row.edit?.before), afterFormat = blockFormat(row.edit?.after[0]);
        const formatting = row.edit?.operations.some((op) => op === "setParagraphStyle" || op === "setList");
        const formatLabel = (format: ReturnType<typeof blockFormat>) => t("history.style", { style: format.style ?? t("history.defaultStyle") }) + (format.marker ? ` · ${t("history.marker", { marker: format.marker })}` : "");
        const before = row.edit?.continuation
          ? after!.slice(0, row.edit.continuation.offset) + after!.slice(row.edit.continuation.offset + row.edit.continuation.suffix.length)
          : row.edit?.before?.text;
        return <article className="session-history-entry" key={row.id} aria-label={t("history.edit", { num: model.rows.length - index })}>
          <div className="session-history-entry-heading">
            <span>{t("history.edit", { num: model.rows.length - index })} · {providerNames[row.turn.provider]} · {t(undone ? "history.undone" : "history.applied")}</span>
            {row.edit && <time dateTime={new Date(row.edit.createdAt).toISOString()}>{new Date(row.edit.createdAt).toLocaleString(locale)}</time>}
          </div>
          <details>
            <summary>{row.turn.instruction.slice(0, 160) || t("history.details")}{row.turn.instruction.length > 160 ? "…" : ""}</summary>
            {row.turn.instruction.length > 160 && <p>{row.turn.instruction}</p>}
            {row.edit && <p>{[...new Set(row.edit.operations)].map((op) => t(`history.op.${op}` as TranslationKey)).join(" · ")}</p>}
            {row.edit && <div className="session-history-diff">
              <div><strong>{t("history.before")}</strong><p>{before ?? t("history.inserted")}</p>{formatting && <small>{formatLabel(beforeFormat)}</small>}</div>
              <div><strong>{t("history.after")}</strong><p>{after}</p>{formatting && <small>{formatLabel(afterFormat)}</small>}</div>
            </div>}
          </details>
          <div className="session-history-entry-actions">
            <button type="button" className="secondary" disabled={!available || locked || !!pending} onClick={() => void undo(row)}>{t(pending === row.id ? "history.undoing" : "history.undo")}</button>
            {!undone && reason && <small>{t(reason as TranslationKey)}</small>}
          </div>
        </article>;
      })}
      {model.rows.length > limit && <button type="button" className="secondary" onClick={() => setLimit((value) => value + 50)}>{t("history.more")}</button>}
    </div>
  </section>;
}
