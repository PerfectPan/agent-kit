import type { HookDialect, HookOutput } from "@rivus/agent-kit-harness/spi";
import { CLINE_HOOK_TIMEOUT_SECONDS, CLINE_ID, CLINE_VERSION_FIELD } from "./facts.js";

const output: HookOutput = {
  emptyStdout: "proceed",
  invalidStdout: "proceed",
  exitCode2: "proceed",
  otherExitCodes: "proceed",
  passThrough: ""
};
const toolOutput: HookOutput = {
  ...output,
  fields: ["cancel", "review", "context", "contextModification", "errorMessage", "overrideInput"]
};

export const clineHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: CLINE_ID,
  delivery: "command",
  hostMarkers: { payloadFields: [CLINE_VERSION_FIELD] },
  timeout: { unit: "seconds", default: CLINE_HOOK_TIMEOUT_SECONDS },
  output,
  fields: {
    event: { paths: [["hookName"]] },
    sessionId: { paths: [["sessionContext", "rootSessionId"], ["taskId"]] },
    cwd: { paths: [["workspaceRoots", "0"]] },
    subagentId: { paths: [["agent_id"]] },
    subagentMarker: { paths: [["parent_agent_id"]] },
    toolName: {
      paths: [
        ["tool_call", "name"],
        ["tool_result", "name"]
      ]
    },
    toolCallId: {
      paths: [
        ["tool_call", "id"],
        ["tool_result", "id"]
      ]
    }
  },
  events: {
    // Why: these hooks run before each runtime invocation, including follow-up turns in an existing session.
    agent_start: { lifecycle: { phase: "start", scope: "turn" } },
    agent_resume: { lifecycle: { phase: "start", scope: "turn" } },
    prompt_submit: { lifecycle: { phase: "start", scope: "turn" } },
    tool_call: { lifecycle: { phase: "activity" }, gate: true, output: toolOutput },
    tool_result: { lifecycle: { phase: "activity" }, output: toolOutput },
    agent_end: { lifecycle: { phase: "finish", scope: "turn", outcome: "completed" } },
    agent_error: { lifecycle: { phase: "finish", scope: "turn", outcome: "failed" } },
    agent_abort: { lifecycle: { phase: "finish", scope: "turn", outcome: "cancelled" } },
    // Why: upstream emits this from run-abort handling, not from normal process/session shutdown.
    session_shutdown: { lifecycle: { phase: "finish", scope: "turn", outcome: "cancelled" } }
  }
};
