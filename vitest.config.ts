import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Tests that need the local embeddings model pass its directory explicitly (ADR-055).
    env: {
      OPENBLOG_LOG_LEVEL: "fatal",
      OPENBLOG_EMBEDDINGS_MODEL_DIR: "/nonexistent/openblog-test-model"
    },
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup/no-network.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"]
    }
  }
});
