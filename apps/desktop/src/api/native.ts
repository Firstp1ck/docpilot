import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AiProgress,
  AiResponse,
  Bridge,
  Commands,
  InstallProgress,
  ProviderStatus,
} from "./types";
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
};
