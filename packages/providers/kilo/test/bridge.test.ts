import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { expect, it } from "vite-plus/test";
import { readHookEvent } from "@rivus/agent-kit-harness/public/events";
import { kiloInstallAdapter } from "../src/install.js";
import { kiloHookDialect } from "../src/hooks.js";

it("executes the rendered plugin, forwards native payloads and recovers from a failed serialization", async () => {
  const sent: unknown[] = [];
  const commands: string[] = [];
  const spawn = (command: string) => {
    commands.push(command);
    const child = new EventEmitter();
    const stdin = Object.assign(new EventEmitter(), {
      end: (body: string) => {
        sent.push(JSON.parse(body));
        queueMicrotask(() => child.emit("exit", 0));
      }
    });
    return Object.assign(child, { stdin });
  };
  const artifact = kiloInstallAdapter.renderHooks(
    "native-plugin",
    [
      { event: "session.status", command: "observe --agent kilo", agents: ["kilo"] },
      { event: "tool.execute.before", command: "observe --agent kilo", agents: ["kilo"] },
      { event: "tool.execute.after", command: "observe --agent kilo", agents: ["kilo"] }
    ],
    { owner: "example", version: "1", digest: "fixture" },
    { home: "/u/me", env: {} }
  )[0]!;
  expect(typeof artifact.content).toBe("string");
  if (typeof artifact.content !== "string") {
    throw new Error("Expected a JavaScript plugin");
  }
  const source = artifact.content
    .replace('import { spawn, spawnSync } from "node:child_process"', "")
    .replace("export const AgentKitHooks", "const AgentKitHooks");
  const hooks = await (runInNewContext(`${source}\nAgentKitHooks({ directory: "/work/project" })`, {
    spawn,
    spawnSync: () => {},
    process: { platform: "linux" },
    setTimeout,
    clearTimeout
  }) as Promise<Record<string, (payload: unknown) => Promise<void>>>);

  await hooks.event!({
    event: { type: "session.status", properties: { sessionID: "ses_1", status: { type: "busy" } } }
  });
  await hooks["tool.execute.before"]!({ sessionID: "ses_1", tool: "bash", callID: "call_1" });
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  await hooks.event!({ event: { type: "session.status", properties: circular } });
  await hooks["tool.execute.after"]!({ sessionID: "ses_2", tool: "read", callID: "call_2" });
  await hooks.event!({
    event: { type: "session.status", properties: { sessionID: "ses_2", status: { type: "idle" } } }
  });
  await hooks.event!({ event: { type: "unregistered", properties: { sessionID: "ignored" } } });

  expect(commands).toEqual(Array.from({ length: 4 }, () => "observe --agent kilo"));
  const events = sent.map((payload) =>
    readHookEvent("kilo", payload, {}, { providers: { hooks: { kilo: kiloHookDialect } } })
  );
  expect(events).toEqual([
    expect.objectContaining({ agent: "kilo", sessionId: "ses_1", cwd: "/work/project", phase: "start", scope: "turn" }),
    expect.objectContaining({ sessionId: "ses_1", phase: "activity", tool: { name: "bash", callId: "call_1" } }),
    expect.objectContaining({ sessionId: "ses_2", phase: "activity", tool: { name: "read", callId: "call_2" } }),
    expect.objectContaining({ sessionId: "ses_2", phase: "finish", scope: "turn" })
  ]);
});
