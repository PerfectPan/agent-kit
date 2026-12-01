import { err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import { dirnamePath, joinPath, type SessionPlatform, type SessionReadError } from "@rivus/agent-kit-sessions/spi";
import { clineMessageOf, type ClineManifest, type ClineSnapshot } from "../records.js";
import { readClineSnapshot } from "./read.js";

export function importedClineHistory(snapshot: ClineSnapshot, manifest: ClineManifest | undefined): boolean {
  return (
    snapshot.origin?.mode === "import" ||
    manifest?.metadata?.importedFrom !== undefined ||
    manifest?.metadata?.sessionHistoryOrigin?.mode === "import"
  );
}

export async function inheritedClineIds(
  platform: SessionPlatform,
  path: string,
  manifest: ClineManifest | undefined,
  signal: AbortSignal | undefined
): Promise<Result<ReadonlySet<string>, SessionReadError>> {
  const parent = manifest?.metadata?.fork?.forkedFromSessionId;
  if (parent === undefined) {
    return ok(new Set());
  }
  // Why: fork metadata is untrusted input, not permission to read arbitrary files outside this session root.
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(parent)) {
    return err({ _tag: "ReadFailed", path, message: "Invalid Cline fork parent id." });
  }
  const parentPath = joinPath(dirnamePath(dirnamePath(path)), `${parent}/${parent}.messages.json`);
  if (parentPath === path) {
    return err({ _tag: "ReadFailed", path, message: "Cline fork names itself as its parent." });
  }
  const read = await readClineSnapshot(platform, parentPath, signal);
  if (!read.ok) {
    return read;
  }
  if (read.value.snapshot.sessionId !== parent || read.value.snapshot.agent !== "lead") {
    return err({
      _tag: "ReadFailed",
      path: parentPath,
      message: "Cline fork parent snapshot has a different identity."
    });
  }
  const ids = new Set<string>();
  for (const raw of read.value.snapshot.messages) {
    const id = clineMessageOf(raw)?.id;
    if (id !== undefined) {
      ids.add(id);
    }
  }
  return ok(ids);
}
