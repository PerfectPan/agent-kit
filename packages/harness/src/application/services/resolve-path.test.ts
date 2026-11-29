import { PlatformService } from "@rivus/agent-kit-platform/effect";
import type { Platform } from "@rivus/agent-kit-platform/public";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { resolvePath } from "./resolve-path.js";

describe("resolvePath", () => {
  it("resolves non-existent relative paths against the platform working directory", async () => {
    const known = new Map<string, string>([
      [".", "/work/repo"],
      ["/work/repo", "/work/repo"],
      ["/u/me", "/u/me"]
    ]);
    const platform = {
      os: "darwin",
      fs: {
        realpath: async (path: string) => known.get(path)
      }
    } as unknown as Platform;
    const run = (target: string, follow = false) =>
      Effect.runPromise(resolvePath(target, follow).pipe(Effect.provideService(PlatformService, platform)));

    expect(await run("new-relative-agents", true)).toBe("/work/repo/new-relative-agents");
    expect(await run("new-relative-agents/skills/demo-skill")).toBe("/work/repo/new-relative-agents/skills/demo-skill");
    expect(await run("./sub/../new-relative-agents", true)).toBe("/work/repo/new-relative-agents");
    expect(await run("/u/me/not-created/../agents/skills/demo-skill")).toBe("/u/me/agents/skills/demo-skill");
    expect(await run("/u/me/not-created/./agents/skills/demo-skill")).toBe(
      "/u/me/not-created/agents/skills/demo-skill"
    );
    expect(await run("/u/me/agents\\archive/skills/demo-skill")).toBe("/u/me/agents\\archive/skills/demo-skill");
    expect(await run("/u/me/agents /skills/demo-skill")).toBe("/u/me/agents /skills/demo-skill");
  });

  it("answers with forward separators on Windows, where realpath answers with backslashes", async () => {
    const known = new Map<string, string>([
      ["C:\\runneradmin\\work", "C:\\runneradmin\\work"],
      // The native realpath expands an 8.3 short name.
      ["C:\\RUNNER~1\\Temp\\agent-kit-harness-1", "C:\\runneradmin\\Temp\\agent-kit-harness-1"],
      [
        "C:\\runneradmin\\Temp\\agent-kit-harness-1\\.grok\\hooks",
        "C:\\runneradmin\\Temp\\agent-kit-harness-1\\.grok\\hooks"
      ]
    ]);
    const platform = {
      os: "win32",
      fs: {
        realpath: async (path: string) => known.get(path.replaceAll("/", "\\"))
      }
    } as unknown as Platform;
    const run = (target: string, follow = false) =>
      Effect.runPromise(resolvePath(target, follow).pipe(Effect.provideService(PlatformService, platform)));

    expect(await run("C:\\runneradmin\\work\\new-agents", true)).toBe("C:/runneradmin/work/new-agents");
    expect(await run("C:\\runneradmin\\work\\.grok\\hooks\\demo.json")).toBe(
      "C:/runneradmin/work/.grok/hooks/demo.json"
    );
    expect(await run("C:/runneradmin/work/.grok/hooks/demo.json")).toBe("C:/runneradmin/work/.grok/hooks/demo.json");
    expect(await run("C:\\RUNNER~1\\Temp\\agent-kit-harness-1/.grok/hooks/demo.json")).toBe(
      "C:/runneradmin/Temp/agent-kit-harness-1/.grok/hooks/demo.json"
    );
    expect(await run("C:\\runneradmin\\work\\not-created\\..\\.grok\\hooks\\demo.json")).toBe(
      "C:/runneradmin/work/.grok/hooks/demo.json"
    );
  });

  it("answers a home as os.homedir() spells it, joined with forward separators, in forward separators", async () => {
    const platform = {
      os: "win32",
      home: "C:\\me",
      fs: {
        realpath: async (path: string) => {
          const native = path.replaceAll("/", "\\");
          return native === "C:\\me" || native === "C:\\me\\.codex" ? native : undefined;
        }
      }
    } as unknown as Platform;
    const run = (target: string, follow = false) =>
      Effect.runPromise(resolvePath(target, follow).pipe(Effect.provideService(PlatformService, platform)));

    expect(await run("C:\\me/.codex/config.toml")).toBe("C:/me/.codex/config.toml");
    expect(await run("C:\\me/.codex", true)).toBe("C:/me/.codex");
    // Below a directory that does not exist yet, the nearest existing one is resolved and the rest appended.
    expect(await run("C:\\me/.codex/plugins/cache/demo-app/hooks.json")).toBe(
      "C:/me/.codex/plugins/cache/demo-app/hooks.json"
    );
  });
});
