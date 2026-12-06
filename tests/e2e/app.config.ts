import { defineConfig } from "@playwright/test";
export const appEvidence =
  "/mnt/SSD_NVME_4TB/Development/Build/tmp/docpilot-e2e";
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
    baseURL: "http://127.0.0.1:1420",
    headless: true,
    viewport: { width: 1440, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
    launchOptions: { executablePath: "/usr/bin/chromium" },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev:editor",
    url: "http://127.0.0.1:1420",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
