import type { Session } from "../api/types";

export function uniqueDraftSessions(sessions: Session[]): Session[] {
  const seen = new Set<string>();
  return sessions.filter((session) => {
    // Recovery problems need their own action even if their document bytes match.
    if (
      session.recoveryState.state === "needs_recovery" ||
      ["pending", "conflict"].includes(session.publishState.state)
    )
      return true;
    const key = JSON.stringify([
      session.originalPath,
      session.originalHash,
      session.checkpointHash,
      session.recoveryState.state,
      session.publishState.state,
      session.publishState.state === "published"
        ? [session.publishState.destination, session.publishState.hash]
        : null,
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
