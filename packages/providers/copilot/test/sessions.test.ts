import { describe, expect, it } from "vite-plus/test";

import { createMemoryPlatform, unreadableDirectory } from "@rivus/agent-kit-testing/public";
import { COPILOT_EVENTS_FILE } from "../src/facts.js";
import { copilotSessionAdapter } from "../src/sessions.js";

const root = "/u/me/.copilot/session-state";
const events = (session: string): string => `${root}/${session}/${COPILOT_EVENTS_FILE}`;
const line = JSON.stringify({
  type: "session.start",
  id: "r1",
  timestamp: "2026-11-24T10:00:00.000Z",
  parentId: null,
  data: { sessionId: "s-1", version: 1, context: { cwd: "/w" } }
});

describe("copilot discover below its root", () => {
  it("reports a session directory it cannot enter and goes on with the other sessions", async () => {
    const platform = createMemoryPlatform({ files: { [events("s-a")]: line, [events("s-b")]: line } });
    const items = [];
    for await (const item of copilotSessionAdapter.discover(
      unreadableDirectory(platform, `${root}/s-a`, { list: true, enter: true }),
      root
    )) {
      items.push(item);
    }
    expect(items).toEqual([
      {
        ref: { agent: "copilot", path: events("s-a") },
        error: {
          _tag: "ReadFailed",
          path: events("s-a"),
          message: `EACCES: permission denied, stat '${events("s-a")}'`,
          cause: expect.any(Error)
        }
      },
      expect.objectContaining({ ref: { agent: "copilot", path: events("s-b"), sessionId: "s-b" } })
    ]);
  });
});
