import { PlatformService } from "@rivus/agent-kit-platform/effect";
import type { DirEntry, Platform } from "@rivus/agent-kit-platform/public";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import type { ArtifactLocatorSnapshot } from "../../domain/install-plan/value-objects/artifact-locator.js";
import type { InstallAdapters } from "../../domain/bundle/spi/install-adapter.js";
import { memberKeysLookup } from "./observe.js";

/**
 * A platform that answers `realpath` for the paths that exist, through the links in `links`, each a directory that
 * stands for another; the path resolution of the kit needs nothing else of it.
 */
function platform(
  existing: readonly string[],
  links: Readonly<Record<string, string>>,
  listed: readonly DirEntry[]
): Platform {
  return {
    os: "linux",
    env: {},
    fs: {
      realpath: async (path: string) => {
        const real = Object.entries(links).find(([from]) => path === from || path.startsWith(`${from}/`));
        const target = real ? `${real[1]}${path.slice(real[0].length)}` : path;
        return existing.includes(target) ? target : undefined;
      },
      list: async () => listed
    }
  } as unknown as Platform;
}

describe("memberKeysLookup", () => {
  it("names the element locators of the event-list hook files the adapters declare, by resolved path, and no other", async () => {
    const adapters = {
      kimi: {
        hookSources: (context: { readonly home: string }) => [
          {
            path: `${context.home}/.kimi-code/config.toml`,
            format: "toml" as const,
            layout: "event-list" as const,
            pointer: "/hooks"
          }
        ]
      },
      "list-agent": {
        hookSources: (context: { readonly home: string }) => [
          {
            path: `${context.home}/.list/plugins/*/hooks.toml`,
            format: "toml" as const,
            layout: "event-list" as const
          },
          { path: `${context.home}/.list/settings.json`, format: "json" as const, layout: "grouped" as const }
        ]
      }
    } as unknown as InstallAdapters;
    // The home is a link, as a stored locator names where it leads; `.kimi-code` does not exist yet, `plugins` has
    // `a`, which exists, and `b`, which does not.
    const home = "/u/me";
    const real = "/real/home";
    const platform_ = platform(
      ["/u", "/real", real, `${real}/.list`, `${real}/.list/plugins`, `${real}/.list/plugins/a`],
      { [home]: real },
      [
        { name: "a", kind: "dir" },
        { name: "b", kind: "dir" }
      ]
    );
    const lookup = await Effect.runPromise(
      memberKeysLookup(adapters, { home, env: {} }).pipe(Effect.provideService(PlatformService, platform_))
    );
    const at = (path: string, pointer?: string): readonly string[] | undefined =>
      lookup({ kind: "toml-entry", path, pointer, member: "m" } as ArtifactLocatorSnapshot);

    expect(at(`${real}/.kimi-code/config.toml`, "/hooks")).toEqual(["event", "command"]);
    // A source without a pointer holds its list at `/hooks`.
    expect(at(`${real}/.list/plugins/a/hooks.toml`, "/hooks")).toEqual(["event", "command"]);
    expect(at(`${real}/.list/plugins/b/hooks.toml`, "/hooks")).toEqual(["event", "command"]);
    // The declared spelling of a path, another pointer in a listed file, a file of another layout and a file no
    // adapter declares name nothing.
    expect(at(`${home}/.kimi-code/config.toml`, "/hooks")).toBeUndefined();
    expect(at(`${real}/.list/plugins/a/hooks.toml`)).toBeUndefined();
    expect(at(`${real}/.kimi-code/config.toml`, "/mcp")).toBeUndefined();
    expect(at(`${real}/.list/settings.json`, "/hooks")).toBeUndefined();
    expect(at(`${real}/.other/config.toml`, "/hooks")).toBeUndefined();
  });
});
