import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const perfTmpDir =
  process.env.PERF_TMP_DIR ?? join(tmpdir(), "docpilot-perf");
const outDir = process.env.PERF_OUT_DIR ? resolve(process.env.PERF_OUT_DIR) : undefined;
const outDirFlag = outDir ? ` --outDir ${JSON.stringify(outDir)}` : "";

export default defineConfig({
  testDir: ".",
  testMatch: "benchmark.spec.ts",
  outputDir: `${perfTmpDir}/playwright`,
  reporter: [["list"]],
  workers: 1,
  retries: 0,
  timeout: 300_000,
  use: {
    baseURL: "http://127.0.0.1:1422",
    headless: true,
    viewport: { width: 1440, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
    launchOptions: { executablePath: "/usr/bin/chromium" },
    screenshot: "off",
    trace: "off",
  },
  webServer: {
    cwd: resolve(import.meta.dirname, "../.."),
    command: `node node_modules/vite/bin/vite.js preview --config apps/desktop/vite.config.ts --host 127.0.0.1 --port 1422 --strictPort${outDirFlag}`,
    url: "http://127.0.0.1:1422",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
