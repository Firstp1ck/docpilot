import { defineConfig, mergeConfig } from "vite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import desktop from "../../apps/desktop/vite.config.js";

// Browser tests own their server and cache while a developer may be using port 1420.
export default mergeConfig(desktop, defineConfig({
  cacheDir: join(tmpdir(), "docpilot-e2e-vite"),
  server: { port: 1421 },
}));
