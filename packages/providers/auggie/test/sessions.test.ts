import { readFile } from "node:fs/promises";
import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { auggieSessionAdapter } from "../src/sessions.js";
import { auggieUsageDecoder } from "../src/usage.js";

const path = "/augment/sessions-v2/--work-project--/session-1.jsonl";
const source = await readFile(
  new URL("fixtures/sessions-v2/--work-project--/session-1.jsonl", import.meta.url),
  "utf8"
);
const ref = { agent: "auggie", path };
async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of stream) {
    out.push(item);
  }
  return out;
}

it("retains the latest session name even when its metadata is on an inactive branch", async () => {
  const renamed =
    source +
    JSON.stringify({
      type: "message",
      id: "branch",
      parentId: "a2",
      timestamp: "2026-01-01T00:02:00Z",
      message: { role: "user", content: "Branch again" }
    }) +
    "\n";
  const platform = createMemoryPlatform({ files: { [path]: renamed } });
  const result = await auggieSessionAdapter.load(platform, ref);
  expect(result.ok && result.value.session.title).toBe("Project inspection");
  expect(result.ok && result.value.events.filter((event) => event.kind === "user").at(-1)?.payload.text).toBe(
    "Branch again"
  );
});

it("preserves branch history and accounting with compaction shadowing, tool failures and unavailable child usage", async () => {
  const platform = createMemoryPlatform({ files: { [path]: source } });
  const result = await auggieSessionAdapter.load(platform, ref);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  const { events, session, agents } = result.value;
  expect(session).toMatchObject({ id: "session-1", title: "Project inspection", cwd: "/work/project" });
  expect(events.filter((e) => e.kind === "user" && !e.payload.inactiveBranch).map((e) => e.payload.text)).toEqual([
    "Inspect the project",
    "Try another approach"
  ]);
  expect(events.find((e) => e.kind === "user" && e.payload.text === "Abandoned prompt")?.payload.inactiveBranch).toBe(
    true
  );
  expect(events.find((e) => e.kind === "tool_result")?.payload).toMatchObject({ callId: "call-1", isError: true });
  expect(events.find((e) => e.kind === "user" && e.payload.text === "Inspect the project")?.shadowedBy).toBeDefined();
  expect(events.find((e) => e.kind === "system")?.shadowedBy).toBeUndefined();
  expect(events.find((e) => e.kind === "user" && e.payload.text === "Abandoned prompt")?.shadowedBy).toBeUndefined();
  expect(agents).toContainEqual({ id: "subagent:sub1", parentId: "auggie", unavailable: true });
  expect(result.value.capabilities).not.toContain("systemPrompt");
  const usage = await collect(auggieUsageDecoder.decode(platform, { path }));
  expect(usage).toHaveLength(5);
  expect(usage.find((row) => "requestId" in row && row.requestId === "request-aa")).toBeDefined();
  const requestInput = events
    .filter((event) => event.kind === "request")
    .reduce((total, event) => total + (event.payload.usage?.inputTokens ?? 0), 0);
  expect(requestInput).toBe(
    usage.reduce((total, row) => total + ("usage" in row ? (row.usage.inputTokens ?? 0) : 0), 0)
  );
});

it("does not identify Pi paths and fails closed on unrecognized schema versions", async () => {
  const unknown = source.replace('"version":3', '"version":9');
  const platform = createMemoryPlatform({ files: { [path]: unknown, "/pi/sessions/test.jsonl": source } });
  expect(await auggieSessionAdapter.detect(platform, { agent: "auggie", path: "/pi/sessions/test.jsonl" })).toBe(false);
  expect(await auggieSessionAdapter.load(platform, ref)).toMatchObject({
    ok: false,
    error: { _tag: "UnknownFormatGeneration" }
  });
  expect(await collect(auggieUsageDecoder.decode(platform, { path }))).toMatchObject([
    { error: { _tag: "UnknownFormatGeneration" } }
  ]);
});

it("deduplicates fork history by identity and resumes after a partially written request under a backward clock", async () => {
  const fork = "/augment/sessions-v2/--work-project--/fork.jsonl";
  const lines = source.split("\n");
  const header = JSON.stringify({
    type: "session",
    version: 3,
    id: "fork",
    cwd: "/work/project",
    timestamp: "2026-01-01T01:00:00Z",
    parentSession: path
  });
  const own = JSON.stringify({
    type: "message",
    id: "own",
    parentId: "f1",
    timestamp: "2025-12-31T23:00:00Z",
    message: {
      role: "assistant",
      requestId: "new-request",
      model: "example-model",
      usage: { input: 2, output: 1 },
      content: []
    }
  });
  const content = `${header}\n${lines.slice(1).join("\n")}${own.slice(0, 35)}`;
  const platform = createMemoryPlatform({ files: { [path]: source, [fork]: content } });
  const first = auggieUsageDecoder.decode(platform, { path: fork });
  expect(await collect(first)).toEqual([]);
  const cursor = JSON.parse(JSON.stringify(first.cursor));
  await platform.fs.writeAtomic(fork, content + own.slice(35) + "\n");
  const second = auggieUsageDecoder.decode(platform, { path: fork }, { from: cursor });
  expect(await collect(second)).toMatchObject([
    { sessionId: "fork", requestId: "new-request", usage: { inputTokens: 2, outputTokens: 1 } }
  ]);
  expect(await collect(auggieUsageDecoder.decode(platform, { path: fork }, { from: second.cursor }))).toEqual([]);
});

it("reports a missing fork parent instead of billing its inherited history again", async () => {
  const fork = source.replace('"cwd":"/work/project"', '"cwd":"/work/project","parentSession":"/missing.jsonl"');
  const platform = createMemoryPlatform({ files: { [path]: fork } });
  expect(await collect(auggieUsageDecoder.decode(platform, { path }))).toMatchObject([
    { error: { _tag: "SessionNotFound", path: "/missing.jsonl" } }
  ]);
  expect((await auggieSessionAdapter.load(platform, ref)).ok).toBe(true);
});
