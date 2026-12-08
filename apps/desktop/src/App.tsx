import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import {
  api,
  message,
  providerNames,
  providers,
  type ApprovedSkill,
  type Provider,
  type ProviderStatus,
  type SkillState,
  type ScanReport,
} from "./api";
import { EditorWorkspace } from "./components/EditorWorkspace";
import {
  StartupScreen,
  type StartupProgress,
  type StartupStep,
} from "./components/StartupScreen";
import { scheduleSuperDocWarmup } from "./editor/SuperDocRuntime";
import { AgentActivityIndicator } from "./components/AgentActivityIndicator";
import {
  HeaderPreferences,
  ReferencePicker,
  type ReferenceState,
} from "./components/shared";

import {
  IconArrowLeft,
  IconClose,
  IconDocBrand,
  IconEdit,
  IconFolder,
  IconSliders,
  IconSparkles,
  IconTemplate,
} from "./components/icons";
import {
  PreferencesProvider,
  usePreferences,
  type AiPanelSide,
  type Locale,
  type ThemeMode,
} from "./preferences";

const InferenceSettings = lazy(() =>
  import("./components/InferenceSettings").then((m) => ({
    default: m.InferenceSettings,
  })),
);
const ProviderPanel = lazy(() =>
  import("./components/ProviderPanel").then((m) => ({
    default: m.ProviderPanel,
  })),
);
const SkillWizard = lazy(() =>
  import("./components/SkillWizard").then((m) => ({
    default: m.SkillWizard,
  })),
);
const SkillManager = lazy(() =>
  import("./components/SkillManager").then((m) => ({
    default: m.SkillManager,
  })),
);
const PromptTemplatesPanel = lazy(() =>
  import("./components/PromptTemplatesPanel").then((m) => ({
    default: m.PromptTemplatesPanel,
  })),
);
type View =
  | "documents"
  | "general"
  | "providers"
  | "skill"
  | "references"
  | "templates"
  | "setup";
