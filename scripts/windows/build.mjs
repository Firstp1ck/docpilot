import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { checkInstaller, root } from "./check.mjs";

checkInstaller();
if (process.platform !== "win32" || process.arch !== "x64") {
  console.error("Build the Windows installer on x64 Windows with Rust's MSVC toolchain and the C++ Build Tools installed.");
  process.exit(1);
}
const result = spawnSync(process.execPath, [
  resolve(root, "node_modules/@tauri-apps/cli/tauri.js"),
  "build", "--target", "x86_64-pc-windows-msvc", "--bundles", "nsis",
], { cwd: resolve(root, "apps/desktop"), stdio: "inherit", shell: false });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
