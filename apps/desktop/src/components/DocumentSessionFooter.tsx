import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api, message, type SessionHistory, type BlockRemap, type SessionDecision, type ContextStatus, type Provider } from "../api";
import { captureDocumentContext } from "../editor/DocumentContext";
import type { EditorCore } from "../editor/EditorCore";
import { usePreferences } from "../preferences";
import { documentHistory, type HistoryRow } from "../editor/change-history";
import { IconChevronDown } from "./icons";

const DocumentChangeHistory = lazy(() =>
  import("./DocumentChangeHistory").then((m) => ({
    default: m.DocumentChangeHistory,
  })),
);

export function DocumentSessionFooter({ docId, provider, model, core, refresh, compacting, memoryError, retry, pendingDecisions, onUndo, onRedo, onJumpTo, onFocusChange, locked, visible, onExpand }: {
  docId: string;
  provider: Provider;
  model?: string;
  core?: EditorCore;
  refresh: number;
  compacting: boolean;
  memoryError: string;
  retry: () => void;
  pendingDecisions: SessionDecision[];
  onUndo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
  onRedo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
  onJumpTo: (row: HistoryRow, remaps: BlockRemap[]) => Promise<void>;
  onFocusChange?: (rowId?: string) => void;
  locked: boolean;
  visible: boolean;
  onExpand: () => void;
}) {
  const { t } = usePreferences();
  const [status, setStatus] = useState<ContextStatus>();
  const [error, setError] = useState("");
  const [updating, setUpdating] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<{ docId: string; data: SessionHistory }>();
  const [historyError, setHistoryError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyReload, setHistoryReload] = useState(0);
  const historyModel = useMemo(() => documentHistory(history?.docId === docId ? history.data : { turns: [], decisions: [] }, pendingDecisions), [docId, history, pendingDecisions]);
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => {
      setHistoryLoading(true);
      void api.call("get_session_history", { docId }).then((data) => {
        if (!disposed) { setHistory({ docId, data }); setHistoryError(""); }
      }).catch((e) => { if (!disposed) setHistoryError(message(e)); })
        .finally(() => { if (!disposed) setHistoryLoading(false); });
    }, 150);
    return () => { disposed = true; clearTimeout(timer); };
  }, [docId, refresh, historyReload]);
  const historyButton = useRef<HTMLButtonElement>(null);
  const footer = useRef<HTMLElement>(null);
  function closeHistory() { setHistoryOpen(false); historyButton.current?.focus(); }
  useEffect(() => { setHistoryOpen(false); }, [docId, visible]);
  useEffect(() => {
    if (!historyOpen) return;
    const dismiss = (e: PointerEvent) => { if (!footer.current?.contains(e.target as Node)) setHistoryOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setHistoryOpen(false); historyButton.current?.focus(); } };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [historyOpen]);
  useEffect(() => { setStatus(undefined); }, [docId, provider, model]);
  useEffect(() => {
    let disposed = false;
    let idleHandle: number | undefined;
    setUpdating(true);
    const runMeasure = () => {
      if (disposed || !core || compacting) return;
      void captureDocumentContext(core.doc)
        .then((fullDocument) => api.call("get_context_status", { docId, provider, model, context: { fullDocument } }))
        .then((next) => { if (!disposed) { setStatus(next); setError(""); } })
        .catch((e) => { if (!disposed) setError(message(e)); })
        .finally(() => { if (!disposed) setUpdating(false); });
    };
    // Defer the full-document Markdown projection until after initial post-open interaction
    // settles so opening a large document and immediately selecting or opening chat stays smooth.
    const timer = setTimeout(() => {
      if (disposed) return;
      const ric = (window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }).requestIdleCallback;
      if (ric) {
        idleHandle = ric(runMeasure, { timeout: 800 });
      } else {
        runMeasure();
      }
    }, 1200);
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (idleHandle !== undefined) {
        const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
        cic?.(idleHandle);
      }
    };
  }, [docId, provider, model, core, refresh, compacting]);
  const number = (n: number) => n.toLocaleString();
  const percent = status?.contextWindow ? status.usedTokens / status.contextWindow * 100 : undefined;
  const reported = status?.lastUsage;
  const detail = status ? `${status.model}. ${t("session.estimateHelp")}${reported ? ` ${t("session.reported", { input: number(reported.inputTokens), output: number(reported.outputTokens) })}` : ""}` : error;
  return <footer ref={footer} className={`document-footer${historyOpen ? " history-open" : ""}`} role="contentinfo" aria-label={t("session.footer")}>
    <button ref={historyButton} type="button" className="session-history" title={t("session.historyHelp")} aria-expanded={historyOpen} aria-controls="document-change-history" onClick={() => { if (historyOpen) closeHistory(); else { onExpand(); setHistoryOpen(true); } }}>
      {t("session.documentSession")}{history?.docId === docId ? ` · ${t(historyModel.rows.length === 1 ? "session.oneChange" : "session.entries", { count: historyModel.rows.length })}` : ""}<IconChevronDown className={historyOpen ? "history-chevron open" : "history-chevron"} />
    </button>
    {historyOpen && <Suspense fallback={null}><DocumentChangeHistory key={docId} core={core} refresh={refresh} model={historyModel} loading={historyLoading} loadError={historyError} retryHistory={() => setHistoryReload((value) => value + 1)} locked={locked} close={closeHistory} onUndo={onUndo} onRedo={onRedo} onJumpTo={onJumpTo} onFocusChange={onFocusChange} /></Suspense>}
    <div className="session-context" aria-live="polite">
      {memoryError ? <button className="session-retry" title={memoryError} onClick={retry}>{t("session.retry")}</button> : null}
      <span title={detail} aria-label={t("session.usage")} aria-busy={updating}>
        {error ? t("session.unavailable") : status ? `${t("session.context")} ${status.estimated ? "~" : ""}${number(status.usedTokens)} / ${status.contextWindow ? number(status.contextWindow) : t("session.unknown")} ${t("session.tokens")}${percent === undefined ? "" : ` · ${percent.toFixed(1)}%`}` : t("session.measuring")}
      </span>
      {percent !== undefined && <meter min={0} max={100} value={Math.min(100,percent)} aria-label={t("session.usage")} />}
      {compacting ? <span className="session-compacting"><span className="session-spinner" aria-hidden="true" />{t("session.compacting")}</span> : null}
    </div>
  </footer>;
}
