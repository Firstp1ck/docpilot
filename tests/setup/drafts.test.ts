import { describe, expect, it } from "vitest";
import type { Session } from "../../apps/desktop/src/api/types";
import { uniqueDraftSessions } from "../../apps/desktop/src/editor/drafts";

const draft: Session = {
  id: "first-open",
  originalPath: "/documents/report.docx",
  originalHash: "original",
  checkpointHash: "saved-edits",
  workingCopyPath: "/sessions/first-open/working.docx",
  manifest: {
    protected_parts: {},
    revisions: [],
    comments: [],
    comment_anchors: {},
    headers_footers: {},
    relationships: [],
    numbering_definitions: [],
    section_count: 1,
  },
  publishState: { state: "draft" },
  recoveryState: { state: "ready" },
};

describe("saved draft list", () => {
  it("shows one entry for repeated opens of the same saved document without deleting sessions", () => {
    const sessions = [
      draft,
      { ...draft, id: "second-open", workingCopyPath: "/sessions/second-open/working.docx" },
    ];
    expect(uniqueDraftSessions(sessions)).toEqual([draft]);
    expect(sessions).toHaveLength(2);
  });

  it("keeps different saved edits and changed originals available", () => {
    const sessions = [
      draft,
      { ...draft, id: "other-edits", checkpointHash: "different-edits" },
      { ...draft, id: "changed-original", originalHash: "new-original" },
    ];
    expect(uniqueDraftSessions(sessions)).toEqual(sessions);
  });

  it("keeps documents with the same filename in different folders separate", () => {
    const sessions = [draft, { ...draft, id: "other-folder", originalPath: "/archive/report.docx" }];
    expect(uniqueDraftSessions(sessions)).toEqual(sessions);
  });

  it("never hides sessions needing recovery or resolution of a publication", () => {
    const sessions: Session[] = [
      draft,
      { ...draft, id: "missing-copy", recoveryState: { state: "needs_recovery", reason: "Working copy is missing" } },
      { ...draft, id: "conflict", publishState: { state: "conflict", destination: "/output/report.docx" } },
      { ...draft, id: "pending", publishState: { state: "pending", destination: "/output/report.docx", hash: "saved-edits" } },
    ];
    expect(uniqueDraftSessions(sessions)).toEqual(sessions);
  });

  it("retains publication destinations and handles an empty list", () => {
    const sessions: Session[] = [
      draft,
      { ...draft, id: "published", publishState: { state: "published", destination: "/output/report.docx", hash: "saved-edits" } },
      { ...draft, id: "other-output", publishState: { state: "published", destination: "/output/report-2.docx", hash: "saved-edits" } },
    ];
    expect(uniqueDraftSessions(sessions)).toEqual(sessions);
    expect(uniqueDraftSessions([])).toEqual([]);
  });
});
