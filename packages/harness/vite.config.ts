import { defineConfig } from "vite-plus";

import { packageViteConfig } from "../../infra/architecture/lint.ts";

export default defineConfig({
  // The tests run real agent commands, locks and file writes. The Windows CI runner takes about six times as long as
  // macOS for this suite: its slowest passing cases take 3.4–4.2 s, and the ones it cuts off ran past 5.1 s, over
  // vitest's 5 s default.
  test: { testTimeout: process.platform === "win32" ? 20_000 : 5_000 },
  ...packageViteConfig(import.meta.url, {
    effectTestBlocks: ["it.effect", "it.effect.each", "it.live"]
  })
});
