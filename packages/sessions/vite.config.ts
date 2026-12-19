import { fmt, lint } from "@perfectpan/lint-config/vite-plus";
import { defineConfig } from "vite-plus";

import { withBoundaryLint } from "../../infra/architecture/lint.ts";

export default defineConfig({
  fmt,
  lint: withBoundaryLint(lint, import.meta.url),
  // SQLite integration tests write real temp databases; Windows CI NTFS I/O jitter can exceed Vitest's 5 s default.
  test: { testTimeout: process.platform === "win32" ? 20_000 : 5_000 }
});
