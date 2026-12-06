import { filename, type Session } from "../api";
import { usePreferences } from "../preferences";

function splitMiddleFilename(name: string): { head: string; tail: string } {
  const chars = Array.from(name);
  if (chars.length <= 24) return { head: name, tail: "" };
  const tailLen = Math.min(18, Math.floor(chars.length / 3));
  return {
    head: chars.slice(0, chars.length - tailLen).join(""),
    tail: chars.slice(chars.length - tailLen).join(""),
  };
}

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
          {drafts.map((session) => {
            const name = filename(session.originalPath);
            const { head, tail } = splitMiddleFilename(name);
            return (
              <div className="recovery-row recovery-row-draft" key={session.id}>
                <button
                  type="button"
                  className="secondary draft-file-button"
                  title={name}
                  aria-label={name}
                  disabled={disabled}
                  onPointerEnter={() => onPrefetch?.(session.id)}
                  onFocus={() => onPrefetch?.(session.id)}
                  onPointerDown={() => onPrefetch?.(session.id)}
                  onClick={() => onResume(session.id)}
                >
                  <span className="draft-file-head">{head}</span>
                  {tail && <span className="draft-file-tail">{tail}</span>}
                </button>
              </div>
            );
          })}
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
