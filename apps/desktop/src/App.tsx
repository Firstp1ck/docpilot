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
type View = "documents" | "skill" | "providers" | "references" | "setup";
const tabs = ["providers", "skill", "references"] as const;
const labels = {
  providers: "AI provider",
  skill: "Writing skill",
  references: "Reference sharing",
};
function hashView(): View | undefined {
  const value = location.hash.slice(1) as View;
  return ["documents", ...tabs, "setup"].includes(value) ? value : undefined;
}
export function App() {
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
      setNotice(`Could not save default provider. ${message(e)}`);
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
    setNotice(`Writing skill activated · ${approved.skillHash.slice(0, 12)}`);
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
        Skip to content
      </a>
      <main id="main-content">
        {error ? (
          <div role="alert" className="page feedback error">
            Could not load DocPilot. {error}
            <button onClick={() => location.reload()}>Retry</button>
          </div>
        ) : !props ? (
          <p className="page" role="status">
            Opening DocPilot…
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
                  ← Back to document
                </button>
                <strong>DocPilot · {settings ? "Settings" : "Setup"}</strong>
              </header>
            )}
            {settings && (
              <div className="settings-view">
                <h1>Settings</h1>
                <div
                  role="tablist"
                  aria-label="Settings"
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
                      Default AI provider
                      <select
                        aria-label="Default AI provider"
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
                    Automatic suggestions send up to 1,500 preceding and 300
                    following characters at an ordinary body caret, plus your
                    approved writing skill, to {providerNames[provider]} after a
                    typing pause. Manual continuation sends the same context.
                    Reference sharing must be approved for this provider when a
                    folder is selected.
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
                      <h2>Create a writing skill</h2>
                      <p>
                        Approve writing and formatting guidance to enable AI.
                      </p>
                      <button onClick={() => navigate("setup")}>
                        Create writing skill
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
                  <h2>Reference sharing</h2>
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
              aria-label="Dismiss notification"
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
