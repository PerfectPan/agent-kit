import type { LifecycleSwitch } from "./hook-dialect.js";

/** Why: a busy session is the plugin protocol's closest signal to a turn start; retry is still activity. */
export const eventPluginStatusLifecycle: LifecycleSwitch = {
  field: ["properties", "status", "type"],
  cases: {
    busy: { phase: "start", scope: "turn" },
    retry: { phase: "activity" },
    idle: { phase: "finish", scope: "turn" }
  },
  otherwise: { phase: "unknown" }
};
