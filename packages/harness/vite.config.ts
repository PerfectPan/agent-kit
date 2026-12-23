import { defineConfig } from "vite-plus";

import { packageViteConfig } from "../../infra/architecture/lint.ts";

export default defineConfig({
  ...packageViteConfig(import.meta.url, {
    effectTestBlocks: ["it.effect", "it.effect.each", "it.live"],
    maxComplexity: 46
  }),
  // The tests run real agent commands, locks and file writes. The Windows CI runner takes several times as long as
  // macOS for this suite, and some of its cases run past vitest's 5 s default there.
  test: { testTimeout: process.platform === "win32" ? 20_000 : 5_000 }
});
