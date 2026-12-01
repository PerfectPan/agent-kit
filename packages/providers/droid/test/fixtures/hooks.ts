import { hookSampleFactory, type HookDialectSample } from "@rivus/agent-kit-testing/public";

// Synthetic, sanitized examples of the documented Factory hook payloads; no captured private sessions.
const sessionId = "session-1";
const cwd = "/work/project";
const transcriptPath = "/u/me/.factory/projects/project/session-1.jsonl";
const sample = hookSampleFactory({
  payload: { session_id: sessionId, cwd, transcript_path: transcriptPath, permission_mode: "off" },
  expected: { agent: "droid", sessionId, cwd, transcriptPath }
});

export const droidSamples: readonly HookDialectSample[] = [
  sample("startup", "SessionStart", { source: "startup" }, { phase: "start", scope: "session" }),
  sample("resume", "SessionStart", { source: "resume" }, { phase: "start", scope: "session" }),
  sample("compaction", "SessionStart", { source: "compact" }, { phase: "activity" }),
  sample("prompt", "UserPromptSubmit", { prompt: "Run the tests", has_images: false }, { phase: "start", scope: "turn" }),
  sample("before tool", "PreToolUse", { tool_name: "Execute", tool_input: { command: "pnpm test" } }, { phase: "activity", tool: { name: "Execute" } }),
  sample("after tool", "PostToolUse", { tool_name: "Read", tool_input: { file_path: "/work/project/README.md" }, tool_response: { content: "Example" } }, { phase: "activity", tool: { name: "Read" } }),
  sample("permission", "Notification", { notification_type: "permission_prompt", message: "Allow Execute?" }, { phase: "blocked", blocker: "permission" }),
  sample("elicitation", "Notification", { notification_type: "elicitation_dialog", message: "Choose a target" }, { phase: "blocked", blocker: "elicitation" }),
  sample("cancelled", "Notification", { notification_type: "idle_prompt", message: "User stopped the turn" }, { phase: "finish", scope: "turn", outcome: "cancelled" }),
  sample("unknown notification", "Notification", { notification_type: "future" }, { phase: "unknown" }),
  sample("stop", "Stop", { stop_hook_active: false, tool_execution_count: 2, elapsed_time: 1200 }, { phase: "finish", scope: "turn" }),
  sample("child stop", "SubagentStop", { task_name: "review", task_result: "Done", stop_hook_active: false }, { phase: "finish", subagent: {} }),
  sample("compact", "PreCompact", { trigger: "manual", message_count: 3, estimated_tokens: 1000 }, { phase: "activity" }),
  sample("end", "SessionEnd", { reason: "prompt_input_exit", session_duration_ms: 2000, message_count: 3 }, { phase: "finish", scope: "session" })
];
