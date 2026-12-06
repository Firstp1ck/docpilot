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
import { usePreferences, type TranslationKey } from "../preferences";
import { IconRefresh, IconTerminal } from "./icons";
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
  const { t } = usePreferences();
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
    <section aria-label={t("providers.sectionAria")}>
      {!compact ? (
        <SectionHeading
          title={t("providers.title")}
          description={t("providers.description")}
        >
          <button
            className="btn-with-icon"
            disabled={checkingAny}
            onClick={() => void checkAll()}
          >
            <IconRefresh className={checkingAny ? "spin" : undefined} />
            <span>
              {checkingAny ? t("providers.checking") : t("providers.check")}
            </span>
          </button>
        </SectionHeading>
      ) : (
        <div className="actions" style={{ marginBottom: "12px" }}>
          <button
            className="btn-with-icon"
            disabled={checkingAny}
            onClick={() => void checkAll()}
          >
            <IconRefresh className={checkingAny ? "spin" : undefined} />
            <span>
              {checkingAny ? t("providers.checking") : t("providers.check")}
            </span>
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
  const { t, locale } = usePreferences();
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
  const authKey = `providers.auth.${status.authState}` as TranslationKey;
  const healthKey = `providers.health.${status.healthState}` as TranslationKey;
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
              ? t("providers.version", { version: status.installedVersion })
              : t("providers.notInstalled")}
          </span>
        </div>
      </div>
      <dl className="status-grid">
        <div>
          <dt>{t("providers.signIn")}</dt>
          <dd>
            {checking && status.authState === "unknown"
              ? t("providers.checkingShort")
              : t(authKey)}
          </dd>
        </div>
        <div>
          <dt>{t("providers.service")}</dt>
          <dd>
            <span
              className={
                !checking && status.healthState === "ready"
                  ? "badge good"
                  : "badge"
              }
            >
              {checking ? t("providers.checkingShort") : t(healthKey)}
            </span>
          </dd>
        </div>
      </dl>
      <p className="muted status-detail">
        {checking
          ? t("providers.checkingDetail")
          : (status.detail ??
            (status.healthState === "ready"
              ? t("providers.readyDetail")
              : t("providers.untestedDetail")))}
      </p>
      <p className="timestamp">
        {t("providers.lastChecked")}{" "}
        {status.lastChecked
          ? new Date(status.lastChecked * 1000).toLocaleString(
              locale === "de" ? "de-DE" : undefined,
            )
          : t("providers.never")}
      </p>
      {!checking &&
        status.authState !== "signed_in" &&
        status.healthState !== "ready" && (
          <div className="command">
            <code>{status.authCommand}</code>
            <div className="command-actions">
              <CopyButton
                text={status.authCommand}
                label={t("providers.copyAuth")}
              />
              <button
                type="button"
                className="secondary small icon-button"
                aria-label={t("providers.openTerminal")}
                title={t("providers.openTerminal")}
                disabled={task.busy || !status.installedVersion}
                onClick={() =>
                  void task.run(async (_, valid) => {
                    await api.call("open_auth_terminal", { provider });
                    if (valid())
                      task.setNotice(
                        api.demo
                          ? t("providers.demoTerminalNotice")
                          : t("providers.terminalNotice"),
                      );
                  })
                }
              >
                <IconTerminal />
              </button>
            </div>
          </div>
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
                  task.setNotice(t("providers.updateFinished"));
                }
              })
            }
          >
            {task.busy && !installId
              ? t("providers.updating")
              : t("providers.updateCli")}
          </button>
        </div>
      )}
      {showInstallUi && (
        <details className="install" open={absent}>
          <summary>
            {absent ? t("providers.installCli") : t("providers.manualInstall")}
          </summary>
          <p className="muted">{t("providers.windowsInstallNote")}</p>
          <label>
            {t("providers.installRoute")}
            <select
              aria-label={t("providers.installRouteAria", {
                provider: providerNames[provider],
              })}
              value={route}
              disabled={task.busy}
              onChange={(e) => setRoute(e.target.value as InstallRoute)}
            >
              <option value="native">{t("providers.route.native")}</option>
              <option value="script">{t("providers.route.script")}</option>
              {provider === "codex" && (
                <option value="npm">{t("providers.route.npm")}</option>
              )}
            </select>
          </label>
          {plan && (
            <>
              <div className="command-plan">
                <div className="command-plan-row">
                  <code>{plan.command.join(" ")}</code>
                  <CopyButton text={plan.command.join(" ")} />
                </div>
                {plan.scriptUrl && <p>{plan.scriptUrl}</p>}
              </div>
              {plan.requiresDigestApproval && (
                <label>
                  {t("providers.digestLabel")}
                  <input
                    value={digest}
                    onChange={(e) => setDigest(e.target.value)}
                    placeholder={t("providers.digestPlaceholder")}
                    spellCheck={false}
                  />
                  <small>{t("providers.digestHelp")}</small>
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
                        task.setNotice(t("providers.installFinished"));
                      }
                    } finally {
                      if (valid()) setInstallId(undefined);
                    }
                  })
                }
              >
                {t("providers.installCli")}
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
            task.setNotice(t("providers.cancelNotice"));
          }}
        >
          {installId ? t("providers.cancelInstall") : t("providers.cancelAction")}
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
  const { t } = usePreferences();
  return (
    <label className="provider-select">
      {t("providers.selectLabel")}
      <select
        aria-label={t("providers.selectAria")}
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
