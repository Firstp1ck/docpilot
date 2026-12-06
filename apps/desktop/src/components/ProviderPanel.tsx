import { useEffect, useState } from "react";
import {
  api,
  providerNames,
  type InstallPlan,
  type InstallProgress,
  type InstallRoute,
  type Provider,
  type ProviderStatus,
} from "../api";
import { CopyButton, Feedback, SectionHeading, useTask } from "./shared";
export function ProviderPanel({
  statuses,
  onStatus,
  compact = false,
  checkingProviders = [],
}: {
  statuses: ProviderStatus[];
  onStatus: (status: ProviderStatus) => void;
  compact?: boolean;
  checkingProviders?: Provider[];
}) {
  const task = useTask();
  const [batchChecking, setBatchChecking] = useState<Provider[]>([]);
  async function checkAll() {
    await task.run(async (_, valid) => {
      const inspected = await api.call("inspect_providers");
      if (!valid()) return;
      inspected.forEach(onStatus);
      const targets = inspected.filter(
        (s) => s.installedVersion && s.authState !== "signed_out",
      );
      if (!targets.length) return;
      setBatchChecking(targets.map((s) => s.provider));
      await Promise.allSettled(
        targets.map(async (s) => {
          try {
            const next = await api.call("probe_provider", {
              provider: s.provider,
              requestId: crypto.randomUUID(),
            });
            if (valid()) onStatus(next);
          } catch {
            // Per-provider failure or cancellation is handled by backend status.
          } finally {
            setBatchChecking((old) => old.filter((p) => p !== s.provider));
          }
        }),
      );
    });
  }
  const activeChecking = new Set([...checkingProviders, ...batchChecking]);
  const checkingAny =
    task.busy || batchChecking.length > 0 || checkingProviders.length > 0;
  return (
    <section aria-label="AI connections">
      {!compact ? (
        <SectionHeading
          title="AI connections"
          description="Install a command-line AI tool, sign in, then check all connections at once. Your company may manage installation for you."
        >
          <button disabled={checkingAny} onClick={() => void checkAll()}>
            {checkingAny ? "Checking connections…" : "Check connections"}
          </button>
        </SectionHeading>
      ) : (
        <div className="actions" style={{ marginBottom: "12px" }}>
          <button disabled={checkingAny} onClick={() => void checkAll()}>
            {checkingAny ? "Checking connections…" : "Check connections"}
          </button>
        </div>
      )}
      <Feedback error={task.error} />
      <div className={`provider-grid ${compact ? "compact" : ""}`}>
        {statuses.map((status) => (
          <ProviderCard
            key={status.provider}
            status={status}
            onStatus={onStatus}
            checking={activeChecking.has(status.provider)}
          />
        ))}
      </div>
    </section>
  );
}
function ProviderCard({
  status,
  onStatus,
  checking = false,
}: {
  status: ProviderStatus;
  onStatus: (status: ProviderStatus) => void;
  checking?: boolean;
}) {
  const [route, setRoute] = useState<InstallRoute>("native"),
    [plan, setPlan] = useState<InstallPlan>(),
    [digest, setDigest] = useState(""),
    [progress, setProgress] = useState<InstallProgress>();
  const [installId, setInstallId] = useState<string>();
  const task = useTask([status.provider, route]);
  const absent = !status.installedVersion;
  const needsUpdate =
    !absent &&
    (!!status.updateAvailable || status.healthState === "incompatible");
  const showInstallUi = absent || needsUpdate;
  useEffect(() => {
    if (!showInstallUi) {
      setPlan(undefined);
      return;
    }
    let live = true;
    setPlan(undefined);
    api
      .call("get_install_plan", { provider: status.provider, route })
      .then((value) => {
        if (live) setPlan(value);
      })
      .catch((error) => {
        if (live) task.setError(String(error.message ?? error));
      });
    return () => {
      live = false;
    };
  }, [status.provider, route, showInstallUi]);
  const provider = status.provider;
  return (
    <article className="provider-card" aria-label={providerNames[provider]}>
      <div className="provider-title">
        <span className="provider-icon" aria-hidden="true">
          {provider === "claude" ? "C" : provider === "codex" ? "O" : "A"}
        </span>
        <div>
          <h3>{providerNames[provider]}</h3>
          <span className="muted">
            {status.installedVersion
              ? `Version ${status.installedVersion}`
              : "Not installed"}
          </span>
        </div>
      </div>
      <dl className="status-grid">
        <div>
          <dt>Sign-in</dt>
          <dd>
            {checking && status.authState === "unknown"
              ? "checking…"
              : status.authState.replaceAll("_", " ")}
          </dd>
        </div>
        <div>
          <dt>Service</dt>
          <dd>
            <span
              className={
                !checking && status.healthState === "ready"
                  ? "badge good"
                  : "badge"
              }
            >
              {checking ? "checking…" : status.healthState.replaceAll("_", " ")}
            </span>
          </dd>
        </div>
      </dl>
      <p className="muted status-detail">
        {checking
          ? "Checking connection…"
          : (status.detail ??
            (status.healthState === "ready"
              ? "Connection ready."
              : "Sign in, then click Check connections to qualify this CLI before sending company data."))}
      </p>
      <p className="timestamp">
        Last checked:{" "}
        {status.lastChecked
          ? new Date(status.lastChecked * 1000).toLocaleString()
          : "Never"}
      </p>
      {!checking &&
        status.authState !== "signed_in" &&
        status.healthState !== "ready" && (
        <>
          <div className="command">
            <code>{status.authCommand}</code>
            <CopyButton text={status.authCommand} label="Copy auth command" />
          </div>
          <div className="actions">
            <button
              className="secondary"
              disabled={task.busy || !status.installedVersion}
              onClick={() =>
                void task.run(async (_, valid) => {
                  await api.call("open_auth_terminal", { provider });
                  if (valid())
                    task.setNotice(
                      api.demo
                        ? "Demo: no terminal was opened. Use this command in the desktop app."
                        : "Sign in in the terminal, then click Check connections.",
                    );
                })
              }
            >
              Open Terminal
            </button>
          </div>
        </>
      )}
      {needsUpdate && (
        <div className="actions">
          <button
            disabled={task.busy}
            onClick={() =>
              void task.run(async (id, valid) => {
                const next = await api.call("update_provider", {
                  provider,
                  requestId: id,
                });
                if (valid()) {
                  onStatus(next);
                  task.setNotice(
                    "Update finished. Click Check connections to verify the updated CLI.",
                  );
                }
              })
            }
          >
            {task.busy && !installId ? "Updating…" : "Update CLI"}
          </button>
        </div>
      )}
      {showInstallUi && (
        <details className="install" open={absent}>
          <summary>
            {absent ? "Install CLI" : "Manual install or update route"}
          </summary>
          <p className="muted">
            Windows installation. On managed computers, ask IT to approve the
            route.
          </p>
          <label>
            Install route
            <select
              aria-label={`${providerNames[provider]} install route`}
              value={route}
              disabled={task.busy}
              onChange={(e) => setRoute(e.target.value as InstallRoute)}
            >
              <option value="native">Native installer</option>
              <option value="script">Verified script</option>
              {provider === "codex" && (
                <option value="npm">Managed Node / npm</option>
              )}
            </select>
          </label>
          {plan && (
            <>
              <div className="command-plan">
                <code>{plan.command.join(" ")}</code>
                {plan.scriptUrl && <p>{plan.scriptUrl}</p>}
                <CopyButton text={plan.command.join(" ")} />
              </div>
              {plan.requiresDigestApproval && (
                <label>
                  IT-approved SHA-256 digest
                  <input
                    value={digest}
                    onChange={(e) => setDigest(e.target.value)}
                    placeholder="Paste the approved digest"
                    spellCheck={false}
                  />
                  <small>
                    The script will run only when its digest matches. No
                    execution-policy changes.
                  </small>
                </label>
              )}
              <button
                disabled={task.busy}
                onClick={() =>
                  void task.run(async (id, valid) => {
                    setInstallId(id);
                    setProgress(undefined);
                    try {
                      const next = await api.install(
                        provider,
                        route,
                        id,
                        digest || null,
                        (event) => {
                          if (valid()) setProgress(event);
                        },
                      );
                      if (valid()) {
                        onStatus(next);
                        task.setNotice(
                          "Installation finished. Sign in, then click Check connections to qualify this CLI before sending company data.",
                        );
                      }
                    } finally {
                      if (valid()) setInstallId(undefined);
                    }
                  })
                }
              >
                Install CLI
              </button>
            </>
          )}
          {progress && (
            <div role="status" className="install-progress">
              <strong>{progress.stage}</strong>
              <p>{progress.detail}</p>
              {progress.digest && <code>{progress.digest}</code>}
            </div>
          )}
        </details>
      )}
      {task.busy && (
        <button
          className="secondary small"
          onClick={() => {
            task.cancel();
            setInstallId(undefined);
            task.setNotice(
              "Cancellation requested. Refresh status before trying again.",
            );
          }}
        >
          Cancel {installId ? "installation" : "connection action"}
        </button>
      )}
      <Feedback error={task.error} notice={task.notice} />
    </article>
  );
}
export function ProviderSelect({
  provider,
  onChange,
  disabled = false,
}: {
  provider: Provider;
  onChange: (provider: Provider) => void;
  disabled?: boolean;
}) {
  return (
    <label className="provider-select">
      AI provider
      <select
        aria-label="Active AI provider"
        value={provider}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as Provider)}
      >
        {Object.entries(providerNames).map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
