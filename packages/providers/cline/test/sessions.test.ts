import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { foldTranscript, sessionPrompts } from "@rivus/agent-kit-sessions/spi";
import { clineSessionAdapter as adapter } from "../src/sessions.js";
import { cline } from "../src/identity.js";
import { files, root, path, manifestPath, snapshot, collect, billed } from "./support.js";

it("resolves data overrides without moving the configuration home", () => {
  for (const [env, expected, variable] of [
    [{}, "/fake-home/.cline/data/sessions", undefined],
    [{ CLINE_DIR: " /config " }, "/config/data/sessions", "CLINE_DIR"],
    [{ CLINE_DIR: "/config", CLINE_DATA_DIR: " /data " }, "/data/sessions", "CLINE_DATA_DIR"],
    [
      { CLINE_DIR: "/config", CLINE_DATA_DIR: "/data", CLINE_SESSION_DATA_DIR: " /sessions " },
      "/sessions",
      "CLINE_SESSION_DATA_DIR"
    ],
    [
      { CLINE_SESSION_DATA_DIR: "  ", CLINE_DATA_DIR: " ", CLINE_DIR: " " },
      "/fake-home/.cline/data/sessions",
      undefined
    ]
  ] as const) {
    const home = homeFromRule("cline", adapter.home!, { home: "/fake-home", env });
    expect(adapter.roots(home)).toEqual([expected]);
    expect(home.source).toEqual(variable === undefined ? { kind: "default" } : { kind: "env", variable });
  }
  expect(
    homeFromRule("cline", cline.home, { home: "/fake-home", env: { CLINE_DIR: "/config", CLINE_DATA_DIR: "/data" } })
      .path
  ).toBe("/config");
});

it("discovers only root sessions without SQLite or its fallback index and reads manifest metadata", async () => {
  const platform = createMemoryPlatform({ files, chunkSize: 19 });
  const totals: number[] = [];
  expect(await collect(adapter.discover(platform, root, { onTotal: (n) => totals.push(n) }))).toMatchObject([
    {
      ref: { path, sessionId: "demo" },
      title: "Project inspection",
      firstPrompt: "Inspect the project",
      cwd: "/work/project",
      startedAt: Date.parse("2026-11-30T00:00:00Z")
    }
  ]);
  expect(totals).toEqual([1]);
  expect(await adapter.detect(platform, { agent: "cline", path })).toBe(true);
  expect(await adapter.detect(platform, { agent: "cline", path: `${root}/demo/explore.messages.json` })).toBe(false);
  expect(await adapter.detect(platform, { agent: "cline", path: "/tasks/demo/api_conversation_history.json" })).toBe(
    false
  );
});

it("translates native blocks, model tools, child lanes and compaction without counting repeated team history", async () => {
  const platform = createMemoryPlatform({ files, chunkSize: 43 });
  const progress: number[] = [];
  const read = await adapter.load(platform, { agent: "cline", path }, { onProgress: (bytes) => progress.push(bytes) });
  expect(read.ok).toBe(true);
  if (!read.ok) {
    return;
  }
  const transcript = read.value;
  expect(transcript.session).toMatchObject({
    id: "demo",
    title: "Project inspection",
    cwd: "/work/project",
    systemPrompt: snapshot.system_prompt
  });
  expect(transcript.agents).toHaveLength(4);
  expect(sessionPrompts(transcript, { limit: 10, maxChars: 1000 }).map((prompt) => prompt.text)).toEqual([
    "Inspect the project",
    "Summarize findings"
  ]);
  expect(transcript.events.filter((event) => event.kind === "request")).toHaveLength(6);
  expect(
    transcript.events.filter((event) => event.kind === "assistant" && event.payload.text === "Formatting checked.")
  ).toHaveLength(1);
  expect(transcript.events.filter((event) => event.kind === "reasoning").map((event) => event.payload)).toEqual([
    { text: "Check the project files." },
    { redacted: true }
  ]);
  expect(
    transcript.events.find((event) => event.kind === "tool_result" && event.payload.callId === "read-1")?.payload
  ).toMatchObject({ isError: true });
  expect(
    transcript.events.find((event) => event.kind === "tool_result" && event.payload.callId === "search-1")?.payload
  ).toMatchObject({ output: "Found result", isError: false });
  expect(transcript.events.filter((event) => event.kind === "compaction")).toHaveLength(1);
  expect(transcript.events.find((event) => event.kind === "unknown")?.payload.type).toBe("future_part");
  expect(transcript.skipped.length).toBeGreaterThan(0);
  const summary = foldTranscript(transcript);
  expect(summary.inputTokens).toBe(300);
  expect(summary.outputTokens).toBeUndefined();
  expect(progress.length).toBeGreaterThan(1);
  expect(progress).toEqual(progress.toSorted((a, b) => a - b));
});