const tabs = ["general", "providers", "skill", "references", "templates"] as const;
type SettingsTab = (typeof tabs)[number];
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
  const labels: Record<SettingsTab, string> = {
    general: t("app.tab.general"),
    providers: t("app.tab.providers"),
    skill: t("app.tab.skill"),
    references: t("app.tab.references"),
    templates: t("app.tab.templates"),
  };
  const tabIcons: Record<SettingsTab, ReactNode> = {
    general: <IconSliders size={15} />,
    providers: <IconSparkles size={15} />,
    skill: <IconEdit size={15} />,
    references: <IconFolder size={15} />,
    templates: <IconTemplate size={15} />,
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
  const [startup, setStartup] = useState<StartupProgress>({
    interface: "done",
    settings: "pending",
    skill: "pending",
    providers: "pending",
  });
  // The wizard loads lazily but stays mounted once shown, so leaving setup for Settings keeps
  // its step, notes and draft.
  const [setupVisited, setSetupVisited] = useState(false);
  if (view === "setup" && !setupVisited) setSetupVisited(true);
  useEffect(() => {
    scheduleSuperDocWarmup();
  }, []);
  useEffect(() => {
    let live = true;
    const track = <T,>(step: StartupStep, request: Promise<T>) =>
      request.then(
        (value) => {
          if (live) setStartup((old) => ({ ...old, [step]: "done" }));
          return value;
        },
        (error: unknown) => {
          if (live) setStartup((old) => ({ ...old, [step]: "failed" }));
          throw error;
        },
      );
    Promise.all([
      track("skill", api.call("get_skill_state")),
      track("providers", api.call("inspect_providers")),
      track(
        "settings",
        Promise.all([api.call("get_diagnostics"), api.call("get_default_provider")]),
      ),
    ])
      .then(([skill, statuses, [diagnostics, preference]]) => {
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
      systemPrompt: old?.systemPrompt ?? null,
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
  const settings = tabs.includes(view as SettingsTab);
  const activeTab: SettingsTab = settings ? (view as SettingsTab) : "general";
  useEffect(() => {
    if (!settings) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target && ["SELECT", "INPUT", "TEXTAREA"].includes(target.tagName)) return;
      e.preventDefault();
      navigate("documents");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settings]);
  // The workspace behind the modal is inert, so focus left on the gear button
  // would be lost; move it into the dialog on open and hand it back on close.
  useEffect(() => {
    if (!settings) return;
    if (!document.activeElement?.closest(".settings-modal"))
      document.getElementById(`tab-${activeTab}`)?.focus();
    return () => {
      const active = document.activeElement;
      if (!active || active === document.body)
        document.querySelector<HTMLElement>(".settings-button")?.focus();
    };
  }, [settings]);
  return (
    <div className="app">
      <a href="#main-content" className="skip-link">
        {t("app.skipToContent")}
      </a>
      <AgentActivityIndicator />
      <main id="main-content">
        {error || !props ? (
          <StartupScreen
            progress={startup}
            error={error || undefined}
            onRetry={() => location.reload()}
          />
        ) : (
          <>
            <div
              className={
                view === "setup" ? "inactive-workspace" : undefined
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
                onSettings={(tab = "general") => navigate(tab)}
                onSharing={() => navigate("references")}
                onShowDocuments={() => navigate("documents")}
                visible={view === "documents"}
              />
            </div>
            {view === "setup" && (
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
                  DocPilot · {t("app.setup")}
                </strong>
                <HeaderPreferences />
              </header>
            )}
            {settings && (
              <div
                className="settings-overlay"
                onMouseDown={(e) => {
                  if (e.target === e.currentTarget) navigate("documents");
                }}
              >
                <div
                  className="settings-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-label={t("app.settings")}
                >
                  <aside className="settings-sidebar">
                    <div className="settings-sidebar-brand">
                      <IconDocBrand size={18} />
                      <span>DocPilot</span>
                    </div>
                    <div
                      role="tablist"
                      aria-label={t("app.settings")}
                      aria-orientation="vertical"
                      className="settings-nav"
                      onKeyDown={(e) => {
                        const index = tabs.indexOf(activeTab);
                        const next =
                          e.key === "ArrowDown" || e.key === "ArrowRight"
                            ? (index + 1) % tabs.length
                            : e.key === "ArrowUp" || e.key === "ArrowLeft"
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
                      <button
                        type="button"
                        id="tab-general"
                        role="tab"
                        aria-selected={activeTab === "general"}
                        aria-controls="panel-general"
                        tabIndex={activeTab === "general" ? 0 : -1}
                        className="settings-nav-item"
                        onClick={() => navigate("general")}
                      >
                        {tabIcons.general}
                        <span>{labels.general}</span>
                      </button>
                      <div className="settings-nav-group" aria-hidden="true">
                        {t("app.settingsGroup.ai")}
                      </div>
                      {(["providers", "skill", "references", "templates"] as const).map(
                        (tab) => (
                          <button
                            type="button"
                            key={tab}
                            id={`tab-${tab}`}
                            role="tab"
                            aria-selected={activeTab === tab}
                            aria-controls={`panel-${tab}`}
                            tabIndex={activeTab === tab ? 0 : -1}
                            className="settings-nav-item"
                            onClick={() => navigate(tab)}
                          >
                            {tabIcons[tab]}
                            <span>{labels[tab]}</span>
                          </button>
                        ),
                      )}
                    </div>
                    <div className="settings-sidebar-footer">
                      <HeaderPreferences />
                    </div>
                  </aside>
                  <div className="settings-main">
                    <header className="settings-modal-header">
                      <h1 className="settings-breadcrumb">
                        <span className="settings-breadcrumb-root">
                          {t("app.settings")}
                        </span>
                        <span className="settings-breadcrumb-sep" aria-hidden="true">
                          /
                        </span>
                        <span className="settings-breadcrumb-current">
                          {labels[activeTab]}
                        </span>
                      </h1>
                      <div className="settings-modal-header-actions">
                        <HeaderPreferences className="settings-header-prefs" />
                        <button
                          type="button"
                          className="bar-button icon-button settings-close-btn"
                          aria-label={t("app.backToDocument")}
                          title={t("app.backToDocument")}
                          onClick={() => navigate("documents")}
                        >
                          <IconClose size={15} />
                        </button>
                      </div>
                    </header>
                    <div className="settings-modal-body">
                      <Suspense fallback={null}>
                      <section
                        role="tabpanel"
                        id="panel-general"
                        aria-labelledby="tab-general"
                        hidden={activeTab !== "general"}
                        className="settings-pane"
                      >
                        <div className="settings-group">
                          <h2 className="settings-group-title">
                            {t("app.settingsGroup.interface")}
                          </h2>
                          <div className="settings-card">
                            <div className="settings-row">
                              <div className="settings-row-copy">
                                <label htmlFor="settings-appearance">
                                  {t("app.appearance")}
                                </label>
                                <p>{t("app.appearanceDesc")}</p>
                              </div>
                              <div className="settings-row-control">
                                <select
                                  id="settings-appearance"
                                  aria-label={t("app.appearance")}
                                  value={theme}
                                  onChange={(e) =>
                                    setTheme(e.target.value as ThemeMode)
                                  }
                                >
                                  <option value="light">{t("app.theme.light")}</option>
                                  <option value="dark">{t("app.theme.dark")}</option>
                                  <option value="system">{t("app.theme.system")}</option>
                                </select>
                              </div>
                            </div>
                            <div className="settings-row">
                              <div className="settings-row-copy">
                                <label htmlFor="settings-language">
                                  {t("app.language")}
                                </label>
                                <p>{t("app.languageDesc")}</p>
                              </div>
                              <div className="settings-row-control">
                                <select
                                  id="settings-language"
                                  aria-label={t("app.language")}
                                  value={locale}
                                  onChange={(e) =>
                                    setLocale(e.target.value as Locale)
                                  }
                                >
                                  <option value="en">{t("app.lang.en")}</option>
                                  <option value="de">{t("app.lang.de")}</option>
                                </select>
                              </div>
                            </div>
                          </div>
                        </div>
                        <div className="settings-group">
                          <h2 className="settings-group-title">
                            {t("app.settingsGroup.editor")}
                          </h2>
                          <div className="settings-card">
                            <div className="settings-row">
                              <div className="settings-row-copy">
                                <label htmlFor="settings-ai-side">
                                  {t("app.aiPanelSide")}
                                </label>
                                <p>{t("app.aiPanelSideDesc")}</p>
                              </div>
                              <div className="settings-row-control">
                                <select
                                  id="settings-ai-side"
                                  aria-label={t("app.aiPanelSide")}
                                  value={aiPanelSide}
                                  onChange={(e) =>
                                    setAiPanelSide(e.target.value as AiPanelSide)
                                  }
                                >
                                  <option value="right">{t("app.side.right")}</option>
                                  <option value="left">{t("app.side.left")}</option>
                                </select>
                              </div>
                            </div>
                            <div className="settings-row">
                              <div className="settings-row-copy">
                                <label htmlFor="settings-track-changes">
                                  {t("editor.trackChanges")}
                                </label>
                                <p id="track-ai-changes-description">
                                  {t("app.trackAiChangesDesc")}
                                </p>
                              </div>
                              <div className="settings-row-control">
                                <label className="settings-switch">
                                  <input
                                    id="settings-track-changes"
                                    type="checkbox"
                                    aria-label={t("editor.trackChanges")}
                                    aria-describedby="track-ai-changes-description"
                                    checked={trackAiChanges}
                                    onChange={(e) =>
                                      setTrackAiChanges(e.target.checked)
                                    }
                                  />
                                  <span className="settings-switch-track" aria-hidden="true">
                                    <span className="settings-switch-thumb" />
                                  </span>
                                </label>
                              </div>
                            </div>
                          </div>
                        </div>
                      </section>
                      <section
                        role="tabpanel"
                        id="panel-providers"
                        aria-labelledby="tab-providers"
                        hidden={activeTab !== "providers"}
                        className="settings-pane"
                      >
                        <div className="settings-group">
                          <div className="settings-card">
                            <div className="settings-row">
                              <div className="settings-row-copy">
                                <label htmlFor="settings-default-provider">
                                  {t("app.defaultProvider")}
                                </label>
                                <p>{t("app.defaultProviderDesc")}</p>
                              </div>
                              <div className="settings-row-control">
                                <select
                                  id="settings-default-provider"
                                  aria-label={t("app.defaultProvider")}
                                  value={provider}
                                  onChange={(e) =>
                                    void changeProvider(e.target.value as Provider)
                                  }
                                >
                                  {providers.map((p) => (
                                    <option key={p} value={p}>
                                      {providerNames[p]}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          </div>
                        </div>
                        <InferenceSettings
                          provider={provider}
                          logins={statuses.find((s) => s.provider === provider)?.logins}
                        />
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
                        hidden={activeTab !== "skill"}
                        className="settings-pane"
                      >
                        {skill?.active ? (
                          <SkillManager
                            key={skill.active.skillHash}
                            {...props}
                            onSetup={regenerate}
                            onSystemPrompt={(systemPrompt) =>
                              setSkill(
                                (old) => old && { ...old, systemPrompt },
                              )
                            }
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
                        hidden={activeTab !== "references"}
                        className="settings-pane"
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
                        hidden={activeTab !== "templates"}
                        className="settings-pane"
                      >
                        <PromptTemplatesPanel />
                      </section>
                      </Suspense>
                    </div>
                  </div>
                </div>
              </div>
            )}
            {setupVisited && (
              <div hidden={view !== "setup"}>
                <Suspense fallback={null}>
                  <SkillWizard
                    key={wizardKey}
                    {...props}
                    onStatus={onStatus}
                    checkingProviders={checkingProviders}
                    onSkip={() => navigate("documents")}
                  />
                </Suspense>
              </div>
            )}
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
