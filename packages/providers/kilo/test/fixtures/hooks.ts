import type { HookDialectSample } from "@rivus/agent-kit-testing/public";

function sample(name: string, type: string, properties: Record<string, unknown>, expected: Omit<HookDialectSample["expected"], "agent" | "nativeEvent" | "sessionId" | "cwd">): HookDialectSample {
  return {
    name,
    payload: { type, properties: { sessionID: "ses_kilo", ...properties }, directory: "/work/project" },
    expected: { agent: "kilo", nativeEvent: type, sessionId: "ses_kilo", cwd: "/work/project", ...expected }
  };
}

export const kiloSamples: readonly HookDialectSample[] = [
  sample("busy", "session.status", { status: { type: "busy" } }, { phase: "start", scope: "turn" }),
  sample("retry", "session.status", { status: { type: "retry", attempt: 1, message: "retrying", next: 1 } }, { phase: "activity" }),
  sample("idle status", "session.status", { status: { type: "idle" } }, { phase: "finish", scope: "turn" }),
  sample("offline question", "session.status", { status: { type: "offline", requestID: "que_1", message: "waiting" } }, { phase: "blocked", blocker: "question" }),
  sample("scheduled", "session.status", { status: { type: "scheduled", scheduledAt: "2026-12-01T12:00:00Z" } }, { phase: "unknown" }),
  sample("future status", "session.status", { status: { type: "future" } }, { phase: "unknown" }),
  sample("idle event", "session.idle", {}, { phase: "finish", scope: "turn" }),
  sample("tool before", "tool.execute.before", { tool: "bash", callID: "call_1" }, { phase: "activity", tool: { name: "bash", callId: "call_1" } }),
  sample("tool after", "tool.execute.after", { tool: "read", callID: "call_2", args: { filePath: "README.md" } }, { phase: "activity", tool: { name: "read", callId: "call_2" } })
];