it("keeps main-file order under a backward clock and marks unmatched tools", async () => {
  const content = {
    ...snapshot,
    messages: [
      { id: "u", role: "user", content: "Start", ts: 100 },
      billed("a", 2, 300),
      billed("b", 3, 200),
      { id: "orphan", role: "user", content: [{ type: "tool_result", tool_use_id: "unknown", content: "result" }] }
    ]
  };
  const platform = createMemoryPlatform({ files: { [path]: JSON.stringify(content) } });
  const result = await adapter.load(platform, { agent: "cline", path });
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  expect(result.value.events.filter((event) => event.kind === "assistant").map((event) => event.ts)).toEqual([
    300, 200
  ]);
  expect(result.value.events.at(-1)?.payload).toMatchObject({ callId: "unknown", orphan: true });
});

it("keeps imported transcripts readable without projecting foreign metrics as native usage", async () => {
  const platform = createMemoryPlatform({
    files: { [path]: JSON.stringify({ ...snapshot, origin: { ...snapshot.origin, mode: "import" } }) }
  });
  const result = await adapter.load(platform, { agent: "cline", path });
  expect(result.ok).toBe(true);
  if (!result.ok) {
    return;
  }
  expect(result.value.events.some((event) => event.kind === "assistant")).toBe(true);
  expect(result.value.capabilities).not.toContain("usage");
});

it("returns expected failures for missing, partial and future files and preserves cancellation", async () => {
  for (const [content, tag] of [
    ["{", "ReadFailed"],
    [JSON.stringify({ ...snapshot, version: 2 }), "UnknownFormatGeneration"]
  ] as const) {
    const platform = createMemoryPlatform({ files: { [path]: content } });
    expect(await adapter.load(platform, { agent: "cline", path })).toMatchObject({ ok: false, error: { _tag: tag } });
  }
  expect(await adapter.load(createMemoryPlatform(), { agent: "cline", path })).toMatchObject({
    ok: false,
    error: { _tag: "SessionNotFound" }
  });
  const controller = new AbortController();
  const reason = new Error("cancel");
  controller.abort(reason);
  await expect(
    adapter.load(createMemoryPlatform({ files }), { agent: "cline", path }, { signal: controller.signal })
  ).rejects.toBe(reason);
});

it("does not follow artifact paths supplied by the manifest", async () => {
  const platform = createMemoryPlatform({
    files: {
      [path]: JSON.stringify(snapshot),
      [manifestPath]: JSON.stringify({
        version: 1,
        session_id: "demo",
        messages_path: "/outside/private.json",
        compaction_path: "/outside/compaction.json",
        cwd: "/work/example"
      })
    }
  });
  expect((await adapter.load(platform, { agent: "cline", path })).ok).toBe(true);
});

it("keeps every text block of one prompt and skips leading tool results when choosing its preview", async () => {
  const platform = createMemoryPlatform({
    files: {
      [path]: JSON.stringify({
        ...snapshot,
        messages: [
          {
            id: "tool",
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "lost", content: "Earlier result" }]
          },
          {
            id: "prompt",
            role: "user",
            content: [
              { type: "text", text: "First paragraph" },
              { type: "text", text: "Second paragraph" }
            ]
          },
          { id: "next", role: "user", content: "Next prompt" }
        ]
      })
    }
  });
  expect(await collect(adapter.discover(platform, root))).toMatchObject([
    { firstPrompt: "First paragraph\nSecond paragraph" }
  ]);
  const read = await adapter.load(platform, { agent: "cline", path });
  expect(read.ok).toBe(true);
  if (!read.ok) {
    return;
  }
  expect(foldTranscript(read.value).turns).toBe(2);
  expect(sessionPrompts(read.value, { limit: 10, maxChars: 1000 })).toEqual([
    { text: "First paragraph\n\nSecond paragraph" },
    { text: "Next prompt" }
  ]);
});

it("does not identify an orphan manifest as a readable snapshot", async () => {
  expect(
    await adapter.detect(createMemoryPlatform({ files: { [manifestPath]: files[manifestPath]! } }), {
      agent: "cline",
      path
    })
  ).toBe(false);
});

it("retains malformed text blocks as unknown instead of counting phantom prompts or reasoning", async () => {
  const platform = createMemoryPlatform({
    files: {
      [path]: JSON.stringify({
        ...snapshot,
        messages: [
          { role: "user", content: [{ type: "text", text: 42 }] },
          { role: "assistant", content: [{ type: "thinking" }] }
        ]
      })
    }
  });
  const read = await adapter.load(platform, { agent: "cline", path });
  expect(read.ok).toBe(true);
  if (!read.ok) {
    return;
  }
  expect(foldTranscript(read.value).turns).toBe(0);
  expect(read.value.capabilities).not.toContain("reasoning");
  expect(read.value.events.filter((event) => event.kind === "unknown").map((event) => event.payload.type)).toEqual([
    "text",
    "thinking"
  ]);
});
