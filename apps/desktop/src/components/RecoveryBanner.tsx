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
  const interrupted = sessions.filter(
    (s) =>
      s.recoveryState.state !== "ready" ||
      ["conflict", "pending"].includes(s.publishState.state),
  );
  if (!interrupted.length) return null;
  return (
    <section className="recovery feedback warning" aria-label="Draft recovery">
      <strong>Continue a saved draft</strong>
      <p>
        Your original files are untouched. Resume a verified working checkpoint.
        Unsaved edits after that checkpoint cannot be recovered.
      </p>
      {interrupted.map((session) => (
        <div className="recovery-row" key={session.id}>
          <span>
            {filename(session.originalPath)} ·{" "}
            {session.recoveryState.state.replaceAll("_", " ")}
            {session.publishState.state === "conflict"
              ? " · destination conflict"
              : ""}
            {session.recoveryState.state === "needs_recovery"
              ? `: ${session.recoveryState.reason}`
              : ""}
          </span>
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
  );
}
