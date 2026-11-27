import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "tests/**/*.test.ts", "tests/**/*.test.tsx"],
    environmentMatchGlobs: [
      ["src/ui/**/*.test.tsx", "jsdom"],
      ["tests/ui/**/*.test.tsx", "jsdom"]
    ],
    setupFiles: ["./tests/setup.ts"]
  }
});
