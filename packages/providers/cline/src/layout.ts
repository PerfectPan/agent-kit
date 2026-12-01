import type { AgentHome, HomeRule } from "@rivus/agent-kit-catalog/spi";
import { basenamePath, dirnamePath, joinPath, type WalkSpec } from "@rivus/agent-kit-sessions/spi";

/** Why: file hooks use the configuration home, while snapshots have two independent data overrides. */
export const CLINE_SESSION_HOME: HomeRule = {
  defaultPath: [".cline", "data", "sessions"],
  resolve(context) {
    for (const [variable, suffix] of [
      ["CLINE_SESSION_DATA_DIR", []],
      ["CLINE_DATA_DIR", ["sessions"]],
      ["CLINE_DIR", ["data", "sessions"]]
    ] as const) {
      const path = context.env[variable]?.trim();
      if (path) {
        return { path: joinPath(path, suffix.join("/")), source: { kind: "env", variable } };
      }
    }
    return { path: joinPath(context.home, ".cline/data/sessions"), source: { kind: "default" } };
  }
};

export const CLINE_MESSAGE_FILES: WalkSpec = { match: (name) => name.endsWith(".messages.json"), maxDepth: 1 };

export function clineRoots(home: AgentHome): string[] {
  return [home.path];
}

export function isClineMain(path: string): boolean {
  return basenamePath(path) === `${basenamePath(dirnamePath(path))}.messages.json`;
}

export function clineManifestPath(path: string): string {
  const directory = dirnamePath(path);
  return joinPath(directory, `${basenamePath(directory)}.json`);
}
