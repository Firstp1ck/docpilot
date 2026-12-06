import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createDemoBridge,
  demoInstallPlan,
} from "../../apps/desktop/src/api/demo";
import {
  assertResponse,
  newRequest,
  type Provider,
} from "../../apps/desktop/src/api/types";
import {
  starterSkill,
  validateDemoSkill,
} from "../../apps/desktop/src/api/skill";
function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
  const load = async () => [
    ...(await readFile(
      new URL("../fixtures/docx/human-review.docx", import.meta.url),
    )),
  ];
  return {
    bridge: createDemoBridge(storage, load),
    restart: () => createDemoBridge(storage, load),
  };
}
describe("browser demo contracts, separately backed by the native backend suite", () => {
  it("requires human approval, canonical structure, exact normalized SHA-256 and rollback across restart", async () => {
    const { bridge, restart } = setup();
    const original = starterSkill();
    await expect(
      bridge.call("save_and_activate_skill", {
        content: original,
        approved: false,
      }),
    ).rejects.toMatchObject({ code: "approval" });
    await expect(
      bridge.call("save_and_activate_skill", {
        content: "bad",
        approved: true,
      }),
    ).rejects.toMatchObject({ code: "skill_frontmatter" });
    const first = await bridge.call("save_and_activate_skill", {
      content: original.replaceAll("\n", "\r\n"),
      approved: true,
    });
    expect(first.skillHash).toBe(
      createHash("sha256").update(original).digest("hex"),
    );
    const next = await bridge.call("save_and_activate_skill", {
      content: original + "\nUse concise sentences.\n",
      approved: true,
    });
    expect(next.skillHash).not.toBe(first.skillHash);
    expect((await restart().call("get_skill_state")).active).toEqual(next);
    expect((await restart().call("rollback_skill")).skillHash).toBe(
      first.skillHash,
    );
    expect((await restart().call("get_skill_state")).active?.content).toBe(
      original,
    );
  });
  it("warns rather than truncating a large skill, and flags personal information", async () => {
    const content =
      starterSkill() +
      "\ncontact@example.invalid ID-1234\n" +
      "x".repeat(13000);
    const skill = await validateDemoSkill(content);
    expect(skill.content).toBe(content);
    expect(skill.warnings.join(" ")).toMatch(/12 KiB/);
    expect(skill.warnings.join(" ")).toMatch(/email/);
    expect(skill.warnings.join(" ")).toMatch(/identifier/);
  });
  for (const provider of ["claude", "codex", "agy"] as Provider[]) {
    it(`${provider}: propagates approved hash, rejects bootstrap document AI and cancels on activation`, async () => {
      const { bridge } = setup();
      const opened = (await bridge.call("open_document"))!;
      await expect(
        bridge.call("request_completion", {
          request: {
            ...newRequest(provider, "autocomplete", "Continue"),
            docId: opened.session.id,
            blockId: "block",
            offset: 0,
          },
        }),
      ).rejects.toMatchObject({ code: "skill_required" });
      const skill = await bridge.call("save_and_activate_skill", {
        content: starterSkill(),
        approved: true,
      });
      const request = {
        ...newRequest(provider, "autocomplete", "Continue"),
        docId: opened.session.id,
        blockId: "block",
        offset: 0,
        context: { preceding: "A", following: "" },
      };
      const response = await bridge.call("request_completion", { request });
      assertResponse(response, request, skill.skillHash);
      expect(response.output).toMatchObject({ suffix: " Continue carefully." });
      expect(() =>
        assertResponse(
          { ...response, skillHash: "stale" },
          request,
          skill.skillHash,
        ),
      ).toThrow(/changed/);
      const pending = bridge.call("request_completion", {
        request: { ...request, requestId: crypto.randomUUID() },
      });
      const cancelled = expect(pending).rejects.toMatchObject({
        code: "cancelled",
      });
      await bridge.call("save_and_activate_skill", {
        content: starterSkill() + "\nA different rule.\n",
        approved: true,
      });
      await cancelled;
    });
  }
  it("discards an explicitly cancelled generation and its late response", async () => {
    const { bridge } = setup();
    await bridge.call("save_and_activate_skill", {
      content: starterSkill(),
      approved: true,
    });
    const request = newRequest("claude", "chat", "Ask");
    const pending = bridge.call("request_proposal", { request });
    const rejection = expect(pending).rejects.toMatchObject({
      code: "cancelled",
    });
    await bridge.call("cancel_request", { requestId: request.requestId });
    await rejection;
  });
  it("indexes references explicitly, exposes skip reasons and returns A+B citations without C", async () => {
    const { bridge } = setup();
    await expect(bridge.call("scan_references")).rejects.toMatchObject({
      code: "references",
    });
    await bridge.call("select_reference_root");
    const report = await bridge.call("scan_references");
    expect(report.skipped.map((s) => s.reason)).toContain("unextractable_pdf");
    expect(report.indexedPaths).toEqual(["A.md", "B.txt", "C.md"]);
    const checked = await bridge.call("validate_skill_draft", {
      content:
        starterSkill() +
        "\n# Release approval\nRelease approval requires review by the quality lead before publication.\n",
    });
    expect(checked.warnings.join(" ")).toMatch(/verbatim/);
    expect(report.skipped.map((s) => s.reason)).toContain(
      "symlink_or_reparse_point",
    );
    await bridge.call("save_and_activate_skill", {
      content: starterSkill(),
      approved: true,
    });
    const response = await bridge.call("request_proposal", {
      request: newRequest("codex", "research", "Release approval"),
    });
    expect(response.sources.map((s) => s.file)).toEqual(["A.md", "B.txt"]);
    expect(response.sources.map((s) => s.file)).not.toContain("C.md");
  });
  it("keeps independent provider status fields and canonical install routes", async () => {
    const { bridge } = setup();
    const initial = await bridge.call("inspect_providers");
    expect(initial[0]).toMatchObject({
      installedVersion: "demo-1.0",
      authState: "unknown",
      healthState: "untested",
    });
    const checked = await bridge.call("probe_provider", {
      provider: "agy",
      requestId: crypto.randomUUID(),
    });
    expect(checked).toMatchObject({
      authState: "signed_in",
      healthState: "ready",
    });
    expect(demoInstallPlan("codex", "native").scriptUrl).toBe("https://chatgpt.com/codex/install.ps1");
    expect(() => demoInstallPlan("codex", "npm" as never)).toThrow();
    const progress = vi.fn();
    await expect(
      bridge.install("codex", "script", crypto.randomUUID(), null, progress),
    ).rejects.toMatchObject({ code: "installer_integrity" });
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "integrity" }),
    );
  });
  it("retains exact opened bytes, checkpoints and recovered sessions across restart; reports collisions", async () => {
    const { bridge, restart } = setup();
    const opened = (await bridge.call("open_document"))!;
    const original = [...await readFile(new URL("../fixtures/docx/human-review.docx", import.meta.url))];
    expect(opened.bytes).toEqual(original);
    expect(opened.session.originalHash).toBe(createHash("sha256").update(new Uint8Array(original)).digest("hex"));
    const checkpoint = await bridge.call("save_working_copy_bytes", {
      sessionId: opened.session.id,
      bytes: opened.bytes,
    });
    expect(checkpoint.checkpointHash).toBe(opened.session.originalHash);
    const recovered = (await restart().call("list_sessions"))[0];
    expect(recovered.recoveryState.state).toBe("ready");
    expect(recovered.publishState.state).toBe("draft");
    expect(
      (await restart().call("resume_document", { sessionId: recovered.id }))
        .bytes,
    ).toEqual(opened.bytes);
    expect(
      (
        await bridge.call("publish_reviewed_copy", {
          sessionId: opened.session.id,
          bytes: opened.bytes,
        })
      )?.publishState.state,
    ).toBe("published");
    await expect(
      bridge.call("publish_reviewed_copy", {
        sessionId: opened.session.id,
        bytes: opened.bytes,
      }),
    ).rejects.toMatchObject({ code: "collision" });
  });
});

