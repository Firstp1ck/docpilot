import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";

// Regenerates the README screenshots in images/. Run with: npm run screenshots
export default defineConfig({
  testDir: ".",
  testMatch: "readme.spec.ts",
  outputDir: resolve(import.meta.dirname, "../../node_modules/.cache/docpilot-screenshots"),
  reporter: [["list"]],
  workers: 1,
  retries: 0,
  timeout: 120000,
  expect: { timeout: 30000 },
  use: {
    baseURL: "http://127.0.0.1:1421",
    headless: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    launchOptions: { executablePath: "/usr/bin/chromium" },
  },
  webServer: {
    cwd: resolve(import.meta.dirname, "../.."),
    command: "node node_modules/vite/bin/vite.js --config tests/e2e/vite.config.ts --bypass-lock",
    url: "http://127.0.0.1:1421",
    reuseExistingServer: false,
    timeout: 30000,
  },
});
