import { useEffect, useRef, useState } from "react";
import { api, message, type BlockRemap, type SessionDecision, type ContextStatus, type Provider } from "../api";
import { captureDocumentContext } from "../editor/DocumentContext";
import type { EditorCore } from "../editor/EditorCore";
import { usePreferences } from "../preferences";
import type { HistoryRow } from "../editor/change-history";
import { IconChevronDown } from "./icons";
import { DocumentChangeHistory } from "./DocumentChangeHistory";

export function DocumentSessionFooter({ docId, provider, model, core, refresh, compacting, memoryError, retry, pendingDecisions, onUndo, locked, visible, onExpand }: {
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
  locked: boolean;
  visible: boolean;
  onExpand: () => void;
}) {
  const { t } = usePreferences();
  const [status, setStatus] = useState<ContextStatus>();
  const [error, setError] = useState("");
  const [updating, setUpdating] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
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
    setUpdating(true);
    const timer = setTimeout(() => {
      if (!core || compacting) return;
      void captureDocumentContext(core.doc)
        .then((fullDocument) => api.call("get_context_status", { docId, provider, model, context: { fullDocument } }))
        .then((next) => { if (!disposed) { setStatus(next); setError(""); } })
        .catch((e) => { if (!disposed) setError(message(e)); })
        .finally(() => { if (!disposed) setUpdating(false); });
    }, 500);
    return () => { disposed = true; clearTimeout(timer); };
  }, [docId, provider, model, core, refresh, compacting]);
  const number = (n: number) => n.toLocaleString();
  const percent = status?.contextWindow ? status.usedTokens / status.contextWindow * 100 : undefined;
  const reported = status?.lastUsage;
  const detail = status ? `${status.model}. ${t("session.estimateHelp")}${reported ? ` ${t("session.reported", { input: number(reported.inputTokens), output: number(reported.outputTokens) })}` : ""}` : error;
  return <footer ref={footer} className={`document-footer${historyOpen ? " history-open" : ""}`} role="contentinfo" aria-label={t("session.footer")}>
    <button ref={historyButton} type="button" className="session-history" title={t("session.historyHelp")} aria-expanded={historyOpen} aria-controls="document-change-history" onClick={() => { if (historyOpen) closeHistory(); else { onExpand(); setHistoryOpen(true); } }}>
      {t("session.documentSession")}{status ? ` · ${t("session.entries", { count: status.entries })}` : ""}<IconChevronDown className={historyOpen ? "history-chevron open" : "history-chevron"} />
    </button>
    {historyOpen && <DocumentChangeHistory key={docId} docId={docId} core={core} refresh={refresh} pendingDecisions={pendingDecisions} locked={locked} close={closeHistory} onUndo={onUndo} />}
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
