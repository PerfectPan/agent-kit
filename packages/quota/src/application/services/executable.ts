import * as z from "zod/mini";

import type { QuotaPlatform } from "../spi.js";
import { QuotaAbortedError, raceAbort } from "./deadline.js";

const EaccesCode = z.looseObject({ code: z.literal("EACCES") });

/** Returns true when a spawn/run failure represents an `EACCES` permission error. */
export function isEaccesError(error: unknown): boolean {
  return z.safeParse(EaccesCode, error).success || (error instanceof Error && /\bEACCES\b/.test(error.message));
}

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

async function probeExecutable(
  platform: QuotaPlatform,
  candidate: string,
  signal: AbortSignal | undefined
): Promise<boolean> {
  if (signal?.aborted) {
    throw new QuotaAbortedError();
  }
  try {
    const stat = await raceAbort(platform.fs.stat(candidate, { followSymlinks: true }), signal);
    return stat?.kind === "file";
  } catch (error) {
    if (error instanceof QuotaAbortedError) {
      throw error;
    }
    // Ignore unreadable PATH segments and keep searching.
    return false;
  }
}

/**
 * Lists all matching CLI candidate paths across absolute entries in `PATH` (case-insensitive `Path` on Windows).
 * Windows only considers `.exe` because `process.spawn` does not execute `.cmd`/`.bat` shims.
 */
export async function findExecutableCandidates(
  platform: QuotaPlatform,
  command: string,
  signal?: AbortSignal
): Promise<string[]> {
  const pathValue = pathEnvValue(platform);
  if (pathValue === undefined || pathValue === "") {
    return [];
  }
  const isWin = platform.os === "win32";
  const sep = isWin ? ";" : ":";
  const joinSep = isWin ? "\\" : "/";
  const suffixes = isWin ? [".exe"] : [""];
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const rawDir of pathValue.split(sep)) {
    const trimmed = rawDir.trim();
    const dir = isWin && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
    if (dir === "" || !isAbsoluteDir(dir, isWin)) {
      continue;
    }
    for (const suffix of suffixes) {
      const candidate =
        dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${command}${suffix}` : `${dir}${joinSep}${command}${suffix}`;
      if (seen.has(candidate)) {
        continue;
      }
      seen.add(candidate);
      if (await probeExecutable(platform, candidate, signal)) {
        candidates.push(candidate);
      }
    }
  }
  return candidates;
}

/**
 * Resolves a CLI command name against absolute entries in `PATH` (case-insensitive `Path` on Windows).
 * Windows only considers `.exe` because `process.spawn` does not execute `.cmd`/`.bat` shims.
 */
export async function findExecutable(
  platform: QuotaPlatform,
  command: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  const candidates = await findExecutableCandidates(platform, command, signal);
  return candidates[0];
}
