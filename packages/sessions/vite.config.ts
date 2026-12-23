import { defineLint, fmt } from "@perfectpan/lint-config/vite-plus";
import { defineConfig } from "vite-plus";

import { withBoundaryLint } from "../../infra/architecture/lint.ts";

// Temporary ceiling for pre-existing functions > 20 (sqlite session/usage helpers).
const lint = defineLint({ rules: { complexity: ["error", { max: 49, variant: "modified" }] } });

export default defineConfig({
  fmt,
  lint: withBoundaryLint(lint, import.meta.url),
  // SQLite integration tests write real temp databases; Windows CI NTFS I/O jitter can exceed Vitest's 5 s default.
  test: { testTimeout: process.platform === "win32" ? 20_000 : 5_000 }
});
