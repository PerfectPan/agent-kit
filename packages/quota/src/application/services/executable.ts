import type { QuotaPlatform } from "../spi.js";

function pathEnvValue(platform: QuotaPlatform): string | undefined {
  if (platform.os !== "win32") {
    return platform.env.PATH;
  }
  const exact = platform.env.PATH;
  if (exact !== undefined && exact !== "") {
    return exact;
  }
  for (const [key, value] of Object.entries(platform.env)) {
    if (key.toLowerCase() === "path" && value !== undefined && value !== "") {
      return value;
    }
  }
  return undefined;
}

function isAbsoluteDir(dir: string, isWin: boolean): boolean {
  return isWin ? /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith("\\\\") : dir.startsWith("/");
}

/**
 * Resolves a CLI command name against absolute entries in `PATH` (case-insensitive `Path` on Windows).
 * Windows only considers `.exe` because `process.spawn` does not execute `.cmd`/`.bat` shims.
 */
export async function findExecutable(platform: QuotaPlatform, command: string): Promise<string | undefined> {
  const pathValue = pathEnvValue(platform);
  if (pathValue === undefined || pathValue === "") {
    return undefined;
  }
  const isWin = platform.os === "win32";
  const sep = isWin ? ";" : ":";
  const joinSep = isWin ? "\\" : "/";
  const suffixes = isWin ? [".exe"] : [""];
  for (const rawDir of pathValue.split(sep)) {
    const trimmed = rawDir.trim();
    const dir = isWin && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
    if (dir === "" || !isAbsoluteDir(dir, isWin)) {
      continue;
    }
    for (const suffix of suffixes) {
      const candidate =
        dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${command}${suffix}` : `${dir}${joinSep}${command}${suffix}`;
      try {
        const stat = await platform.fs.stat(candidate, { followSymlinks: true });
        if (stat?.kind === "file") {
          return candidate;
        }
      } catch {
        // Ignore unreadable PATH segments and keep searching.
      }
    }
  }
  return undefined;
}
