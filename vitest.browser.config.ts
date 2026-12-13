import { defineConfig } from "vitest/config";

// `npm run test:browser`: the dashboard in Chromium against a real server (after `npm run build`).
export default defineConfig({
  test: {
    environment: "node",
    env: {
      OPENBLOG_LOG_LEVEL: "fatal",
      OPENBLOG_EMBEDDINGS_MODEL_DIR: "/nonexistent/openblog-test-model"
    },
    include: ["tests/browser/**/*.browser.ts"],
    // The real server talks to this machine only (the test's model); public APIs stay unreached.
    setupFiles: ["tests/setup/no-network.ts"],
    testTimeout: 90_000
  }
});
