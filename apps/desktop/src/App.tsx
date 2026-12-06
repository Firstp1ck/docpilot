import { useEffect, useState } from "react";
import {
  api,
  message,
  type ApprovedSkill,
  type Provider,
  type ProviderStatus,
  type SkillState,
} from "./api";
import { EditorWorkspace } from "./components/EditorWorkspace";
import { ProviderPanel } from "./components/ProviderPanel";
import { SkillWizard } from "./components/SkillWizard";
import { SkillManager } from "./components/SkillManager";
import type { ReferenceState } from "./components/shared";
type View = "documents" | "skill" | "providers" | "setup";
const views: View[] = ["documents", "skill", "providers", "setup"];
function hashView(): View | undefined {
  const value = location.hash.slice(1) as View;
  return views.includes(value) ? value : undefined;
}
export function App() {
  const [skill, setSkill] = useState<SkillState>(),
    [statuses, setStatuses] = useState<ProviderStatus[]>([]),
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
    ])
      .then(([skill, statuses, diagnostics]) => {
        if (live) {
          setSkill(skill);
          setStatuses(statuses);
          const root = (diagnostics as { referenceRoot?: string | null })
            .referenceRoot;
          if (root)
            setReferences({ root, report: null, consentedProvider: null });
          setView(hashView() ?? (skill.active ? "documents" : "setup"));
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
  function onStatus(status: ProviderStatus) {
    setStatuses((previous) =>
      previous.map((s) => (s.provider === status.provider ? status : s)),
    );
  }
  async function onActivate(approved: ApprovedSkill) {
    setSkill((previous) => ({
      active: approved,
      canRollback: !!previous?.active || !!previous?.canRollback,
    }));
    const state = await api.call("get_skill_state");
    setSkill(state);
    setNotice(`Writing skill activated · ${approved.skillHash.slice(0, 12)}`);
    if (view === "setup") navigate("documents");
  }
  const props = skill
    ? {
        provider,
        onProvider: setProvider,
        skill,
        onActivate,
        references,
        onReferences: setReferences,
        statuses,
      }
    : undefined;
  function setup() {
    navigate("setup");
  }
  function regenerate() {
    setWizardKey((n) => n + 1);
    navigate("setup");
  }
  return (
    <div className="app">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <header className="app-header">
        <a className="brand" href="#documents">
          <span className="brand-mark" aria-hidden="true">
            D<span>↗</span>
          </span>
          DocPilot
        </a>
        <nav aria-label="Main navigation">
          <a
            href="#documents"
            aria-current={view === "documents" ? "page" : undefined}
          >
            Documents
          </a>
          <a
            href="#skill"
            aria-current={
              view === "skill" || view === "setup" ? "page" : undefined
            }
          >
            Writing skill
          </a>
          <a
            href="#providers"
            aria-current={view === "providers" ? "page" : undefined}
          >
            AI connections
          </a>
        </nav>
        <span className="local-note">Your files stay on your computer</span>
      </header>
      {api.demo && (
        <div className="demo-banner">
          Browser demo · synthetic documents and simulated AI. Native file
          validation, CLI execution and disk recovery are available only in the
          desktop app.
        </div>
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
      <main id="main-content">
        {error ? (
          <div role="alert" className="page feedback error">
            Could not load DocPilot. {error}
            <button className="secondary" onClick={() => location.reload()}>
              Retry
            </button>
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
                onProvider={setProvider}
                references={references}
                onSetup={() => (skill?.active ? navigate("skill") : setup())}
                visible={view === "documents"}
              />
            </div>
            <div hidden={view !== "providers"} className="page">
              <ProviderPanel statuses={statuses} onStatus={onStatus} />
            </div>
            <div hidden={view !== "setup"}>
              <SkillWizard
                key={wizardKey}
                {...props}
                onStatus={onStatus}
                onSkip={() => navigate("documents")}
              />
            </div>
            <div hidden={view !== "skill"}>
              {skill?.active ? (
                <SkillManager
                  key={skill.active.skillHash}
                  {...props}
                  onSetup={regenerate}
                />
              ) : (
                <div className="page">
                  <h1>Create a writing skill</h1>
                  <p>
                    AI needs your approved writing and formatting guidance
                    before it can help.
                  </p>
                  <button onClick={setup}>Create writing skill</button>
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
