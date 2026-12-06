// Execute the required-runtime result gate extracted from the shipped template.
// Only inert synthetic return values are used; no dependency installer is run.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { root } from "../../scripts/windows/check.mjs";

assert.ok(process.argv[2] && process.env.NSIS_BIN, "Pass a scratch directory and set NSIS_BIN");
const scratch = resolve(process.argv[2]);
await mkdir(scratch, { recursive: true });
const template = await readFile(join(root, "apps/desktop/src-tauri/windows/installer.nsi"), "utf8");
const start = template.indexOf("        Pop $1", template.indexOf("      install_webview2:"));
const end = template.indexOf("      webview2_done:", start);
assert.ok(start > 0 && end > start, "Required runtime result gate was not found");
const gate = template.slice(start, end);
for (const [result, expected] of [["0", 0], ["1", 1], ["error", 1], ["timeout", 1]]) {
  const exe = join(scratch, `result-${result}.exe`);
  const source = join(scratch, `result-${result}.nsi`);
  await writeFile(source, `Unicode true
!include LogicLib.nsh
Name "DocPilot result gate test"
OutFile "${exe}"
RequestExecutionLevel user
SilentInstall silent
LangString webview2InstallSuccess 1033 "Runtime installed"
LangString webview2InstallError 1033 "Runtime failed"
LangString webview2AbortError 1033 "Required runtime failed"
Section
  Push "${result}"
${gate}
  SetErrorLevel 0
SectionEnd
`);
  const compile = spawnSync(process.env.NSIS_BIN, ["-V2", source], { stdio: "inherit", shell: false, timeout: 60000 });
  if (compile.error) throw compile.error;
  assert.equal(compile.status, 0, "Result-gate fixture failed to compile");
  const run = process.platform === "win32"
    ? spawnSync(exe, ["/S"], { stdio: "inherit", shell: false, timeout: 60000, windowsHide: true })
    : spawnSync(process.env.WINE_BIN ?? "wine", [exe, "/S"], { stdio: "inherit", shell: false, timeout: 60000 });
  if (run.error) throw run.error;
  assert.equal(run.status, expected, `nsExec result '${result}' must ${expected ? "block" : "allow"} setup`);
  console.log(`PASS: nsExec '${result}' returns setup exit code ${expected}`);
}
