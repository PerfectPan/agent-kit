import {
  claudeShapedFields,
  claudeShapedGateFields,
  claudeShapedHookOutput,
  claudeShapedTurnId,
  withPlainStdoutContext,
  type HookDialect,
  type HookOutput
} from "@rivus/agent-kit-harness/spi";
import { QWEN_CODE_ID } from "./facts.js";

const OUTPUT: HookOutput = {
  ...claudeShapedHookOutput,
  plainStdout: "shown",
  otherExitCodes: "proceed",
  fields: [...claudeShapedGateFields, "terminalSequence"]
};
const CONTEXT_OUTPUT: HookOutput = withPlainStdoutContext(OUTPUT);

export const qwenCodeHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: QWEN_CODE_ID,
  delivery: "command",
  timeout: { unit: "seconds", default: 60 },
  output: OUTPUT,
  fields: { ...claudeShapedFields, turnId: claudeShapedTurnId() },
  events: {
    SessionStart: { lifecycle: { phase: "start", scope: "session" }, output: CONTEXT_OUTPUT },
    UserPromptSubmit: { lifecycle: { phase: "start", scope: "turn" }, output: CONTEXT_OUTPUT },
    UserPromptExpansion: { lifecycle: { phase: "activity" }, output: CONTEXT_OUTPUT },
    PreToolUse: { lifecycle: { phase: "activity" }, gate: true, output: OUTPUT },
    PostToolUse: { lifecycle: { phase: "activity" } },
    PostToolUseFailure: { lifecycle: { phase: "activity" } },
    PostToolBatch: { lifecycle: { phase: "activity" } },
    PermissionRequest: { lifecycle: { phase: "blocked", blocker: "permission" }, gate: true, output: OUTPUT },
    PermissionDenied: { lifecycle: { phase: "activity" } },
    Stop: { lifecycle: { phase: "finish", scope: "turn", outcome: "completed" } },
    StopFailure: { lifecycle: { phase: "finish", scope: "turn", outcome: "failed" } },
    MessageDisplay: { lifecycle: { phase: "activity" } },
    SubagentStart: { lifecycle: { phase: "start" }, subagent: true },
    SubagentStop: { lifecycle: { phase: "finish" }, subagent: true },
    PreCompact: { lifecycle: { phase: "activity" } },
    PostCompact: { lifecycle: { phase: "activity" } },
    SessionEnd: { lifecycle: { phase: "finish", scope: "session" } },
    SessionDelete: { lifecycle: { phase: "activity" } },
    Notification: { lifecycle: { phase: "activity" } },
    TodoCreated: { lifecycle: { phase: "activity" } },
    TodoCompleted: { lifecycle: { phase: "activity" } },
    InstructionsLoaded: { lifecycle: { phase: "activity" } },
    FileChanged: { lifecycle: { phase: "activity" } }
  }
};
