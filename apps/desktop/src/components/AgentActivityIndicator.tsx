import { useEffect, useState } from "react";
import { providerNames } from "../api";
import { useAgentActivity } from "../lib/agentActivity";
import { usePreferences, type TranslationKey } from "../preferences";
import { IconBrain } from "./icons";

// Autocomplete and quick answers often finish in a moment; waiting this long
// before showing keeps the indicator from flickering on every keystroke pause.
const showDelayMs = 250;

/** App-wide status pill that shows whenever any agent run is in flight. */
export function AgentActivityIndicator() {
  const runs = useAgentActivity();
  const { t } = usePreferences();
  const [visible, setVisible] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const active = runs.length > 0;

  useEffect(() => {
    if (!active) { setVisible(false); return; }
    const timer = setTimeout(() => setVisible(true), showDelayMs);
    return () => clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (!active || !visible) return null;
  const current = runs[runs.length - 1];
  const stage = current.stage === "compacting" ? t("activity.compacting")
    : current.stage === "references" ? t("activity.references")
    : t("activity.thinking");
  const task = t(`activity.action.${current.action}` as TranslationKey);
  const seconds = Math.max(0, Math.floor((now - current.startedAt) / 1000));
  return (
    <div className="agent-activity" role="status" aria-live="polite" aria-label={t("activity.label")}>
      <IconBrain size={16} className="agent-activity-icon" />
      <span className="agent-activity-stage">{stage}</span>
      <span className="agent-activity-task" title={current.summary || task}>
        {task}{current.summary ? <span className="agent-activity-summary">: {current.summary}</span> : null}
      </span>
      <span className="agent-activity-meta" aria-hidden="true">
        {providerNames[current.provider]}{current.model ? ` · ${current.model}` : ""} · {seconds}s
      </span>
      {runs.length > 1 && <span className="agent-activity-more">{t("activity.more", { count: runs.length - 1 })}</span>}
    </div>
  );
}
