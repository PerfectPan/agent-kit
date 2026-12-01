import { type HookDialect, eventPluginStatusLifecycle } from "@rivus/agent-kit-harness/spi";
import { KILO_ID } from "./facts.js";

/** Native status events and tool callbacks verified against Kilo's plugin API and session-status schema. */
export const kiloHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: KILO_ID,
  delivery: "plugin",
  fields: {
    event: { paths: [["type"]] },
    sessionId: { paths: [["properties", "sessionID"]] },
    cwd: { paths: [["directory"]] },
    toolName: { paths: [["properties", "tool"]] },
    toolCallId: { paths: [["properties", "callID"]] }
  },
  events: {
    "session.status": {
      lifecycle: {
        ...eventPluginStatusLifecycle,
        cases: {
          ...eventPluginStatusLifecycle.cases,
          offline: { phase: "blocked", blocker: "question" }
        }
      }
    },
    "session.idle": { lifecycle: { phase: "finish", scope: "turn" } },
    "tool.execute.before": { lifecycle: { phase: "activity" } },
    "tool.execute.after": { lifecycle: { phase: "activity" } }
  }
};
