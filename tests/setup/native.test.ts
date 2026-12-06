import { beforeEach, expect, it, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage?: unknown;
  },
}));
import { nativeBridge } from "../../apps/desktop/src/api/native";
import { newRequest } from "../../apps/desktop/src/api/types";
beforeEach(() => invoke.mockClear());
it("passes exact native command names, camelCase fields and a Channel for installation", async () => {
  const request = {
    ...newRequest("codex", "edit", "Clarify"),
    docId: "session",
  };
  await nativeBridge.call("request_proposal", { request });
  expect(invoke).toHaveBeenLastCalledWith("request_proposal", { request, progress: expect.objectContaining({ onmessage: expect.any(Function) }) });
  await nativeBridge.call("request_completion", { request });
  expect(invoke).toHaveBeenLastCalledWith("request_completion", { request, progress: expect.objectContaining({ onmessage: expect.any(Function) }) });
  const onProgress = vi.fn();
  await nativeBridge.call("request_proposal", { request, onProgress });
  const channel = (invoke.mock.calls.at(-1) as unknown as [string, { progress: { onmessage: (event: unknown) => void } }])[1].progress;
  channel.onmessage({ stage: "compacting", detail: "Compacting…" });
  expect(onProgress).toHaveBeenCalledWith({ stage: "compacting", detail: "Compacting…" });
  await nativeBridge.call("save_working_copy_bytes", {
    sessionId: "session",
    bytes: [1, 2],
  });
  expect(invoke).toHaveBeenLastCalledWith("save_working_copy_bytes", {
    sessionId: "session",
    bytes: [1, 2],
  });
  await nativeBridge.call("publish_reviewed_copy", {
    sessionId: "session",
    bytes: [1, 2],
  });
  expect(invoke).toHaveBeenLastCalledWith("publish_reviewed_copy", {
    sessionId: "session",
    bytes: [1, 2],
  });
  await nativeBridge.call("validate_skill_draft", { content: "draft" });
  expect(invoke).toHaveBeenLastCalledWith("validate_skill_draft", {
    content: "draft",
  });
  await nativeBridge.call("clear_reference_root");
  expect(invoke).toHaveBeenLastCalledWith("clear_reference_root", undefined);
  await nativeBridge.call("get_skill_state");
  expect(invoke).toHaveBeenLastCalledWith("get_skill_state", undefined);
  await nativeBridge.call("save_and_activate_skill", {
    content: "content",
    approved: true,
  });
  expect(invoke).toHaveBeenLastCalledWith("save_and_activate_skill", {
    content: "content",
    approved: true,
  });
  await nativeBridge.install("codex", "script", "install-1", null, vi.fn());
  expect(invoke).toHaveBeenLastCalledWith("install_provider", {
    provider: "codex",
    route: "script",
    requestId: "install-1",
    approvedDigest: null,
    progress: expect.objectContaining({ onmessage: expect.any(Function) }),
  });
});
