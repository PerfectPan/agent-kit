import type { HookDialect, HookOutput } from "@rivus/agent-kit-harness/spi";
import { GOOSE_ID } from "./facts.js";

const OBSERVE: HookOutput = {
  emptyStdout: "proceed",
  invalidStdout: "proceed",
  exitCode2: "proceed",
  otherExitCodes: "proceed",
  fields: [],
  passThrough: "{}"
};
const GATE: HookOutput = {
  ...OBSERVE,
  invalidStdout: "hook-failed",
  exitCode2: "block",
  fields: ["decision", "reason"],
  passThrough: '{"decision":"allow"}',
  unverified: "Operational failures can block PreToolUse when on_failure is block; Stop failures always allow."
};

export const gooseHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: GOOSE_ID,
  delivery: "command",
  timeout: { unit: "seconds", default: 30 },
  output: OBSERVE,
  fields: {
    event: { paths: [["event"]] },
    sessionId: { paths: [["session_id"]] },
    cwd: { paths: [["working_dir"]] },
    toolName: { paths: [["tool_name"]] }
  },
  events: {
    SessionStart: { lifecycle: { phase: "start", scope: "session" }, output: { ...OBSERVE, fields: ["banner"] } },
    SessionEnd: { lifecycle: { phase: "finish", scope: "session" } },
    UserPromptSubmit: { lifecycle: { phase: "start", scope: "turn" } },
    PreToolUse: { lifecycle: { phase: "activity" }, gate: true, output: GATE },
    PreToolUseResult: { lifecycle: { phase: "activity" } },
    PostToolUse: { lifecycle: { phase: "activity" } },
    PostToolUseFailure: { lifecycle: { phase: "activity" } },
    BeforeReadFile: { lifecycle: { phase: "activity" } },
    AfterFileEdit: { lifecycle: { phase: "activity" } },
    BeforeShellExecution: { lifecycle: { phase: "activity" } },
    AfterShellExecution: { lifecycle: { phase: "activity" } },
    Stop: { lifecycle: { phase: "finish", scope: "turn" }, output: GATE }
  }
};
