import { useEffect, useState } from "react";
import {
  api,
  message,
  providerNames,
  type ApprovedSkill,
  type Provider,
  type ProviderStatus,
  type SkillState,
  type ScanReport,
} from "./api";
import { EditorWorkspace } from "./components/EditorWorkspace";
import { scheduleSuperDocWarmup } from "./editor/SuperDocRuntime";
import { InferenceSettings } from "./components/InferenceSettings";
import { ProviderPanel } from "./components/ProviderPanel";
import { SkillWizard } from "./components/SkillWizard";
import { SkillManager } from "./components/SkillManager";
import { PromptTemplatesPanel } from "./components/PromptTemplatesPanel";
import {
  HeaderPreferences,
  ReferencePicker,
  type ReferenceState,
} from "./components/shared";
import { IconArrowLeft, IconClose } from "./components/icons";
import {
  PreferencesProvider,
  usePreferences,
  type AiPanelSide,
  type Locale,
  type ThemeMode,
} from "./preferences";
type View = "documents" | "skill" | "providers" | "references" | "templates" | "setup";
const tabs = ["providers", "skill", "references", "templates"] as const;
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
  const {
    theme,
    setTheme,
    locale,
    setLocale,
    trackAiChanges,
    setTrackAiChanges,
    aiPanelSide,
    setAiPanelSide,
    t,
  } = usePreferences();
  const labels = {
    providers: t("app.tab.providers"),
    skill: t("app.tab.skill"),
    references: t("app.tab.references"),
    templates: t("app.tab.templates"),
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
    scheduleSuperDocWarmup();
  }, []);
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
        const {
          referenceRoot: root,
          referenceAvailable,
          referenceConsentedProvider,
          referenceReport,
        } = diagnostics as {
          referenceRoot?: string | null;
          referenceAvailable?: boolean;
          referenceConsentedProvider?: Provider | null;
          referenceReport?: ScanReport | null;
        };
        if (root)
          setReferences({
            root,
            report: referenceReport ?? null,
            consentedProvider:
              referenceAvailable === false
                ? null
                : (referenceConsentedProvider ?? null),
            unavailable: referenceAvailable === false,
          });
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
                onShowDocuments={() => navigate("documents")}
                visible={view === "documents"}
              />
            </div>
            {view !== "documents" && (
              <header className="settings-bar">
                <button
                  type="button"
                  className="bar-button icon-button bar-utility"
                  aria-label={t("app.backToDocument")}
                  title={t("app.backToDocument")}
                  onClick={() => navigate("documents")}
                >
                  <IconArrowLeft />
                </button>
                <span className="bar-divider" aria-hidden="true" />
                <strong>
                  DocPilot · {settings ? t("app.settings") : t("app.setup")}
                </strong>
                <HeaderPreferences />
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
                  <label>
                    {t("app.aiPanelSide")}
                    <select
                      aria-label={t("app.aiPanelSide")}
                      value={aiPanelSide}
                      onChange={(e) =>
                        setAiPanelSide(e.target.value as AiPanelSide)
                      }
                    >
                      <option value="right">{t("app.side.right")}</option>
                      <option value="left">{t("app.side.left")}</option>
                    </select>
                  </label>
                  <div className="app-preference-toggle">
                    <label className="check">
                      <input
                        type="checkbox"
                        aria-describedby="track-ai-changes-description"
                        checked={trackAiChanges}
                        onChange={(e) => setTrackAiChanges(e.target.checked)}
                      />
                      {t("editor.trackChanges")}
                    </label>
                    <small id="track-ai-changes-description">
                      {t("app.trackAiChangesDesc")}
                    </small>
                  </div>
                </div>
                <div
                  role="tablist"
                  aria-label={t("app.settings")}
                  className="settings-tabs"
                  onKeyDown={(e) => {
                    const index = tabs.indexOf(view as (typeof tabs)[number]);
                    const next =
                      e.key === "ArrowRight"
                        ? (index + 1) % tabs.length
                        : e.key === "ArrowLeft"
                          ? (index + tabs.length - 1) % tabs.length
                          : e.key === "Home"
                            ? 0
                            : e.key === "End"
                              ? tabs.length - 1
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
                  <InferenceSettings provider={provider} />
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
                <section
                  role="tabpanel"
                  id="panel-templates"
                  aria-labelledby="tab-templates"
                  hidden={view !== "templates"}
                >
                  <PromptTemplatesPanel />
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
              type="button"
              className="bar-button icon-button notice-close"
              aria-label={t("app.dismissNotice")}
              title={t("app.dismissNotice")}
              onClick={() => setNotice("")}
            >
              <IconClose />
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
