import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  api,
  message,
  requestId,
  providerNames,
  type Provider,
  type ScanReport,
} from "../api";
import { skillWarnings } from "../api/skill";
import { usePreferences } from "../preferences";
import {
  IconCheck,
  IconCopy,
  IconMoon,
  IconSun,
  IconTrash,
} from "./icons";

export function HeaderPreferences({ className = "" }: { className?: string }) {
  const { resolvedTheme, setTheme, locale, setLocale, t } = usePreferences();
  const themeLabel =
    resolvedTheme === "dark" ? t("app.switchToLight") : t("app.switchToDark");
  const langLabel =
    locale === "en" ? t("app.switchToDe") : t("app.switchToEn");
  return (
    <div className={`bar-preferences ${className}`.trim()}>
      <button
        type="button"
        className="bar-button icon-button bar-utility"
        aria-label={themeLabel}
        title={themeLabel}
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      >
        {resolvedTheme === "dark" ? <IconSun /> : <IconMoon />}
      </button>
      <button
        type="button"
        className="bar-button icon-button bar-utility lang-button"
        aria-label={langLabel}
        title={langLabel}
        onClick={() => setLocale(locale === "en" ? "de" : "en")}
      >
        {locale.toUpperCase()}
      </button>
    </div>
  );
}

export function useTask(dependencies: unknown[] = []) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const current = useRef<{ id: string; epoch: number } | undefined>(undefined);
  const epoch = useRef(0);
  function cancel() {
    epoch.current++;
    const job = current.current;
    current.current = undefined;
    setBusy(false);
    if (job)
      void api
        .call("cancel_request", { requestId: job.id })
        .catch((e) => setError(message(e)));
  }
  useEffect(() => {
    cancel();
    return () => {
      epoch.current++;
      const job = current.current;
      current.current = undefined;
      if (job)
        void api.call("cancel_request", { requestId: job.id }).catch(() => {});
    };
  }, dependencies);
  async function run(
    work: (id: string, valid: () => boolean) => Promise<void>,
  ) {
    if (current.current) return;
    const job = { id: requestId(), epoch: epoch.current };
    current.current = job;
    setBusy(true);
    setError("");
    setNotice("");
    const valid = () => current.current === job && epoch.current === job.epoch;
    try {
      await work(job.id, valid);
    } catch (e) {
      if (valid()) setError(message(e));
    } finally {
      if (valid()) {
        current.current = undefined;
        setBusy(false);
      }
    }
  }
  return { busy, error, notice, run, cancel, setError, setNotice };
}
export function Feedback({
  error,
  notice,
}: {
  error?: string;
  notice?: string;
}) {
  return (
    <>
      {error && (
        <div role="alert" className="feedback error">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="feedback success">
          {notice}
        </div>
      )}
    </>
  );
}
export function CopyButton({
  text,
  label,
}: {
  text: string;
  label?: string;
}) {
  const { t } = usePreferences();
  const effectiveLabel = label ?? t("shared.copyCommand");
  const [copied, setCopied] = useState(false),
    [copying, setCopying] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    setCopied(false);
    setError("");
  }, [text]);
  async function copy() {
    if (copying) return;
    setCopying(true);
    setCopied(false);
    setError("");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError(t("shared.copyUnavailable"));
    } finally {
      setCopying(false);
    }
  }
  const statusLabel = copying
    ? t("shared.copying")
    : copied
      ? t("shared.copied")
      : effectiveLabel;
  return (
    <>
      <button
        type="button"
        className={`secondary small icon-button${copied ? " copied" : ""}`}
        aria-label={statusLabel}
        title={statusLabel}
        disabled={copying}
        onClick={() => void copy()}
      >
        {copied ? <IconCheck /> : <IconCopy />}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function MarkdownPreview({ content }: { content: string }) {
  const { t } = usePreferences();
  // React text children escape markup, including HTML and links supplied by a model or reference file.
  return (
    <div className="markdown" aria-label={t("shared.skillPreviewAria")}>
      {content.split("\n").map((line, i) => {
        if (line.startsWith("### ")) return <h4 key={i}>{line.slice(4)}</h4>;
        if (line.startsWith("## ")) return <h3 key={i}>{line.slice(3)}</h3>;
        if (line.startsWith("# ")) return <h2 key={i}>{line.slice(2)}</h2>;
        return line ? <p key={i}>{line}</p> : <br key={i} />;
      })}
    </div>
  );
}
export function SkillEditor({
  content,
  onChange,
  warnings = [],
  disabled = false,
}: {
  content: string;
  onChange: (value: string) => void;
  warnings?: string[];
  disabled?: boolean;
}) {
  const { t } = usePreferences();
  const bytes = new TextEncoder().encode(content).length;
  const all = [...new Set([...warnings, ...skillWarnings(content)])];
  return (
    <>
      <div className="budget">
        <span>{t("shared.budget", { kb: (bytes / 1024).toFixed(1) })}</span>
        <meter
          aria-label={t("shared.skillSize")}
          min={0}
          max={12288}
          value={bytes}
        />
      </div>
      {all.length > 0 && (
        <div className="feedback warning" role="status">
          <strong>{t("shared.reviewBeforeApproval")}</strong>
          <ul>
            {all.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="skill-split">
        <label>
          SKILL.md
          <textarea
            disabled={disabled}
            className="code skill-input"
            aria-label={t("shared.skillContentAria")}
            value={content}
            onChange={(e) => onChange(e.target.value)}
            spellCheck={false}
          />
        </label>
        <section>
          <h3>{t("shared.preview")}</h3>
          <MarkdownPreview content={content} />
        </section>
      </div>
    </>
  );
}
export interface ReferenceState {
  root: string | null;
  report: ScanReport | null;
  consentedProvider: Provider | null;
  unavailable?: boolean;
}
export function ReferencePicker({
  state,
  onChange,
  provider,
  disabled = false,
}: {
  state: ReferenceState;
  onChange: (value: ReferenceState) => void;
  provider: Provider;
  disabled?: boolean;
}) {
  const { t } = usePreferences();
  const task = useTask([provider]);
  return (
    <div className="references">
      <p>{t("shared.refIntro")}</p>
      <div className="reference-directory" role="status">
        <strong>{t("shared.currentRefDir")}</strong>
        <p className={state.root ? "path" : "muted"}>
          {state.root ?? t("shared.noRefDir")}
        </p>
      </div>
      {state.unavailable && (
        <p className="feedback warning">{t("shared.unavailableRefDir")}</p>
      )}
      <div className="actions">
        <button
          className="secondary"
          disabled={disabled || task.busy}
          onClick={() =>
            void task.run(async (_, valid) => {
              const root = await api.call("select_reference_root");
              if (!valid() || !root) return;
              onChange({ root, report: null, consentedProvider: null });
              const report = await api.call("scan_references");
              if (valid()) onChange({ root, report, consentedProvider: null });
            })
          }
        >
          {task.busy ? t("shared.scanning") : t("shared.selectRefDir")}
        </button>
        {state.root && (
          <button
            type="button"
            className="secondary icon-button-lg"
            aria-label={t("shared.clearFolder")}
            title={t("shared.clearFolder")}
            disabled={disabled || task.busy}
            onClick={() =>
              void task.run(async (_, valid) => {
                await api.call("clear_reference_root");
                if (valid())
                  onChange({
                    root: null,
                    report: null,
                    consentedProvider: null,
                  });
              })
            }
          >
            <IconTrash />
          </button>
        )}
      </div>
      {state.report && (() => {
        const report = state.report;
        const files =
          report.files ??
          (report.indexedPaths ?? []).map((file) => ({
            file,
            chunks: 0,
            indexedChars: 0,
            totalChars: 0,
            indexedPercent: 100,
            complete: !report.truncated,
          }));
        const unindexedSkipped = report.skipped.filter(
          (s) =>
            !s.file.startsWith(".") &&
            !s.file.startsWith("~$") &&
            s.reason !== "lock_file" &&
            !s.reason.toLowerCase().includes("truncated"),
        );
        const fullyIndexed =
          report.fullyIndexed ??
          (files.length > 0 &&
            !report.truncated &&
            unindexedSkipped.length === 0 &&
            files.every((f) => f.complete));
        const overallPercent =
          report.overallPercent ??
          (fullyIndexed
            ? 100
            : files.length + unindexedSkipped.length === 0
              ? 0
              : Math.min(
                  99,
                  Math.floor(
                    (files.reduce((sum, f) => sum + f.indexedPercent / 100, 0) /
                      (files.length + unindexedSkipped.length)) *
                      100,
                  ),
                ));
        const hasPartialFile = files.some((f) => !f.complete);
        return (
          <div className="scan-report">
            <div className="scan-report-head">
              <strong>
                {t("shared.scanSummary", {
                  files: report.indexedFiles,
                  chunks: report.chunks,
                })}
              </strong>
              {fullyIndexed ? (
                <span
                  className="scan-file-complete scan-overall-complete"
                  role="img"
                  aria-label={t("shared.fullyIndexed")}
                  title={t("shared.fullyIndexed")}
                >
                  <IconCheck size={15} />
                </span>
              ) : (
                <span
                  className="scan-badge scan-badge-partial"
                  title={t("shared.partiallyIndexed", {
                    percent: overallPercent,
                  })}
                >
                  {overallPercent}%
                </span>
              )}
            </div>
            {files.length > 0 && (
              <details open={hasPartialFile || files.length <= 8}>
                <summary>{t("shared.indexedFiles")}</summary>
                <ul>
                  {files.map((entry) => (
                    <li key={entry.file}>
                      <span className="scan-file-name">{entry.file}</span>
                      {entry.complete ? (
                        <span
                          className="scan-file-complete"
                          role="img"
                          aria-label={t("shared.fullyIndexed")}
                          title={t("shared.fileCompleteTitle", {
                            chunks: entry.chunks,
                          })}
                        >
                          <IconCheck size={14} />
                        </span>
                      ) : (
                        <span
                          className="scan-file-partial"
                          title={t("shared.filePartialTitle", {
                            percent: entry.indexedPercent,
                            indexed: entry.indexedChars.toLocaleString(),
                            total: entry.totalChars.toLocaleString(),
                          })}
                        >
                          {entry.indexedPercent}%
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {report.skipped.length > 0 && (
              <details open>
                <summary>
                  {t("shared.skippedFiles", {
                    count: report.skipped.length,
                  })}
                </summary>
                <ul>
                  {report.skipped.map((s, i) => (
                    <li key={i}>
                      <span>{s.file}</span>
                      <span className="muted">
                        {s.reason.replaceAll("_", " ")}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {(report.truncated || report.notice) && (
              <p className="feedback warning">
                {report.notice ?? t("shared.scanTruncated")}
              </p>
            )}
          </div>
        );
      })()}
      {state.root && (
        <label className="check consent">
          <input
            type="checkbox"
            checked={state.consentedProvider === provider}
            disabled={disabled || state.unavailable || task.busy}
            onChange={(e) => {
              const next = e.target.checked ? provider : null;
              onChange({
                ...state,
                consentedProvider: next,
              });
              void api
                .call("set_reference_consent", { provider: next })
                .catch(() => {
                  onChange(state);
                });
            }}
          />
          <span>
            {t("shared.consentPrefix")}
            <strong>{providerNames[provider]}</strong>
            {t("shared.consentSuffix")}
          </span>
        </label>
      )}
      <Feedback error={task.error} />
    </div>
  );
}
export function SectionHeading({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children}
    </div>
  );
}
