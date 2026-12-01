import type { HookDialectSample } from "@rivus/agent-kit-testing/public";

// Synthetic payloads from HookContext and the native call sites at the pinned upstream release.
export const gooseSamples: readonly HookDialectSample[] = [
  { name: "prompt", payload: { event: "UserPromptSubmit", session_id: "s1", message: "Run tests", working_dir: "/work/project" }, expected: { agent: "goose", nativeEvent: "UserPromptSubmit", sessionId: "s1", cwd: "/work/project", phase: "start", scope: "turn" } },
  { name: "session start without cwd", payload: { event: "SessionStart", session_id: "s1", matcher_context: null }, expected: { agent: "goose", nativeEvent: "SessionStart", sessionId: "s1", phase: "start", scope: "session" } },
  { name: "session end", payload: { event: "SessionEnd", session_id: "s1" }, expected: { agent: "goose", nativeEvent: "SessionEnd", sessionId: "s1", phase: "finish", scope: "session" } },
  { name: "stop", payload: { event: "Stop", session_id: "s1", last_assistant_message: "Done" }, expected: { agent: "goose", nativeEvent: "Stop", sessionId: "s1", phase: "finish", scope: "turn" } },
  ...["PreToolUse", "PreToolUseResult", "PostToolUse", "PostToolUseFailure", "BeforeReadFile", "AfterFileEdit", "BeforeShellExecution", "AfterShellExecution"].map((event): HookDialectSample => ({
    name: event,
    payload: { event, session_id: "s1", tool_call_id: "call-1", tool_name: "shell", tool_input: { command: "pnpm test" }, working_dir: "/work/project" },
    expected: { agent: "goose", nativeEvent: event, sessionId: "s1", cwd: "/work/project", tool: { name: "shell" }, phase: "activity" }
  }))
];
