import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { appEvidence } from "./app.config";

export default function nativeCheckpointSetup() {
  const root = resolve(import.meta.dirname, "../..");
  mkdirSync(appEvidence, { recursive: true });
  // Native compilation belongs to suite setup, outside each browser action deadline.
  const started = performance.now();
  const result = execFileSync(
    "cargo",
    [
      "test",
      "--manifest-path",
      resolve(root, "apps/desktop/src-tauri/Cargo.toml"),
      "--test",
      "backend",
      "saved_ready_checkpoint_survives_native_restart_and_serializes_for_ui",
      "--",
      "--exact",
    ],
    {
      env: {
        ...process.env,
        DOCPILOT_TEST_SESSION_EXPORT: `${appEvidence}/native-ready-checkpoint.json`,
      },
      encoding: "utf8",
      timeout: 120000,
    },
  );
  console.log(
    `Native checkpoint setup: ${Math.round(performance.now() - started)} ms. ${result.split("\n").find((line) => line.startsWith("test result:")) ?? ""}`,
  );
}
