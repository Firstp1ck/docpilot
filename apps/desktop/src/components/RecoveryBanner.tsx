import { filename, type Session } from "../api";
import { usePreferences } from "../preferences";
export function RecoveryBanner({
  sessions,
  onResume,
  onPrefetch,
  disabled,
}: {
  sessions: Session[];
  onResume: (id: string) => void;
  onPrefetch?: (id: string) => void;
  disabled: boolean;
}) {
  const { t } = usePreferences();
  const warnings = sessions.filter(
    (s) =>
      s.recoveryState.state === "needs_recovery" ||
      ["conflict", "pending"].includes(s.publishState.state),
  );
  const drafts = sessions.filter((s) => !warnings.includes(s));
  return (
    <>
      {drafts.length > 0 && (
        <section
          className="recovery feedback"
          aria-label={t("recovery.savedDrafts")}
        >
          <strong>{t("recovery.savedDrafts")}</strong>
          <p>{t("recovery.savedDraftsDesc")}</p>
          {drafts.map((session) => (
            <div className="recovery-row" key={session.id}>
              <span>
                {filename(session.originalPath)} · {t("recovery.savedCheckpoint")}
              </span>
              <button
                className="secondary"
                disabled={disabled}
                onPointerEnter={() => onPrefetch?.(session.id)}
                onFocus={() => onPrefetch?.(session.id)}
                onPointerDown={() => onPrefetch?.(session.id)}
                onClick={() => onResume(session.id)}
              >
                {t("recovery.resumeDraft")}
              </button>
            </div>
          ))}
        </section>
      )}
      {warnings.length > 0 && (
        <section
          className="recovery feedback warning"
          aria-label={t("recovery.draftRecovery")}
        >
          <strong>{t("recovery.draftRecovery")}</strong>
          <p>{t("recovery.originalsUntouched")}</p>
          {warnings.map((session) => (
            <div className="recovery-row" key={session.id}>
              <span>
                {filename(session.originalPath)} ·{" "}
                {session.recoveryState.state.replaceAll("_", " ")}
                {session.publishState.state === "pending"
                  ? ` · ${t("recovery.pending", { destination: session.publishState.destination })}`
                  : ""}
                {session.publishState.state === "conflict"
                  ? ` · ${t("recovery.conflict")}${session.publishState.reason ? `: ${session.publishState.reason}` : ""}`
                  : ""}
                {session.recoveryState.state === "needs_recovery"
                  ? `: ${session.recoveryState.reason}`
                  : ""}
              </span>
              {session.recoveryState.state === "needs_recovery" ? (
                <span>{t("recovery.reopenHint")}</span>
              ) : (
                <button
                  className="secondary"
                  disabled={disabled}
                  onClick={() => onResume(session.id)}
                >
                  {t("recovery.resumeDraft")}
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
