import { execFileSync } from "node:child_process";

/** Lists the workspace members as raw JSON from `pnpm ls -r --depth -1 --json`. */
export function pnpmListJson(root: string): string {
  // run-lint-cases spawns `vp lint` dozens of times against an unchanged fixture copy; reuse one listing when rooted
  // at the same directory instead of invoking pnpm on every process startup.
  if (process.env.AGENT_KIT_PNPM_LIST_ROOT === root && process.env.AGENT_KIT_PNPM_LIST_JSON !== undefined) {
    return process.env.AGENT_KIT_PNPM_LIST_JSON;
  }
  return execFileSync("pnpm", ["ls", "-r", "--depth", "-1", "--json"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
}
