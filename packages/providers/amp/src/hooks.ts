import type { HookDialect } from "@rivus/agent-kit-harness/spi";
import { AMP_ID } from "./facts.js";

const turnEnd = { phase: "finish", scope: "turn" } as const;

// Why: Amp invokes in-process callbacks, not command hooks. The installed bridge adds the event name and workspace
// path; the remaining fields come from the official PluginEventMap. Server-side tools do not emit tool events.
export const ampHookDialect: HookDialect = {
  specificationVersion: "harness-v1",
  agent: AMP_ID,
  delivery: "plugin",
  fields: {
    event: { paths: [["type"]] },
    sessionId: { paths: [["thread", "id"]] },
    cwd: { paths: [["cwd"]] },
    toolName: { paths: [["tool"]] },
    toolCallId: { paths: [["toolUseID"]] }
  },
  events: {
    "session.start": { lifecycle: { phase: "start", scope: "session" } },
    "agent.start": { lifecycle: { phase: "start", scope: "turn" } },
    "tool.call": { lifecycle: { phase: "activity" } },
    "tool.result": { lifecycle: { phase: "activity" } },
    "agent.end": {
      lifecycle: {
        field: ["status"],
        cases: {
          done: { ...turnEnd, outcome: "completed" },
          error: { ...turnEnd, outcome: "failed" },
          cancelled: { ...turnEnd, outcome: "cancelled" }
        },
        otherwise: turnEnd
      }
    }
  }
};