it("clearing the reference root removes diagnostics and blocks further scans", async () => {
  const { bridge } = setup();
  await bridge.call("select_reference_root");
  await bridge.call("scan_references");
  expect(await bridge.call("get_diagnostics")).toMatchObject({ referenceRoot: "Demo reference folder" });
  await bridge.call("clear_reference_root");
  expect(await bridge.call("get_diagnostics")).toMatchObject({ referenceRoot: null });
  await expect(bridge.call("scan_references")).rejects.toMatchObject({ code: "references" });
});

it("document conversation and idempotent decisions survive demo restart and source reopen", async () => {
  const { bridge, restart } = setup();
  await bridge.call("save_and_activate_skill", { content: starterSkill(), approved: true });
  const opened = (await bridge.call("open_document"))!;
  const request = { ...newRequest("claude","chat","Keep British spelling"), docId: opened.session.id };
  await bridge.call("request_proposal", { request });
  const decision = { eventId: "decision-1", requestId: request.requestId, outcome: "rejected" as const, targets: [] };
  await bridge.call("record_session_decision", { docId: opened.session.id, decision });
  await bridge.call("record_session_decision", { docId: opened.session.id, decision });
  const restored = restart();
  expect((await restored.call("open_document"))?.session.id).toBe(opened.session.id);
  const status = await restored.call("get_context_status", { docId: opened.session.id, provider: "codex", context: { fullDocument: "Current text" } });
  expect(status.entries).toBe(2);
  expect(status.usedTokens).toBeGreaterThan(0);
  await expect(restored.call("record_session_decision", { docId: opened.session.id, decision: { ...decision, eventId: "foreign", requestId: "unknown" } })).rejects.toMatchObject({ code: "agent_session" });
  await expect(restored.call("record_session_decision", { docId: opened.session.id, decision: { ...decision, outcome: "accepted" } })).rejects.toMatchObject({ code: "agent_session" });
});
