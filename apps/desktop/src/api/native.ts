import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AiProgress,
  AiResponse,
  Bridge,
  Commands,
  DocumentBytes,
  FileDropEvent,
  InstallProgress,
  OpenedDocument,
  ProviderStatus,
  Session,
} from "./types";

const utf8Decoder = new TextDecoder();

function toUint8Array(bytes: DocumentBytes): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

/** Decode `[u32 LE metadata_len][Session JSON][raw DOCX bytes]` into a zero-copy view. */
export function decodeOpenedDocumentFrame(
  payload: ArrayBuffer | Uint8Array | OpenedDocument | null | undefined,
): OpenedDocument | null {
  if (payload == null) return null;
  if (!(payload instanceof ArrayBuffer) && !(payload instanceof Uint8Array)) {
    const raw = payload.bytes;
    return {
      session: payload.session,
      bytes: raw instanceof Uint8Array ? raw : new Uint8Array(raw),
    };
  }
  const view =
    payload instanceof Uint8Array
      ? payload
      : new Uint8Array(payload);
  if (view.byteLength === 0) return null;
  if (view.byteLength < 4) {
    throw new Error("Truncated binary document frame from native backend");
  }
  const headerLen = new DataView(
    view.buffer,
    view.byteOffset,
    view.byteLength,
  ).getUint32(0, true);
  if (4 + headerLen > view.byteLength) {
    throw new Error("Invalid binary document frame header length");
  }
  const session = JSON.parse(
    utf8Decoder.decode(view.subarray(4, 4 + headerLen)),
  ) as Session;
  const bytes = view.subarray(4 + headerLen);
  return { session, bytes };
}

export const nativeBridge: Bridge = {
  demo: false,
  call<K extends keyof Commands>(
    command: K,
    ...args: Commands[K][0] extends undefined ? [] : [Commands[K][0]]
  ) {
    if (command === "request_completion" || command === "request_proposal") {
      const { request, onProgress } = args[0] as Commands["request_proposal"][0];
      const progress = new Channel<AiProgress>();
      progress.onmessage = onProgress ?? (() => {});
      return invoke<Commands[K][1]>(command, { request, progress });
    }
    if (command === "open_document") {
      return invoke<ArrayBuffer>(command).then(
        decodeOpenedDocumentFrame,
      ) as Promise<Commands[K][1]>;
    }
    if (command === "resume_document") {
      return invoke<ArrayBuffer>(
        command,
        args[0] as Record<string, unknown>,
      ).then((frame) => {
        const opened = decodeOpenedDocumentFrame(frame);
        if (!opened) throw new Error("Empty document frame from native backend");
        return opened;
      }) as Promise<Commands[K][1]>;
    }
    if (
      command === "save_working_copy_bytes" ||
      command === "publish_reviewed_copy"
    ) {
      const { sessionId, bytes } = args[0] as Commands["save_working_copy_bytes"][0];
      return invoke<Commands[K][1]>(command, toUint8Array(bytes), {
        headers: { "x-session-id": sessionId },
      });
    }
    return invoke<Commands[K][1]>(
      command,
      args[0] as Record<string, unknown> | undefined,
    );
  },
  install(provider, route, requestId, approvedDigest, onProgress) {
    const progress = new Channel<InstallProgress>();
    progress.onmessage = onProgress;
    return invoke<ProviderStatus>("install_provider", {
      provider,
      route,
      requestId,
      approvedDigest,
      progress,
    });
  },
  generateSkillDraft(request, onProgress) {
    const progress = new Channel<AiProgress>();
    progress.onmessage = onProgress;
    return invoke<AiResponse>("generate_skill_draft", {
      request,
      progress,
    });
  },
  watchFileDrops(handler) {
    // Native drops arrive through Rust, which keeps the paths and sends only names, so the
    // webview needs neither file-system nor event-plugin permissions.
    // Drag and drop is optional: if the IPC channel cannot be set up, browsing still works,
    // so a failure here must not take the editor down with it.
    let active = true;
    try {
      const events = new Channel<FileDropEvent>();
      events.onmessage = (event) => {
        if (active) handler(event);
      };
      void invoke("watch_file_drops", { events }).catch(() => {});
    } catch {
      active = false;
    }
    return () => {
      active = false;
    };
  },
};
