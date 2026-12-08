import { useState } from "react";
import {
  api,
  providerNames,
  type Provider,
  type PiLogin,
  type ProviderStatus,
} from "../api";
import { usePreferences, type TranslationKey } from "../preferences";
import { IconRefresh, IconTerminal } from "./icons";
import { CopyButton, Feedback, SectionHeading, useTask } from "./shared";
const providerIcons: Record<Provider, string> = {
  claude: "C",
  codex: "O",
  agy: "A",
  pi: "P",
};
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
function PiLogins({ logins }: { logins: PiLogin[] }) {
  const { t } = usePreferences();
  const ordered = [...logins].sort(
    (a, b) => Number(b.state === "ready") - Number(a.state === "ready"),
  );
  const broken = ordered.filter((login) => login.state !== "ready");
  return (
    <section className="pi-logins" aria-label={t("providers.piLogins")}>
      <h4>{t("providers.piLogins")}</h4>
      {logins.length === 0 ? (
        <p className="muted">{t("providers.piNoLogins")}</p>
      ) : (
        <ul>
          {ordered.map((login) => (
            <li key={login.provider}>
              <span>{login.provider}</span>
              <span
                className={
                  login.state === "ready"
                    ? "badge good"
                    : login.state === "invalid"
                      ? "badge bad"
                      : "badge"
                }
              >
                {t(`providers.login.${login.state}` as TranslationKey)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {broken.length > 0 && (
        <div className="pi-login-fix">
          <p className="muted">{t("providers.piLoginFix")}</p>
          {broken.map((login) => {
            const command = `pi auth login ${login.provider}`;
            return (
              <div className="command" key={login.provider}>
                <code>{command}</code>
                <CopyButton
                  text={command}
                  label={t("providers.copyLoginFix", { provider: login.provider })}
                />
              </div>
            );
          })}
        </div>
      )}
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
  const task = useTask([status.provider]);
  const absent = !status.installedVersion;
  const needsUpdate =
    !absent &&
    (!!status.updateAvailable || status.healthState === "incompatible");
  // A missing CLI has no sign-in or service state yet; the card shows how to get one instead.
  const installCommand = status.executable ? null : status.installCommand;
  const showInstallUi = (absent && !installCommand) || needsUpdate;
  const provider = status.provider;
  const authKey = `providers.auth.${status.authState}` as TranslationKey;
  const healthKey = `providers.health.${status.healthState}` as TranslationKey;
  const showAuthCommand =
    !checking &&
    status.authState !== "signed_in" &&
    status.healthState !== "ready";
  const lastChecked = (
    <p className="timestamp">
      {t("providers.lastChecked")}{" "}
      {status.lastChecked
        ? new Date(status.lastChecked * 1000).toLocaleString(
            locale === "de" ? "de-DE" : undefined,
          )
        : t("providers.never")}
    </p>
  );
  return (
    <article className="provider-card" aria-label={providerNames[provider]}>
      <div className="provider-title">
        <span className="provider-icon" aria-hidden="true">
          {providerIcons[provider]}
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
      {installCommand ? (
        <>
          <p className="muted status-detail">{t("providers.missingGuide")}</p>
          <h4 className="setup-step">{t("providers.installStep")}</h4>
          <div className="command">
            <code>{installCommand}</code>
            <div className="command-actions">
              <CopyButton
                text={installCommand}
                label={t("providers.copyInstall")}
              />
            </div>
          </div>
          <h4 className="setup-step">{t("providers.signInStep")}</h4>
        </>
      ) : (
        <>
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
          {!checking && status.logins && <PiLogins logins={status.logins} />}
          {lastChecked}
        </>
      )}
      {(showAuthCommand || installCommand) && (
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
      {installCommand && lastChecked}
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
            {task.busy
              ? t("providers.updating")
              : t("providers.updateCli")}
          </button>
        </div>
      )}
      {showInstallUi && <p className="muted install">{t("providers.setupGuide")}</p>}
      {task.busy && (
        <button
          className="secondary small"
          onClick={() => {
            task.cancel();
            task.setNotice(t("providers.cancelNotice"));
          }}
        >
          {t("providers.cancelAction")}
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
