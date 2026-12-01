import type { HookDialectSample } from "@rivus/agent-kit-testing/public";

const sample = (
  type: string,
  extra: Record<string, unknown>,
  expected: Omit<HookDialectSample["expected"], "agent" | "sessionId" | "cwd" | "nativeEvent">
): HookDialectSample => ({
  name: `${type} ${typeof extra["status"] === "string" ? extra["status"] : ""}`.trim(),
  payload: { type, thread: { id: "T-fixture" }, cwd: "/work/project", ...extra },
  expected: { agent: "amp", sessionId: "T-fixture", cwd: "/work/project", nativeEvent: type, ...expected }
});

export const ampSamples: readonly HookDialectSample[] = [
  sample("session.start", {}, { phase: "start", scope: "session" }),
  sample("agent.start", { message: "Run tests", id: "message-1" }, { phase: "start", scope: "turn" }),
  sample("tool.call", { tool: "shell_command", toolUseID: "tool-1", input: { command: "pnpm test" } }, {
    phase: "activity", tool: { name: "shell_command", callId: "tool-1" }
  }),
  sample("tool.result", { tool: "Read", toolUseID: "tool-2", status: "error" }, {
    phase: "activity", tool: { name: "Read", callId: "tool-2" }
  }),
  sample("agent.end", { status: "done", messages: [] }, { phase: "finish", scope: "turn", outcome: "completed" }),
  sample("agent.end", { status: "error", messages: [] }, { phase: "finish", scope: "turn", outcome: "failed" }),
  sample("agent.end", { status: "cancelled", messages: [] }, { phase: "finish", scope: "turn", outcome: "cancelled" }),
  sample("agent.end", { status: "future-status" }, { phase: "finish", scope: "turn" })
];
