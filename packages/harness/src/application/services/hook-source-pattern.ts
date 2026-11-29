import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";

/**
 * The file paths a hook source pattern names: its segments by `/`, each `*` segment expanded to the entries of its
 * directory that match it. The first segment is kept as written: empty for a root path, the drive for a Windows
 * path. A directory that cannot be listed expands to nothing.
 */
export function expandHookSourcePattern(pattern: string): Effect.Effect<readonly string[], never, PlatformService> {
  return Effect.gen(function* () {
    const { fs } = yield* PlatformService;
    const segments = pattern.split("/");
    let paths = [segments[0] ?? ""];
    for (const segment of segments.slice(1)) {
      if (!segment.includes("*")) {
        paths = paths.map((path) => `${path}/${segment}`);
        continue;
      }
      const matcher = new RegExp(
        `^${segment
          .split("*")
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`
      );
      const next: string[] = [];
      for (const dir of paths) {
        const entries = yield* Effect.promise(() => fs.list(dir).catch(() => []));
        next.push(...entries.filter((entry) => matcher.test(entry.name)).map((entry) => `${dir}/${entry.name}`));
      }
      paths = next;
    }
    return paths;
  });
}
