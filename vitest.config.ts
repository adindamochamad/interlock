import { defineConfig } from "vitest/config";

// Convex functions run in an edge-style runtime; convex-test executes them
// in-memory here so the authorization gates are tested, not just asserted.
export default defineConfig({
  test: {
    environment: "edge-runtime",
    server: { deps: { inline: ["convex-test"] } },
    include: ["convex/**/*.test.ts"],
  },
});
