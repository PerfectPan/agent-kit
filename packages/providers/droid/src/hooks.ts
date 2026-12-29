import {
  claudeShapedField,
  claudeShapedSessionStartLifecycle,
  type HookDialect,
  type HookOutput,
  withPlainStdoutContext
} from "@rivus/agent-kit-harness/spi";
import { DROID_ID } from "./facts.js";

// Why: Droid accepts Claude-shaped output but rejects PermissionRequest and has different cancellation and
// subagent payloads. Keep its event set and input fields explicit (https://docs.factory.com/harness/hooks).
const OUTPUT: HookOutput = {
  emptyStdout: "proceed",
  invalidStdout: "hook-failed",
  plainStdout: "shown",
  exitCode2: "block",
  otherExitCodes: "undocumented",
  unverified:
    "The fixed output table cannot express that valid stdout JSON still applies on nonzero exits other than 2; empty/plain output reports a nonblocking hook failure.",
  fields: ["continue", "stopReason", "suppressOutput", "systemMessage", "decision", "reason", "hookSpecificOutput"],
  passThrough: "{}"
};

const INFORMATIONAL_OUTPUT: HookOutput = { ...OUTPUT, exitCode2: "proceed" };

export const droidHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: DROID_ID,
  delivery: "command",
  timeout: { unit: "seconds", default: 60 },
  output: OUTPUT,
  fields: {
    event: claudeShapedField("hook_event_name"),
    sessionId: claudeShapedField("session_id"),
    cwd: claudeShapedField("cwd"),
    transcriptPath: claudeShapedField("transcript_path"),
    toolName: claudeShapedField("tool_name")
  },
  events: {
    SessionStart: {
      lifecycle: claudeShapedSessionStartLifecycle,
      output: withPlainStdoutContext(INFORMATIONAL_OUTPUT)
    },
    UserPromptSubmit: {
      lifecycle: { phase: "start", scope: "turn" },
      output: withPlainStdoutContext(OUTPUT)
    },
    PreToolUse: { lifecycle: { phase: "activity" }, gate: true, output: OUTPUT },
    PostToolUse: { lifecycle: { phase: "activity" } },
    Notification: {
      lifecycle: {
        field: ["notification_type"],
        cases: {
          idle_prompt: { phase: "finish", scope: "turn", outcome: "cancelled" },
          permission_prompt: { phase: "blocked", blocker: "permission" },
          elicitation_dialog: { phase: "blocked", blocker: "elicitation" }
        },
        otherwise: { phase: "unknown" }
      },
      output: INFORMATIONAL_OUTPUT
    },
    Stop: { lifecycle: { phase: "finish", scope: "turn" } },
    // Why: SubagentStop arrives in the parent session without a stable child id; it must not end the parent's turn.
    SubagentStop: { lifecycle: { phase: "finish" }, subagent: true, output: INFORMATIONAL_OUTPUT },
    PreCompact: {
      lifecycle: { phase: "activity" },
      output: {
        ...OUTPUT,
        exitCode2: "undocumented",
        unverified:
          "The fixed output table cannot express trigger-dependent behavior: exit 2 blocks manual compaction but only shows the reason during automatic compaction; nonzero stdout JSON still applies."
      }
    },
    SessionEnd: { lifecycle: { phase: "finish", scope: "session" }, output: INFORMATIONAL_OUTPUT }
  }
};
