import { filename, type Session } from "../api";
export function RecoveryBanner({
  sessions,
  onResume,
  disabled,
}: {
  sessions: Session[];
  onResume: (id: string) => void;
  disabled: boolean;
}) {
  const warnings = sessions.filter(
    (s) =>
      s.recoveryState.state === "needs_recovery" ||
      ["conflict", "pending"].includes(s.publishState.state),
  );
  const drafts = sessions.filter((s) => !warnings.includes(s));
  return (
    <>
      {drafts.length > 0 && (
        <section className="recovery feedback" aria-label="Saved drafts">
          <strong>Saved drafts</strong>
          <p>
            Resume a verified working checkpoint. Edits after that checkpoint
            are not saved.
          </p>
          {drafts.map((session) => (
            <div className="recovery-row" key={session.id}>
              <span>{filename(session.originalPath)} · saved checkpoint</span>
              <button
                className="secondary"
                disabled={disabled}
                onClick={() => onResume(session.id)}
              >
                Resume Draft
              </button>
            </div>
          ))}
        </section>
      )}
      {warnings.length > 0 && (
        <section
          className="recovery feedback warning"
          aria-label="Draft recovery"
        >
          <strong>Draft recovery</strong>
          <p>Your original files are untouched.</p>
          {warnings.map((session) => (
            <div className="recovery-row" key={session.id}>
              <span>
                {filename(session.originalPath)} ·{" "}
                {session.recoveryState.state.replaceAll("_", " ")}
                {session.publishState.state === "pending"
                  ? ` · publication pending: ${session.publishState.destination}. Resume the verified checkpoint before publishing again.`
                  : ""}
                {session.publishState.state === "conflict"
                  ? ` · destination conflict${session.publishState.reason ? `: ${session.publishState.reason}` : ""}`
                  : ""}
                {session.recoveryState.state === "needs_recovery"
                  ? `: ${session.recoveryState.reason}`
                  : ""}
              </span>
              {session.recoveryState.state === "needs_recovery" ? (
                <span>Use Open .docx to reopen the untouched original.</span>
              ) : (
                <button
                  className="secondary"
                  disabled={disabled}
                  onClick={() => onResume(session.id)}
                >
                  Resume Draft
                </button>
              )}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
