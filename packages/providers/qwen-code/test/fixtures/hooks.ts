import type { HookDialectSample } from "@rivus/agent-kit-testing/public";

const base = { session_id: "sess-1", cwd: "/work/demo", transcript_path: "/data/qwen/projects/demo/chats/sess-1.jsonl" };
function sample(event: string, extra: Record<string, unknown>, expected: Omit<HookDialectSample["expected"], "agent" | "nativeEvent" | "sessionId" | "cwd" | "transcriptPath">): HookDialectSample {
  return {
    name: event,
    payload: { ...base, hook_event_name: event, ...extra },
    expected: { agent: "qwen-code", nativeEvent: event, sessionId: base.session_id, cwd: base.cwd, transcriptPath: base.transcript_path, ...expected }
  };
}

export const qwenCodeSamples: readonly HookDialectSample[] = [
  sample("SessionStart", { source: "startup" }, { phase: "start", scope: "session" }),
  sample("UserPromptSubmit", { prompt_id: "p1" }, { phase: "start", scope: "turn", turnId: "p1" }),
  sample("PreToolUse", { tool_name: "read_file", tool_use_id: "call-1" }, { phase: "activity", tool: { name: "read_file", callId: "call-1" } }),
  sample("PermissionRequest", {}, { phase: "blocked", blocker: "permission" }),
  sample("Stop", {}, { phase: "finish", scope: "turn", outcome: "completed" }),
  sample("StopFailure", {}, { phase: "finish", scope: "turn", outcome: "failed" }),
  sample("SubagentStart", { agent_id: "explore-1", agent_type: "Explore" }, { phase: "start", subagent: { id: "explore-1", type: "Explore" } }),
  ...["UserPromptExpansion", "PostToolUse", "PostToolUseFailure", "PostToolBatch", "PermissionDenied", "MessageDisplay", "PreCompact", "PostCompact", "SessionDelete", "Notification", "TodoCreated", "TodoCompleted", "InstructionsLoaded", "FileChanged"].map((event) => sample(event, {}, { phase: "activity" })),
  sample("SubagentStop", { agent_id: "explore-1", agent_type: "Explore" }, { phase: "finish", subagent: { id: "explore-1", type: "Explore" } }),
  sample("SessionEnd", { reason: "exit" }, { phase: "finish", scope: "session" })
];
