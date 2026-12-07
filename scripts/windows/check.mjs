import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export function checkInstaller() {
  const read = (name) => readFileSync(resolve(root, name), "utf8");
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const config = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json"));
  const source = read("apps/desktop/src-tauri/windows/installer.nsi");
  const version = source.match(/^; Copy of the Tauri bundler NSIS template, tauri-cli-v([^:]+):/m)?.[1];
  assert.ok(version, "NSIS template must record its upstream CLI version");
  assert.equal(pkg.devDependencies["@tauri-apps/cli"], version, "Refresh the NSIS template when updating the CLI");
  assert.equal(lock.packages["node_modules/@tauri-apps/cli"].version, version);
  assert.deepEqual(config.bundle.targets, ["nsis"]);
  assert.equal(config.bundle.active, true);
  assert.equal(config.bundle.windows.nsis.installMode, "currentUser");
  assert.equal(config.bundle.windows.nsis.template, "windows/installer.nsi");
  assert.equal(config.bundle.windows.nsis.installerHooks, "windows/hooks.nsh");
  assert.equal(config.bundle.windows.webviewInstallMode.type, "offlineInstaller");
  assert.equal(config.bundle.windows.webviewInstallMode.silent, true);
  assert.equal(config.bundle.windows.allowDowngrades, false);
  assert.ok(source.includes('StrCpy $ReinstallPageCheck 2'), "Preserve the template's in-place upgrade default");
  // Windows makensis splits a File path only at "\", so "dir/name" searches the
  // parent directory for a pattern containing a slash and finds nothing. Linux
  // makensis converts "\" itself, which is why only the Windows build fails.
  const slashed = [read("apps/desktop/src-tauri/windows/hooks.nsh"), source]
    .flatMap((text) => text.split("\n"))
    .filter((line) => /^\s*File\b/.test(line) && line.match(/"([^"]*)"\s*$/)?.[1].includes("/"));
  assert.deepEqual(slashed, [], "Use backslashes in NSIS File paths");
  console.log(`NSIS packaging configuration matches Tauri CLI ${version}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) checkInstaller();
