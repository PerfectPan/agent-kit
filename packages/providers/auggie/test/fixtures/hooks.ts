import { hookSampleFactory, type HookDialectSample } from "@rivus/agent-kit-testing/public";

// Synthetic examples follow the pinned upstream payload builders; no user session content.
const sample = hookSampleFactory({
  payload: { conversation_id: "session-1", cwd: "/work/project", workspace_roots: ["/work/project"] },
  expected: { agent: "auggie", sessionId: "session-1", cwd: "/work/project" }
});
export const auggieSamples: readonly HookDialectSample[] = [
  sample("start", "SessionStart", {}, { phase: "start", scope: "session" }),
  sample("prompt", "PromptSubmit", { user_prompt: "Inspect the project" }, { phase: "start", scope: "turn" }),
  sample("before tool", "PreToolUse", { tool_name: "bash", tool_input: { command: "pwd" }, is_mcp_tool: false }, { phase: "activity", tool: { name: "bash" } }),
  sample("failed tool", "PostToolUse", { tool_name: "read", tool_error: "Missing", tool_is_error: true }, { phase: "activity", tool: { name: "read" } }),
  sample("completed", "Stop", { agent_stop_cause: "end_turn" }, { phase: "finish", scope: "turn", outcome: "completed" }),
  sample("cancelled", "Stop", { agent_stop_cause: "interrupted" }, { phase: "finish", scope: "turn", outcome: "cancelled" }),
  sample("failed", "Stop", { agent_stop_cause: "error" }, { phase: "finish", scope: "turn", outcome: "failed" }),
  sample("empty", "Stop", { agent_stop_cause: "empty_completion" }, { phase: "finish", scope: "turn", outcome: "failed" }),
  sample("unknown stop", "Stop", { agent_stop_cause: "future" }, { phase: "finish", scope: "turn" }),
  sample("notification", "Notification", { notification_type: "info", notification_message: "Ready" }, { phase: "activity" }),
  sample("end", "SessionEnd", {}, { phase: "finish", scope: "session" })
];
