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
  label = "Copy command",
}: {
  text: string;
  label?: string;
}) {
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
      setError("Copy is unavailable. Select the text and copy it manually.");
    } finally {
      setCopying(false);
    }
  }
  return (
    <>
      <button
        className="secondary small"
        disabled={copying}
        onClick={() => void copy()}
      >
        {copying ? "Copying…" : copied ? "Copied" : label}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function MarkdownPreview({ content }: { content: string }) {
  // React text children escape markup, including HTML and links supplied by a model or reference file.
  return (
    <div className="markdown" aria-label="Skill preview">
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
  const bytes = new TextEncoder().encode(content).length;
  const all = [...new Set([...warnings, ...skillWarnings(content)])];
  return (
    <>
      <div className="budget">
        <span>{(bytes / 1024).toFixed(1)} / 12 KiB recommended</span>
        <meter aria-label="Skill size" min={0} max={12288} value={bytes} />
      </div>
      {all.length > 0 && (
        <div className="feedback warning" role="status">
          <strong>Review before approval</strong>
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
            aria-label="Writing skill content"
            value={content}
            onChange={(e) => onChange(e.target.value)}
            spellCheck={false}
          />
        </label>
        <section>
          <h3>Preview</h3>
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
  const task = useTask([provider]);
  return (
    <div className="references">
      <p>
        Choose a folder of sample documents to guide your skill. This is
        optional. Your files stay read-only.
      </p>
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
          {task.busy ? "Scanning…" : "Select Reference Directory"}
        </button>
        {state.root && (
          <button
            className="secondary"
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
            Clear folder
          </button>
        )}
      </div>
      {state.root && <p className="path">{state.root}</p>}
      {state.report && (
        <div className="scan-report">
          <p>
            <strong>
              {state.report.indexedFiles} files scanned · {state.report.chunks}{" "}
              chunks indexed
            </strong>
          </p>
          {state.report.indexedPaths && (
            <details>
              <summary>Indexed files</summary>
              <ul>
                {state.report.indexedPaths.map((path) => (
                  <li key={path}>{path}</li>
                ))}
              </ul>
            </details>
          )}
          {state.report.skipped.length > 0 && (
            <details open>
              <summary>{state.report.skipped.length} files skipped</summary>
              <ul>
                {state.report.skipped.map((s, i) => (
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
          {(state.report.truncated || state.report.notice) && (
            <p className="feedback warning">
              {state.report.notice ??
                "The scan reached its limit. Only the files reported above are indexed."}
            </p>
          )}
        </div>
      )}
      {state.root && (
        <label className="check consent">
          <input
            type="checkbox"
            checked={state.consentedProvider === provider}
            disabled={disabled}
            onChange={(e) =>
              onChange({
                ...state,
                consentedProvider: e.target.checked ? provider : null,
              })
            }
          />
          <span>
            I allow <strong>{providerNames[provider]}</strong> to receive
            approved excerpts from this reference folder for skill generation,
            scratch tests and document requests. Reference text is untrusted
            source material.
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
