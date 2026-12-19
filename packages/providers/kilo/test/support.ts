import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { posix } from "node:path";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import { createKiloFixture } from "./fixtures/database.js";

function openWritable(platform: ReturnType<typeof createNodePlatform>, path: string) {
  const database = platform.sqlite!.open(path);
  // Fixtures issue many autocommit inserts; synchronous=OFF skips per-statement NTFS FlushFileBuffers on Windows CI.
  database.exec("PRAGMA synchronous = OFF");
  return database;
}

export async function fixture() {
  const root = await mkdtemp(posix.join(tmpdir(), "kilo-reader-"));
  const platform = createNodePlatform({ home: root, env: {} });
  const path = `${root}/kilo.db`;
  const database = openWritable(platform, path);
  createKiloFixture(database);
  database.close();
  return {
    root,
    path,
    platform,
    ref: { agent: "kilo", path, sessionId: "s1" },
    open: () => openWritable(platform, path),
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}

export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const item of items) {
    result.push(item);
  }
  return result;
}
