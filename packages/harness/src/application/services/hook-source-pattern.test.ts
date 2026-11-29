import { PlatformService } from "@rivus/agent-kit-platform/effect";
import type { DirEntry, Platform } from "@rivus/agent-kit-platform/public";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { expandHookSourcePattern } from "./hook-source-pattern.js";
import { resolvePath } from "./resolve-path.js";

const file = (name: string): DirEntry => ({ name, kind: "file" });
const dir = (name: string): DirEntry => ({ name, kind: "dir" });

describe("expandHookSourcePattern", () => {
  it("expands each * segment to the matching entries of its directory, every later segment included", async () => {
    const listed: string[] = [];
    const entries = new Map<string, DirEntry[]>([
      // Entries are matched by name only; a file's path is listed too and fails to read later.
      ["/u/me/.claude/skills", [dir("demo-app"), dir("other-app"), file("notes.txt")]]
    ]);
    const platform = {
      fs: {
        list: async (path: string) => {
          listed.push(path);
          return entries.get(path) ?? [];
        }
      }
    } as unknown as Platform;
    const run = (pattern: string) =>
      Effect.runPromise(expandHookSourcePattern(pattern).pipe(Effect.provideService(PlatformService, platform)));

    expect(await run("/u/me/.claude/skills/*/hooks/hooks.json")).toEqual([
      "/u/me/.claude/skills/demo-app/hooks/hooks.json",
      "/u/me/.claude/skills/other-app/hooks/hooks.json",
      "/u/me/.claude/skills/notes.txt/hooks/hooks.json"
    ]);
    expect(await run("/u/me/.claude/skills/*/hooks/*.json")).toEqual([]);
    expect(await run("/u/me/.claude/skills/demo-app/hooks/hooks.json")).toEqual([
      "/u/me/.claude/skills/demo-app/hooks/hooks.json"
    ]);
    // Only the directories a `*` stands for are listed; the second pattern lists nothing, and the last none.
    expect(listed).toEqual([
      "/u/me/.claude/skills",
      "/u/me/.claude/skills",
      "/u/me/.claude/skills/demo-app/hooks",
      "/u/me/.claude/skills/other-app/hooks",
      "/u/me/.claude/skills/notes.txt/hooks"
    ]);
  });

  it("expands a * to the entries matching the rest of its segment, and treats the rest literally", async () => {
    const platform = {
      fs: {
        list: async () => [
          dir("demo-app-1.0"),
          dir("demo-appx"),
          dir("demo-app"),
          dir("other"),
          file("demo-app.hooks.json")
        ]
      }
    } as unknown as Platform;
    const run = (pattern: string) =>
      Effect.runPromise(expandHookSourcePattern(pattern).pipe(Effect.provideService(PlatformService, platform)));

    expect(await run("/u/me/plugins/demo-app*/hooks.json")).toEqual([
      "/u/me/plugins/demo-app-1.0/hooks.json",
      "/u/me/plugins/demo-appx/hooks.json",
      "/u/me/plugins/demo-app/hooks.json",
      "/u/me/plugins/demo-app.hooks.json/hooks.json"
    ]);
    expect(await run("/u/me/plugins/*.hooks.json")).toEqual(["/u/me/plugins/demo-app.hooks.json"]);
    expect(await run("/u/me/plugins/other*/hooks.json")).toEqual(["/u/me/plugins/other/hooks.json"]);
  });

  it("keeps the first segment of a Windows path, its drive for a home spelled with forward separators", async () => {
    const listed: string[] = [];
    const platform = {
      os: "win32",
      fs: {
        list: async (path: string) => {
          listed.push(path);
          return path === "C:/me/.codex/plugins/cache" ? [dir("demo-app")] : [];
        }
      }
    } as unknown as Platform;
    const pattern = "C:/me/.codex/plugins/cache/*/plugins/demo-app/hooks/hooks.json";
    const paths = await Effect.runPromise(
      expandHookSourcePattern(pattern).pipe(Effect.provideService(PlatformService, platform))
    );

    expect(paths).toEqual(["C:/me/.codex/plugins/cache/demo-app/plugins/demo-app/hooks/hooks.json"]);
    expect(listed).toEqual(["C:/me/.codex/plugins/cache"]);
  });

  it("expands a pattern over the home as os.homedir() spells it, which resolvePath then answers with forward separators", async () => {
    const listed: string[] = [];
    const directories = new Set([
      "C:\\me",
      "C:\\me\\.codex",
      "C:\\me\\.codex\\plugins",
      "C:\\me\\.codex\\plugins\\cache",
      "C:\\me\\.codex\\plugins\\cache\\demo-app"
    ]);
    const platform = {
      os: "win32",
      home: "C:\\me",
      fs: {
        list: async (path: string) => {
          listed.push(path);
          return path === "C:\\me/.codex/plugins/cache" ? [dir("demo-app"), file("notes.txt")] : [];
        },
        // The platform's realpath answers with backslashes.
        realpath: async (path: string) => {
          const native = path.replaceAll("/", "\\");
          return directories.has(native) ? native : undefined;
        }
      }
    } as unknown as Platform;
    const run = <A, E>(effect: Effect.Effect<A, E, PlatformService>) =>
      Effect.runPromise(effect.pipe(Effect.provideService(PlatformService, platform)));
    // The kit joins the home's segments with `/`, on top of the backslashes `os.homedir()` used.
    const paths = await run(expandHookSourcePattern("C:\\me/.codex/plugins/cache/*/hooks.json"));

    expect(paths).toEqual([
      "C:\\me/.codex/plugins/cache/demo-app/hooks.json",
      "C:\\me/.codex/plugins/cache/notes.txt/hooks.json"
    ]);
    expect(listed).toEqual(["C:\\me/.codex/plugins/cache"]);
    // A file the pattern lists as a directory resolves below the nearest existing directory.
    expect(await run(Effect.forEach(paths, (path) => resolvePath(path)))).toEqual([
      "C:/me/.codex/plugins/cache/demo-app/hooks.json",
      "C:/me/.codex/plugins/cache/notes.txt/hooks.json"
    ]);
  });

  it("expands a directory that cannot be listed to nothing", async () => {
    const platform = {
      fs: { list: async () => Promise.reject(new Error("ENOENT")) }
    } as unknown as Platform;

    expect(
      await Effect.runPromise(
        expandHookSourcePattern("/u/me/.claude/skills/*/hooks/hooks.json").pipe(
          Effect.provideService(PlatformService, platform)
        )
      )
    ).toEqual([]);
  });
});
