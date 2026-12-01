import type { HookDialect, HookOutput } from "@rivus/agent-kit-harness/spi";
import { AUGGIE_ID } from "./facts.js";

const output: HookOutput = {
  emptyStdout: "proceed",
  invalidStdout: "proceed",
  exitCode2: "proceed",
  otherExitCodes: "hook-failed",
  fields: ["systemMessage"],
  passThrough: "{}"
};

export const auggieHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: AUGGIE_ID,
  delivery: "command",
  timeout: { unit: "milliseconds", default: 60000 },
  output,
  fields: {
    event: { paths: [["hook_event_name"], ["hook_type"]] },
    sessionId: { paths: [["conversation_id"]] },
    cwd: { paths: [["cwd"]] },
    toolName: { paths: [["tool_name"]] }
  },
  events: {
    SessionStart: {
      lifecycle: { phase: "start", scope: "session" },
      output: {
        ...output,
        plainStdout: "context",
        fields: ["systemMessage", "additionalContext", "hookSpecificOutput"]
      }
    },
    SessionEnd: { lifecycle: { phase: "finish", scope: "session" } },
    PromptSubmit: { lifecycle: { phase: "start", scope: "turn" } },
    PreToolUse: {
      lifecycle: { phase: "activity" },
      gate: true,
      output: {
        ...output,
        exitCode2: "block",
        otherExitCodes: "undocumented",
        fields: ["systemMessage", "continue", "stopReason", "decision", "reason", "hookSpecificOutput"],
        unverified:
          "permissionDecision=deny blocks; allow/ask are not implemented. JSON denial can still block on nonzero exits other than 2, which this fixed exit-code table cannot express."
      }
    },
    PostToolUse: {
      lifecycle: { phase: "activity" },
      output: { ...output, fields: ["systemMessage", "decision", "reason", "additionalContext", "hookSpecificOutput"] }
    },
    Stop: {
      lifecycle: {
        field: ["agent_stop_cause"],
        cases: {
          end_turn: { phase: "finish", scope: "turn", outcome: "completed" },
          interrupted: { phase: "finish", scope: "turn", outcome: "cancelled" },
          error: { phase: "finish", scope: "turn", outcome: "failed" },
          empty_completion: { phase: "finish", scope: "turn", outcome: "failed" }
        },
        otherwise: { phase: "finish", scope: "turn" }
      },
      unverified: "The runtime discards Stop blockReason; Stop hooks cannot continue the agent."
    },
    Notification: { lifecycle: { phase: "activity" } }
  }
};
