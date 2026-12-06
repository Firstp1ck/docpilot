import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { appEvidence } from "./app.config";

export default function nativeCheckpointSetup() {
  const root = resolve(import.meta.dirname, "../..");
  mkdirSync(appEvidence, { recursive: true });
  const exportPath = `${appEvidence}/native-ready-checkpoint.json`;
  rmSync(exportPath, { force: true });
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
        DOCPILOT_TEST_SESSION_EXPORT: exportPath,
      },
      encoding: "utf8",
      timeout: 120000,
    },
  );
  assert.match(result, /test result: ok\. 1 passed; 0 failed/);
  const checkpoint = JSON.parse(readFileSync(exportPath, "utf8"));
  assert.equal(checkpoint.session.recoveryState.state, "ready");
  console.log(
    `Native checkpoint setup: ${Math.round(performance.now() - started)} ms. ${result.split("\n").find((line) => line.startsWith("test result:")) ?? ""}`,
  );
}
