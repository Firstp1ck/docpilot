import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { include: ["protocol/**/*.test.ts", "tests/setup/**/*.test.ts", "tests/unit/**/*.test.ts"] },
});
