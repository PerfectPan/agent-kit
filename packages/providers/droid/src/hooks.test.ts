import { expect, it } from "vite-plus/test";
import { readHookEvent } from "@rivus/agent-kit-harness/public/events";
import { droidHookDialect } from "./hooks.js";

const read = (payload: unknown) =>
  readHookEvent("droid", payload, {}, { providers: { hooks: { droid: droidHookDialect } } });

it("does not infer turn, tool-call or child ids from unrelated Claude-shaped fields", () => {
  expect(
    read({
      hook_event_name: "PreToolUse",
      session_id: "s1",
      tool_name: "Execute",
      message_id: "m1",
      tool_use_id: "unverified",
      agent_id: "unverified"
    })
  ).toEqual({
    agent: "droid",
    nativeEvent: "PreToolUse",
    sessionId: "s1",
    phase: "activity",
    tool: { name: "Execute" }
  });
  expect(read({ hook_event_name: "PermissionRequest" })).toEqual({
    agent: "droid",
    nativeEvent: "PermissionRequest",
    phase: "unknown"
  });
});

it("does not treat task failure in the parent session as the end of the parent turn", () => {
  expect(
    read({
      hook_event_name: "SubagentStop",
      session_id: "parent",
      task_name: "review",
      task_error: "failed",
      stop_hook_active: false
    })
  ).toEqual({
    agent: "droid",
    nativeEvent: "SubagentStop",
    sessionId: "parent",
    phase: "finish",
    subagent: {}
  });
});

it("keeps observer output inert and informational hooks nonblocking", () => {
  expect(droidHookDialect.output?.passThrough).toBe("{}");
  expect(droidHookDialect.timeout).toEqual({ unit: "seconds", default: 60 });
  expect(droidHookDialect.events.PreToolUse?.gate).toBe(true);
  for (const event of ["SessionStart", "SessionEnd", "Notification", "SubagentStop"]) {
    expect(droidHookDialect.events[event]?.output?.exitCode2).toBe("proceed");
  }
});
