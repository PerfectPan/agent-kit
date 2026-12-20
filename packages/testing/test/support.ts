import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { FileKind, PlatformFs } from "@rivus/agent-kit-platform/public";

/** Every file under `dir`, keyed by `<prefix>/<relative path>`, for `createMemoryPlatform({ files })`. */
export async function readTree(dir: string, prefix: string): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files[`${prefix}/${relative(dir, path).split(sep).join("/")}`] = await readFile(path);
    }
  }
  return files;
}

/** Builds a `readUsageHome` helper for a provider's `test/fixtures/usage` tree under `<home>/<subdir>`. */
export function usageHomeReader(
  baseUrl: string,
  subdir: string
): (home: string) => Promise<Record<string, Uint8Array>> {
  return (home) => readTree(fileURLToPath(new URL("fixtures/usage", baseUrl)), `${home}/${subdir}`);
}

/**
 * Where each agent's directory under `fixtures/usage` sits in a home. The fixtures cannot keep the home layout: the
 * repository check rejects tracked paths with a `.codex` or `tmp` segment, and Codex and Gemini CLI homes have them.
 */
const USAGE_FIXTURES = {
  cline: { home: ".cline/data/sessions", source: "../../providers/cline/test/fixtures/sessions" },
  kilo: { home: ".local/share/kilo", source: "../../providers/kilo/test/fixtures/usage" },
  auggie: { home: ".augment/sessions-v2", source: "../../providers/auggie/test/fixtures/sessions-v2" },
  goose: { home: ".local/share/goose", source: "../../providers/goose/test/fixtures/usage" },
  "claude-code": { home: ".claude", source: "../../providers/claude-code/test/fixtures/usage" },
  codex: { home: ".codex", source: "../../providers/codex/test/fixtures/usage" },
  "gemini-cli": { home: ".gemini/tmp", source: "../../providers/gemini-cli/test/fixtures/usage" },
  grok: { home: ".grok", source: "../../providers/grok/test/fixtures/usage" },
  opencode: { home: ".local/share/opencode", source: "../../providers/opencode/test/fixtures/usage" },
  pi: { home: ".pi/agent", source: "../../providers/pi/test/fixtures/usage" },
  dim: { home: ".dimcode/v2", source: "../../providers/dim/test/fixtures/usage" },
  kimi: { home: ".kimi-code/sessions", source: "../../providers/kimi/test/fixtures/sessions" },
  agy: { home: ".gemini/antigravity-cli", source: "../../providers/agy/test/fixtures/antigravity-cli" },
  qoder: { home: ".qoder/projects", source: "../../providers/qoder/test/fixtures/projects" },
  "qwen-code": { home: ".qwen/usage", source: "../../providers/qwen-code/test/fixtures/usage" },
  copilot: { home: ".copilot/session-state", source: "../../providers/copilot/test/fixtures/session-state" }
} as const;

/** The usage fixtures at their paths in the agent homes under `home`, for `createMemoryPlatform({ files })`. */
export async function readUsageHome(home: string): Promise<Record<string, Uint8Array>> {
  const trees = await Promise.all(
    Object.values(USAGE_FIXTURES).map((fixture) =>
      readTree(fileURLToPath(new URL(fixture.source, import.meta.url)), `${home}/${fixture.home}`)
    )
  );
  return Object.assign({}, ...trees) as Record<string, Uint8Array>;
}

const kindOf = (entry: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): FileKind =>
  entry.isFile() ? "file" : entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "symlink" : "other";

const missing = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "");

/**
 * The read side of a Node file system, enough for session adapters. A stand-in for `createNodePlatform` from the
 * platform-node package, which is developed in parallel; switch to it once both are on the same branch.
 */
export function nodeReadFs(): Pick<PlatformFs, "stat" | "realpath" | "list" | "read"> {
  return {
    async stat(path, options) {
      try {
        const info = options?.followSymlinks ? await stat(path) : await lstat(path);
        return { kind: kindOf(info), size: info.size, mtimeMs: info.mtimeMs };
      } catch (error) {
        if (missing(error)) {
          return undefined;
        }
        throw error;
      }
    },
    async realpath(path) {
      try {
        return await realpath(path);
      } catch (error) {
        if (missing(error)) {
          return undefined;
        }
        throw error;
      }
    },
    async list(dir) {
      return (await readdir(dir, { withFileTypes: true })).map((entry) => ({
        name: entry.name,
        kind: kindOf(entry)
      }));
    },
    async *read(path, range) {
      const end = range?.end;
      if (end !== undefined && end <= (range?.start ?? 0)) {
        return;
      }
      yield* createReadStream(
        path,
        end === undefined ? { start: range?.start ?? 0 } : { start: range?.start ?? 0, end: end - 1 }
      );
    }
  };
}
