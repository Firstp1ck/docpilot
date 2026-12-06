// Compile the actual template with inert payloads. This checks NSIS syntax and
// packaging paths; the resulting executable is deliberately not distributable.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import handlebars from "handlebars";
import { checkInstaller, root } from "../../scripts/windows/check.mjs";

checkInstaller();
const scratch = process.argv[2];
const compiler = process.env.NSIS_BIN;
assert.ok(scratch && compiler, "Pass a disposable scratch directory and set NSIS_BIN to makensis");
const dir = resolve(scratch, "NSIS compile fixture Zürich");
await mkdir(dir, { recursive: true });
const upstream = "https://raw.githubusercontent.com/tauri-apps/tauri/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle/windows/nsis/";
async function download(url, filename) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, `${url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  await writeFile(join(dir, filename), bytes);
  return bytes;
}
for (const file of ["utils.nsh", "FileAssociation.nsh", "languages/English.nsh"]) {
  await download(upstream + file, file.split("/").at(-1));
}
const plugin = await download("https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll", "nsis_tauri_utils.dll");
assert.equal(createHash("sha1").update(plugin).digest("hex"), "75197fee3c6a814fe035788d1c34ead39349b860", "Plugin must match the pinned Tauri bundler's checksum");
await writeFile(join(dir, "fixture-app.exe"), "INERT COMPILE FIXTURE, NOT DOCPILOT");
await writeFile(join(dir, "fixture-runtime.exe"), "INERT COMPILE FIXTURE, NOT WEBVIEW2");
const escape = (value) => String(value ?? "").replace(/[$"`\n\r\t]/g, c => ({ "$": "$$", '"': '$\\"', "`": "$\\`", "\n": "$\\n", "\r": "$\\r", "\t": "$\\t" })[c]);
handlebars.Utils.escapeExpression = escape;
handlebars.escapeExpression = escape;
handlebars.registerHelper("or", (a, b) => a || b);
handlebars.registerHelper("no-escape", value => new handlebars.SafeString(value));
const config = JSON.parse(await readFile(join(root, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"));
const data = {
  compression: "lzma", manufacturer: "DocPilot", product_name: "DocPilot Packaging Fixture",
  version: config.version, version_with_build: `${config.version}.0`, homepage: "",
  install_mode: "currentUser", license: "", installer_icon: join(root, "apps/desktop/src-tauri/icons/icon.ico"),
  sidebar_image: "", header_image: "", uninstaller_icon: join(root, "apps/desktop/src-tauri/icons/icon.ico"),
  uninstaller_header_image: "", main_binary_name: "fixture-app", main_binary_path: join(dir, "fixture-app.exe"),
  bundle_id: "local.docpilot.fixture", copyright: "", out_file: join(dir, "COMPILE-FIXTURE-ONLY.exe"),
  arch: "x64", additional_plugins_path: dir, allow_downgrades: "false", display_language_selector: "false",
  install_webview2_mode: "offlineInstaller", webview2_installer_args: "/silent", webview2_bootstrapper_path: "",
  webview2_installer_path: join(dir, "fixture-runtime.exe"), minimum_webview2_version: "", uninstaller_sign_cmd: "",
  estimated_size: "1", start_menu_folder: "", installer_hooks: join(root, "apps/desktop/src-tauri/windows/hooks.nsh"),
  languages: ["English"], language_files: [join(dir, "English.nsh")], resources_dirs: [], resources: {}, resources_ancestors: [], binaries: {},
};
const source = await readFile(join(root, "apps/desktop/src-tauri/windows/installer.nsi"), "utf8");
const rendered = join(dir, "installer.nsi");
await writeFile(rendered, "\uFEFF" + handlebars.compile(source)(data));
const result = spawnSync(compiler, ["-V2", rendered], { stdio: "inherit", shell: false, timeout: 60000 });
if (result.error) throw result.error;
assert.equal(result.status, 0, "NSIS compilation failed");
console.log(`NSIS template compiled with inert fixture payloads: ${data.out_file}`);
