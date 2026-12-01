import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { posix } from "node:path";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import { createKiloFixture } from "./fixtures/database.js";

export async function fixture() {
  const root = await mkdtemp(posix.join(tmpdir(), "kilo-reader-"));
  const platform = createNodePlatform({ home: root, env: {} });
  const path = `${root}/kilo.db`;
  const database = platform.sqlite!.open(path);
  createKiloFixture(database);
  database.close();
  return {
    root,
    path,
    platform,
    ref: { agent: "kilo", path, sessionId: "s1" },
    open: () => platform.sqlite!.open(path),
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
