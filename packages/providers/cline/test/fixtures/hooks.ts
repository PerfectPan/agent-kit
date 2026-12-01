import type { HookDialectSample } from "@rivus/agent-kit-testing/public";

const sample = (
  hookName: string,
  extra: Record<string, unknown>,
  expected: Omit<HookDialectSample["expected"], "agent" | "sessionId" | "cwd" | "nativeEvent">
): HookDialectSample => ({
  name: `${hookName}${extra.parent_agent_id ? " child" : ""}`,
  payload: {
    hookName,
    clineVersion: "3.0.76",
    timestamp: "2026-12-01T00:00:00.000Z",
    taskId: "conversation-1",
    sessionContext: { rootSessionId: "session-1" },
    workspaceRoots: ["/work/project"],
    userId: "fixture-user",
    agent_id: "agent-1",
    parent_agent_id: null,
    ...extra
  },
  expected: { agent: "cline", sessionId: "session-1", cwd: "/work/project", nativeEvent: hookName, ...expected }
});

export const clineSamples: readonly HookDialectSample[] = [
  sample("agent_start", { taskStart: { taskMetadata: {} } }, { phase: "start", scope: "turn" }),
  sample("agent_resume", {}, { phase: "start", scope: "turn" }),
  sample("prompt_submit", { userPromptSubmit: { prompt: "Review", attachments: [] } }, { phase: "start", scope: "turn" }),
  sample("tool_call", { iteration: 1, tool_call: { id: "call-1", name: "read_file", input: { path: "README.md" } } }, {
    phase: "activity", tool: { name: "read_file", callId: "call-1" }
  }),
  sample("tool_result", { tool_result: { id: "call-1", name: "read_file", input: {}, output: "text", durationMs: 10 } }, {
    phase: "activity", tool: { name: "read_file", callId: "call-1" }
  }),
  sample("agent_end", {}, { phase: "finish", scope: "turn", outcome: "completed" }),
  sample("agent_error", { error: "fixture error" }, { phase: "finish", scope: "turn", outcome: "failed" }),
  sample("agent_abort", { reason: "user cancelled" }, { phase: "finish", scope: "turn", outcome: "cancelled" }),
  sample("session_shutdown", { reason: "user cancelled" }, { phase: "finish", scope: "turn", outcome: "cancelled" }),
  sample("agent_start", { agent_id: "child-1", parent_agent_id: "agent-1", taskId: "child-conversation" }, {
    phase: "start", scope: "turn", subagent: { id: "child-1" }
  }),
  sample("tool_result", { agent_id: "child-1", parent_agent_id: "agent-1", tool_result: { id: "call-2", name: "execute_command", output: "done" } }, {
    phase: "activity", subagent: { id: "child-1" }, tool: { name: "execute_command", callId: "call-2" }
  }),
  {
    name: "falls back to taskId without a root session",
    payload: { hookName: "agent_start", taskId: "conversation-1" },
    expected: { agent: "cline", nativeEvent: "agent_start", sessionId: "conversation-1", phase: "start", scope: "turn" }
  },
  {
    name: "does not mistake filenames or the editor extension schema for CLI events",
    payload: { hookName: "TaskStart", taskId: "conversation-1" },
    expected: { agent: "cline", nativeEvent: "TaskStart", sessionId: "conversation-1", phase: "unknown" }
  }
];
