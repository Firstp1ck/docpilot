import { useEffect, useState } from "react";
import {
  api,
  message,
  providerNames,
  type ApprovedSkill,
  type Provider,
  type ProviderStatus,
  type SkillState,
} from "./api";
import { EditorWorkspace } from "./components/EditorWorkspace";
import { ProviderPanel } from "./components/ProviderPanel";
import { SkillWizard } from "./components/SkillWizard";
import { SkillManager } from "./components/SkillManager";
import { ReferencePicker, type ReferenceState } from "./components/shared";
import {
  PreferencesProvider,
  usePreferences,
  type Locale,
  type ThemeMode,
} from "./preferences";
type View = "documents" | "skill" | "providers" | "references" | "setup";
const tabs = ["providers", "skill", "references"] as const;
function hashView(): View | undefined {
  const value = location.hash.slice(1) as View;
  return ["documents", ...tabs, "setup"].includes(value) ? value : undefined;
}
export function App() {
  return (
    <PreferencesProvider>
      <AppShell />
    </PreferencesProvider>
  );
}
function AppShell() {
  const { theme, setTheme, locale, setLocale, t } = usePreferences();
  const labels = {
    providers: t("app.tab.providers"),
    skill: t("app.tab.skill"),
    references: t("app.tab.references"),
  };
  const [skill, setSkill] = useState<SkillState>(),
    [statuses, setStatuses] = useState<ProviderStatus[]>([]),
    [checkingProviders, setCheckingProviders] = useState<Provider[]>([]),
    [provider, setProvider] = useState<Provider>("claude"),
    [view, setView] = useState<View>("documents"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [references, setReferences] = useState<ReferenceState>({
    root: null,
    report: null,
    consentedProvider: null,
  });
  const [wizardKey, setWizardKey] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([
      api.call("get_skill_state"),
      api.call("inspect_providers"),
      api.call("get_diagnostics"),
      api.call("get_default_provider"),
    ])
      .then(([skill, statuses, diagnostics, preference]) => {
        if (!live) return;
        setSkill(skill);
        setStatuses(statuses);
        setProvider(preference);
        const root = (diagnostics as { referenceRoot?: string | null })
          .referenceRoot;
        if (root)
          setReferences({ root, report: null, consentedProvider: null });
        setView(hashView() ?? (skill.active ? "documents" : "setup"));
        if (!api.demo) {
          const candidates = statuses.filter(
            (s) =>
              s.installedVersion &&
              s.authState !== "signed_out" &&
              s.healthState === "untested",
          );
          if (candidates.length > 0) {
            setCheckingProviders(candidates.map((s) => s.provider));
            void Promise.allSettled(
              candidates.map(async (s) => {
                try {
                  const checked = await api.call("probe_provider", {
                    provider: s.provider,
                    requestId: crypto.randomUUID(),
                  });
                  if (live) {
                    setStatuses((old) =>
                      old.map((item) =>
                        item.provider === checked.provider ? checked : item,
                      ),
                    );
                  }
                } catch {
                  // Ignore cancelled/superseded startup probes; individual status cards allow manual retries.
                } finally {
                  if (live) {
                    setCheckingProviders((old) =>
                      old.filter((p) => p !== s.provider),
                    );
                  }
                }
              }),
            );
          }
        }
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const change = () => {
      const next = hashView();
      if (next) setView(next);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  function navigate(next: View) {
    location.hash = next;
    setView(next);
  }
  async function changeProvider(next: Provider) {
    try {
      await api.call("set_default_provider", { provider: next });
      setProvider(next);
    } catch (e) {
      setNotice(t("app.providerSaveError", { error: message(e) }));
    }
  }
  function onStatus(status: ProviderStatus) {
    setStatuses((old) =>
      old.map((s) => (s.provider === status.provider ? status : s)),
    );
  }
  async function onActivate(approved: ApprovedSkill) {
    setSkill((old) => ({
      active: approved,
      canRollback: !!old?.active || !!old?.canRollback,
    }));
    setSkill(await api.call("get_skill_state"));
    setNotice(
      t("app.skillActivatedNotice", { hash: approved.skillHash.slice(0, 12) }),
    );
    if (view === "setup") navigate("documents");
  }
  function regenerate() {
    setWizardKey((n) => n + 1);
    navigate("setup");
  }
  const props = skill
    ? {
        provider,
        onProvider: changeProvider,
        skill,
        onActivate,
        references,
        onReferences: setReferences,
        statuses,
      }
    : undefined;
  const settings = tabs.includes(view as (typeof tabs)[number]);
  return (
    <div className="app">
      <a href="#main-content" className="skip-link">
        {t("app.skipToContent")}
      </a>
      <main id="main-content">
        {error ? (
          <div role="alert" className="page feedback error">
            {t("app.loadError")} {error}
            <button onClick={() => location.reload()}>{t("app.retry")}</button>
          </div>
        ) : !props ? (
          <p className="page" role="status">
            {t("app.opening")}
          </p>
        ) : (
          <>
            <div
              className={
                view !== "documents" ? "inactive-workspace" : undefined
              }
              aria-hidden={view !== "documents"}
              inert={view !== "documents"}
            >
              <EditorWorkspace
                skill={props.skill}
                provider={provider}
                references={references}
                connectionReady={
                  api.demo ||
                  statuses.some(
                    (status) =>
                      status.provider === provider &&
                      status.healthState === "ready",
                  )
                }
                onSetup={() => navigate(skill?.active ? "skill" : "setup")}
                onSettings={() => navigate("providers")}
                onSharing={() => navigate("references")}
                visible={view === "documents"}
              />
            </div>
            {view !== "documents" && (
              <header className="settings-bar">
                <button
                  className="secondary"
                  onClick={() => navigate("documents")}
                >
                  {t("app.backToDocument")}
                </button>
                <strong>
                  DocPilot · {settings ? t("app.settings") : t("app.setup")}
                </strong>
                {!settings && (
                  <div className="bar-preferences">
                    <div className="bar-select-wrap">
                      <svg
                        className="bar-select-icon"
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M13.5 9.8A5.5 5.5 0 0 1 6.2 2.5a5.5 5.5 0 1 0 7.3 7.3Z"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <select
                        aria-label={t("app.appearance")}
                        title={t("app.appearance")}
                        value={theme}
                        onChange={(e) => setTheme(e.target.value as ThemeMode)}
                      >
                        <option value="light">{t("app.theme.light")}</option>
                        <option value="dark">{t("app.theme.dark")}</option>
                        <option value="system">{t("app.theme.system")}</option>
                      </select>
                      <svg
                        className="bar-select-caret"
                        width="11"
                        height="11"
                        viewBox="0 0 12 12"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M3 4.5 6 7.5 9 4.5"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                    <div className="bar-select-wrap">
                      <svg
                        className="bar-select-icon"
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        aria-hidden="true"
                      >
                        <circle
                          cx="8"
                          cy="8"
                          r="6"
                          stroke="currentColor"
                          strokeWidth="1.4"
                        />
                        <path
                          d="M2.4 8h11.2M8 2c1.7 1.8 2.5 3.8 2.5 6S9.7 12.2 8 14C6.3 12.2 5.5 10.2 5.5 8S6.3 3.8 8 2Z"
                          stroke="currentColor"
                          strokeWidth="1.2"
                        />
                      </svg>
                      <select
                        aria-label={t("app.language")}
                        title={t("app.language")}
                        value={locale}
                        onChange={(e) => setLocale(e.target.value as Locale)}
                      >
                        <option value="en">{t("app.lang.en")}</option>
                        <option value="de">{t("app.lang.de")}</option>
                      </select>
                      <svg
                        className="bar-select-caret"
                        width="11"
                        height="11"
                        viewBox="0 0 12 12"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M3 4.5 6 7.5 9 4.5"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                  </div>
                )}
              </header>
            )}
            {settings && (
              <div className="settings-view">
                <h1>{t("app.settings")}</h1>
                <div className="app-preferences">
                  <label>
                    {t("app.appearance")}
                    <select
                      aria-label={t("app.appearance")}
                      value={theme}
                      onChange={(e) => setTheme(e.target.value as ThemeMode)}
                    >
                      <option value="light">{t("app.theme.light")}</option>
                      <option value="dark">{t("app.theme.dark")}</option>
                      <option value="system">{t("app.theme.system")}</option>
                    </select>
                  </label>
                  <label>
                    {t("app.language")}
                    <select
                      aria-label={t("app.language")}
                      value={locale}
                      onChange={(e) => setLocale(e.target.value as Locale)}
                    >
                      <option value="en">{t("app.lang.en")}</option>
                      <option value="de">{t("app.lang.de")}</option>
                    </select>
                  </label>
                </div>
                <div
                  role="tablist"
                  aria-label={t("app.settings")}
                  className="settings-tabs"
                  onKeyDown={(e) => {
                    const index = tabs.indexOf(view as (typeof tabs)[number]);
                    const next =
                      e.key === "ArrowRight"
                        ? (index + 1) % 3
                        : e.key === "ArrowLeft"
                          ? (index + 2) % 3
                          : e.key === "Home"
                            ? 0
                            : e.key === "End"
                              ? 2
                              : -1;
                    if (next >= 0) {
                      e.preventDefault();
                      navigate(tabs[next]);
                      document.getElementById(`tab-${tabs[next]}`)?.focus();
                    }
                  }}
                >
                  {tabs.map((tab) => (
                    <button
                      key={tab}
                      id={`tab-${tab}`}
                      role="tab"
                      aria-selected={view === tab}
                      aria-controls={`panel-${tab}`}
                      tabIndex={view === tab ? 0 : -1}
                      onClick={() => navigate(tab)}
                    >
                      {labels[tab]}
                    </button>
                  ))}
                </div>
                <section
                  role="tabpanel"
                  id="panel-providers"
                  aria-labelledby="tab-providers"
                  hidden={view !== "providers"}
                >
                  <div className="default-provider">
                    <label>
                      {t("app.defaultProvider")}
                      <select
                        aria-label={t("app.defaultProvider")}
                        value={provider}
                        onChange={(e) =>
                          void changeProvider(e.target.value as Provider)
                        }
                      >
                        {(["claude", "codex", "agy"] as Provider[]).map((p) => (
                          <option key={p} value={p}>
                            {providerNames[p]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className="automatic-disclosure">
                    {t("app.autoDisclosure", {
                      provider: providerNames[provider],
                    })}
                  </p>
                  <ProviderPanel
                    statuses={statuses}
                    onStatus={onStatus}
                    checkingProviders={checkingProviders}
                  />
                </section>
                <section
                  role="tabpanel"
                  id="panel-skill"
                  aria-labelledby="tab-skill"
                  hidden={view !== "skill"}
                >
                  {skill?.active ? (
                    <SkillManager
                      key={skill.active.skillHash}
                      {...props}
                      onSetup={regenerate}
                    />
                  ) : (
                    <div className="page">
                      <h2>{t("app.createSkillHeading")}</h2>
                      <p>{t("app.createSkillDesc")}</p>
                      <button onClick={() => navigate("setup")}>
                        {t("app.createSkillButton")}
                      </button>
                    </div>
                  )}
                </section>
                <section
                  role="tabpanel"
                  id="panel-references"
                  aria-labelledby="tab-references"
                  hidden={view !== "references"}
                >
                  <h2>{t("app.referenceSharing")}</h2>
                  <ReferencePicker
                    state={references}
                    onChange={setReferences}
                    provider={provider}
                  />
                </section>
              </div>
            )}
            <div hidden={view !== "setup"}>
              <SkillWizard
                key={wizardKey}
                {...props}
                onStatus={onStatus}
                checkingProviders={checkingProviders}
                onSkip={() => navigate("documents")}
              />
            </div>
          </>
        )}
        {notice && (
          <div className="app-notice" role="status">
            {notice}
            <button
              className="text-button"
              aria-label={t("app.dismissNotice")}
              onClick={() => setNotice("")}
            >
              ×
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
