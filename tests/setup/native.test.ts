import { beforeEach, expect, it, vi } from "vitest";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  Channel: class {
    onmessage?: unknown;
  },
}));
import { decodeOpenedDocumentFrame, nativeBridge } from "../../apps/desktop/src/api/native";
import { newRequest } from "../../apps/desktop/src/api/types";
beforeEach(() => invoke.mockClear());

function encodeFrame(session: Record<string, unknown>, bytes: number[]): ArrayBuffer {
  const header = new TextEncoder().encode(JSON.stringify(session));
  const frame = new Uint8Array(4 + header.byteLength + bytes.length);
  new DataView(frame.buffer).setUint32(0, header.byteLength, true);
  frame.set(header, 4);
  frame.set(bytes, 4 + header.byteLength);
  return frame.buffer;
}

it("passes exact native command names, binary document IPC frames and Channels", async () => {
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

  // Binary open_document: empty buffer = cancelled (null), framed buffer = zero-copy Uint8Array
  invoke.mockResolvedValueOnce(new ArrayBuffer(0));
  expect(await nativeBridge.call("open_document")).toBeNull();
  const sampleSession = {
    id: "session-1",
    originalPath: "/docs/a.docx",
    originalHash: "abc",
    workingCopyPath: "/data/session-1/working.docx",
    checkpointHash: "abc",
    publishState: { state: "draft" },
    recoveryState: { state: "ready" },
  };
  invoke.mockResolvedValueOnce(encodeFrame(sampleSession, [80, 75, 3, 4]));
  const opened = await nativeBridge.call("open_document");
  expect(opened?.session).toEqual(sampleSession);
  expect(opened?.bytes).toBeInstanceOf(Uint8Array);
  expect([...(opened?.bytes ?? [])]).toEqual([80, 75, 3, 4]);

  invoke.mockResolvedValueOnce(encodeFrame(sampleSession, [1, 2, 3]));
  const resumed = await nativeBridge.call("resume_document", { sessionId: "session-1" });
  expect(invoke).toHaveBeenLastCalledWith("resume_document", { sessionId: "session-1" });
  expect([...resumed.bytes]).toEqual([1, 2, 3]);
  expect(decodeOpenedDocumentFrame(new ArrayBuffer(0))).toBeNull();

  await nativeBridge.call("save_working_copy_bytes", {
    sessionId: "session",
    bytes: new Uint8Array([1, 2]),
  });
  expect(invoke).toHaveBeenLastCalledWith(
    "save_working_copy_bytes",
    new Uint8Array([1, 2]),
    { headers: { "x-session-id": "session" } },
  );
  await nativeBridge.call("publish_reviewed_copy", {
    sessionId: "session",
    bytes: [1, 2],
  });
  expect(invoke).toHaveBeenLastCalledWith(
    "publish_reviewed_copy",
    new Uint8Array([1, 2]),
    { headers: { "x-session-id": "session" } },
  );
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
