import { defineConfig } from "vitest/config";

// `npm run test:browser`: the dashboard in Chromium against a real server (after `npm run build`).
export default defineConfig({
  test: {
    environment: "node",
    env: { OPENBLOG_LOG_LEVEL: "fatal" },
    include: ["tests/browser/**/*.browser.ts"],
    testTimeout: 90_000
  }
});
