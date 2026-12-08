import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
export const appEvidence =
  join(tmpdir(), "docpilot-e2e");
export default defineConfig({
  testDir: ".",
  globalSetup: "./native-checkpoint.setup.ts",
  testMatch: "full-app.spec.ts",
  outputDir: `${appEvidence}/playwright`,
  reporter: [["list"], ["json", { outputFile: `${appEvidence}/results.json` }]],
  workers: 1,
  retries: 0,
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:1421",
    headless: true,
    viewport: { width: 1440, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
    channel: process.platform === "win32" ? "msedge" : undefined,
    launchOptions: process.platform === "win32" ? {} : { executablePath: "/usr/bin/chromium" },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    cwd: resolve(import.meta.dirname, "../.."),
    command: "node node_modules/vite/bin/vite.js --config tests/e2e/vite.config.ts --bypass-lock",
    url: "http://127.0.0.1:1421",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
