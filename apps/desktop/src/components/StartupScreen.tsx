import { useEffect, useId, useState } from "react";
import { usePreferences, type TranslationKey } from "../preferences";
import { IconCheck, IconClose, IconDocBrand } from "./icons";

export const startupSteps = ["interface", "settings", "skill", "providers"] as const;
export type StartupStep = (typeof startupSteps)[number];
export type StartupStepState = "pending" | "done" | "failed";
export type StartupProgress = Record<StartupStep, StartupStepState>;

const stepLabels: Record<StartupStep, TranslationKey> = {
  interface: "startup.step.interface",
  settings: "startup.step.settings",
  skill: "startup.step.skill",
  providers: "startup.step.providers",
};
const SLOW_PROVIDER_CHECK_MS = 3000;

/** Centered startup card with a progress bar and the state of each real startup step.
 *  `animateIn` plays the entrance only for the first frame, so the hand-over from the boot
 *  render to the app's own render does not replay it. A failure shows `error` with a retry. */
export function StartupScreen({
  progress,
  error,
  onRetry,
  animateIn = false,
}: {
  progress: StartupProgress;
  error?: string;
  onRetry?: () => void;
  animateIn?: boolean;
}) {
  const { t } = usePreferences();
  const titleId = useId();
  const providersPending = progress.providers === "pending";
  const [slowProviders, setSlowProviders] = useState(false);
  useEffect(() => {
    if (!providersPending) return;
    const timer = window.setTimeout(() => setSlowProviders(true), SLOW_PROVIDER_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [providersPending]);

  const total = startupSteps.length;
  const done = startupSteps.filter((step) => progress[step] === "done").length;
  const failed = startupSteps.find((step) => progress[step] === "failed");
  const current = failed ?? startupSteps.find((step) => progress[step] === "pending");
  const currentLabel = current ? t(stepLabels[current]) : t("startup.title");
  const count = t("startup.progress", { done, total });

  return (
    <div className="startup" data-state={error ? "failed" : "running"}>
      <section
        className="startup-card"
        aria-labelledby={titleId}
        data-enter={animateIn || undefined}
      >
        <header className="startup-header">
          <IconDocBrand size={44} />
          <div>
            <h1 id={titleId} className="startup-title">
              DocPilot
            </h1>
            <p className="startup-subtitle">{t("startup.title")}</p>
          </div>
        </header>
        <div
          className="startup-progress"
          role="progressbar"
          aria-label={t("startup.title")}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-valuetext={`${count}: ${currentLabel}`}
        >
          <span
            className="startup-progress-fill"
            style={{ width: `${(done / total) * 100}%` }}
          />
        </div>
        <p className="startup-status" role="status">
          <span>{error ? t("startup.stopped") : `${currentLabel}…`}</span>
          <span className="startup-count" aria-hidden="true">
            {done}/{total}
          </span>
        </p>
        <ol className="startup-steps">
          {startupSteps.map((step) => {
            const state = progress[step];
            return (
              <li key={step} data-state={state}>
                <span className="startup-step-icon" aria-hidden="true">
                  {state === "done" && <IconCheck size={11} />}
                  {state === "failed" && <IconClose size={10} />}
                </span>
                <span>{t(stepLabels[step])}</span>
                <span className="startup-sr">
                  {t(`startup.state.${state}`)}
                </span>
              </li>
            );
          })}
        </ol>
        {error ? (
          <div className="startup-error" role="alert">
            <p>
              {t("app.loadError")} {error}
            </p>
            {onRetry && (
              <button type="button" onClick={onRetry}>
                {t("app.retry")}
              </button>
            )}
          </div>
        ) : (
          slowProviders &&
          providersPending && (
            <p className="startup-hint">{t("startup.slowProviders")}</p>
          )
        )}
      </section>
    </div>
  );
}
