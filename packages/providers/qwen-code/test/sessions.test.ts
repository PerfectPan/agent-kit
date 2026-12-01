import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { readTree } from "../../../testing/test/support.js";
import { qwenCodeSessionAdapter as adapter } from "../src/sessions.js";

const fixtureRoot = fileURLToPath(new URL("fixtures", import.meta.url));
const files = await readTree(fixtureRoot, "/qwen");
const path = "/qwen/projects/demo/chats/sess-1.jsonl";
const text = await readFile(`${fixtureRoot}/projects/demo/chats/sess-1.jsonl`, "utf8");

it("keeps parent-reported child spend once and attaches child metadata to its tool call", async () => {
  const telemetry = {
    uuid: "child-api",
    parentUuid: "r12",
    sessionId: "sess-1",
    type: "system",
    subtype: "ui_telemetry",
    timestamp: "2026-11-29T10:00:10Z",
    systemPayload: {
      uiEvent: {
        "event.name": "qwen-code.api_response",
        subagent_id: "explore-1",
        execution_id: "exec-child",
        model: "child-model",
        auth_type: "gemini",
        input_token_count: 50,
        output_token_count: 10,
        thoughts_token_count: 3,
        total_token_count: 63
      }
    }
  };
  const platform = createMemoryPlatform({
    files: {
      ...files,
      [path]: text + JSON.stringify(telemetry) + "\n",
      "/qwen/projects/demo/subagents/sess-1/agent-explore-1.meta.json": JSON.stringify({
        agentId: "explore-1",
        parentAgentId: null,
        description: "Find configuration",
        toolUseId: "call-1"
      })
    }
  });
  const loaded = await adapter.load(platform, { agent: "qwen-code", path });
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) {
    return;
  }
  expect(loaded.value.events.filter((event) => event.kind === "request")).toHaveLength(3);
  expect(
    loaded.value.events.filter((event) => event.kind === "assistant" && event.agentId === "explore-1")
  ).toHaveLength(1);
  expect(loaded.value.agents.find((lane) => lane.id === "explore-1")).toMatchObject({
    parentId: "qwen-code",
    title: "Find configuration",
    spawnEventId: "sess-1.jsonl:3:2"
  });
});

it("ignores prompt terminal ledgers and rejects other agents' relocated chats", async () => {
  const platform = createMemoryPlatform({
    files: {
      ...files,
      "/qwen/projects/demo/chats/prompt.ledger.jsonl": "{}\n",
      "/logs/chats/other.jsonl": JSON.stringify({
        uuid: "u1",
        parentUuid: null,
        sessionId: "other",
        type: "user",
        message: { role: "user", content: "Claude message" }
      })
    }
  });
  const listed = [];
  for await (const item of adapter.discover(platform, "/qwen/projects")) {
    listed.push(item);
  }
  expect(listed).toHaveLength(1);
  expect(await adapter.detect(platform, { agent: "qwen-code", path: "/logs/chats/other.jsonl" })).toBe(false);
});
