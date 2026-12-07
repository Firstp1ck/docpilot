import { isTauri } from "@tauri-apps/api/core";
import { trackAgentBridge } from "../lib/agentActivity";
import { nativeBridge } from "./native";
import type { Bridge } from "./types";
export * from "./types";
// No URL, local-storage flag or UI setting can replace native IPC in a Tauri window.
export const api: Bridge = trackAgentBridge(isTauri()
  ? nativeBridge
  : (await import("./demo")).createDemoBridge());
