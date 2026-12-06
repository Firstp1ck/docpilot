import { isTauri } from "@tauri-apps/api/core";
import { nativeBridge } from "./native";
import type { Bridge } from "./types";
export * from "./types";
// No URL, local-storage flag or UI setting can replace native IPC in a Tauri window.
export const api: Bridge = isTauri()
  ? nativeBridge
  : (await import("./demo")).createDemoBridge();
