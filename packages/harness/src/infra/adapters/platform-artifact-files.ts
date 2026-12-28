import { AgentKitError, definedFields, ok, type Result } from "@rivus/agent-kit-catalog/public";
import type { Platform } from "@rivus/agent-kit-platform/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as z from "zod/mini";

import {
  ArtifactFiles,
  type ArtifactFailure,
  type ArtifactFilesShape,
  type ArtifactIoFailure,
  type ArtifactRead,
  type EntryChange
} from "../../application/ports.js";
import type { ArtifactSource } from "../../domain/bundle/spi/install-adapter.js";
import {
  type ArtifactLocatorSnapshot,
  locatorPointer
} from "../../domain/install-plan/value-objects/artifact-locator.js";
import type { ArtifactContent } from "../../domain/ledger/value-objects/content-hash.js";
import type { JsonValue } from "../../lib/json.js";
import type { Document } from "../services/document.js";
import { entryEdits, entryValue, listEntries } from "../services/config-entries.js";
import { editJsonc, parseJsonc } from "./jsonc-editor.js";
import { readText } from "../services/read-text.js";
import { editToml, parseToml } from "./toml-editor.js";

type FilesPlatform = Pick<Platform, "fs">;
type Format = "json" | "toml";

/** A registration stores `{ enabled: false }` to say it is switched off; anything else counts as enabled. */
const DisabledRegistration = z.looseObject({ enabled: z.literal(false) });
const DirectoryContent = z.record(z.string(), z.string());

const parentOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));

function io(path: string, operation: ArtifactIoFailure["operation"], cause: unknown): ArtifactIoFailure {
  return {
    _tag: "ArtifactIoFailure",
    path,
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  };
}

function attempt<A>(path: string, operation: ArtifactIoFailure["operation"], run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => io(path, operation, cause) });
}

function fromParse<A, E extends ArtifactFailure>(
  path: string,
  result: Result<A, E>
): Effect.Effect<A, ArtifactFailure> {
  return result.ok ? Effect.succeed(result.value) : Effect.fail({ ...result.error, path });
}

/** Every regular file under `dir`; links are reported separately and never followed. */
async function readTree(
  platform: FilesPlatform,
  dir: string,
  prefix = "",
  links: string[] = []
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  if ((await platform.fs.stat(dir))?.kind === "symlink") {
    links.push(dir);
    return files;
  }
  for (const entry of await platform.fs.list(dir)) {
    const path = `${dir}/${entry.name}`;
    const kind = (await platform.fs.stat(path))?.kind;
    if (kind === "symlink") {
      links.push(path);
    } else if (kind === "dir") {
      Object.assign(files, await readTree(platform, path, `${prefix}${entry.name}/`, links));
    } else if (kind === "file") {
      files[`${prefix}${entry.name}`] = (await readText(platform, path)) ?? "";
    }
  }
  return files;
}

/** Removes `dir` and the directories under it that hold nothing, deepest first; anything else stays. */
async function pruneEmpty(platform: FilesPlatform, dir: string): Promise<void> {
  const stat = await platform.fs.stat(dir);
  if (stat?.kind !== "dir") {
    return;
  }
  for (const entry of await platform.fs.list(dir)) {
    if (entry.kind === "dir") {
      await pruneEmpty(platform, `${dir}/${entry.name}`);
    }
  }
  if ((await platform.fs.list(dir)).length === 0) {
    await platform.fs.remove(dir);
  }
}

function formatOf(locator: ArtifactLocatorSnapshot): Format {
  return locator.kind === "toml-entry" ? "toml" : "json";
}

function parseDocument(format: Format, text: string): Result<Document | undefined, ArtifactFailure> {
  return format === "toml" ? parseToml(text) : parseJsonc(text);
}

function editDocument(
  format: Format,
  text: string | undefined,
  data: Document | undefined,
  locator: ArtifactLocatorSnapshot,
  value: JsonValue | undefined
): Result<string, ArtifactFailure> {
  const edits = entryEdits(data, locator, value);
  if (!edits.ok) {
    return edits;
  }
  return format === "toml" ? editToml(text, data, edits.value) : ok(editJsonc(text, edits.value));
}

function unsupported(locator: ArtifactLocatorSnapshot): never {
  throw new AgentKitError("capability-unsupported", `ArtifactFiles does not handle ${locator.kind} Artifacts`);
}

async function linkedAncestorOf(fs: Platform["fs"], path: string): Promise<string | undefined> {
  for (let current = path; current !== ""; current = parentOf(current)) {
    if ((await fs.stat(current))?.kind === "symlink") {
      return (await fs.realpath(current)) ?? current;
    }
  }
  return undefined;
}

async function assertWritable(fs: Platform["fs"], path: string): Promise<void> {
  if ((await linkedAncestorOf(fs, path)) !== undefined) {
    throw new Error(`Refusing to modify a symlinked path: ${path}`);
  }
}

async function writeDirectoryContent(
  platform: FilesPlatform,
  path: string,
  files: Readonly<Record<string, string>>
): Promise<void> {
  const { fs } = platform;
  await assertWritable(fs, path);
  const links: string[] = [];
  const previous = (await fs.stat(path))?.kind === "dir" ? await readTree(platform, path, "", links) : {};
  if (links.length > 0) {
    throw new Error(`Refusing to modify a directory containing symlinks: ${path}`);
  }
  await fs.mkdir(path);
  // The precondition was re-checked just before, so files not in the new content are the old content's.
  for (const name of Object.keys(previous)) {
    if (!Object.hasOwn(files, name)) {
      await assertWritable(fs, `${path}/${name}`);
      await fs.remove(`${path}/${name}`);
    }
  }
  for (const [name, text] of Object.entries(files)) {
    await assertWritable(fs, `${path}/${name}`);
    await fs.mkdir(parentOf(`${path}/${name}`));
    await fs.writeAtomic(`${path}/${name}`, text);
  }
  for (const entry of await fs.list(path)) {
    if (entry.kind === "dir") {
      await pruneEmpty(platform, `${path}/${entry.name}`);
    }
  }
}

async function removeDirectoryContent(platform: FilesPlatform, path: string): Promise<void> {
  const { fs } = platform;
  await assertWritable(fs, path);
  const stat = await fs.stat(path);
  if (stat?.kind !== "dir") {
    await fs.remove(path);
    return;
  }
  const links: string[] = [];
  const files = await readTree(platform, path, "", links);
  if (links.length > 0) {
    throw new Error(`Refusing to remove a directory containing symlinks: ${path}`);
  }
  for (const name of Object.keys(files)) {
    await assertWritable(fs, `${path}/${name}`);
    await fs.remove(`${path}/${name}`);
  }
  await pruneEmpty(platform, path);
}

function makeArtifactFiles(platform: FilesPlatform): ArtifactFilesShape {
  const { fs } = platform;
  const writable = (path: string) => assertWritable(fs, path);

  /** The path itself as found, and what it points to when it is a symlink. */
  const inspect = (path: string) =>
    attempt(path, "read", async () => {
      const own = await fs.stat(path);
      if (own?.kind !== "symlink") {
        return { stat: own, symlinkTarget: await linkedAncestorOf(fs, parentOf(path)) };
      }
      return { stat: await fs.stat(path, { followSymlinks: true }), symlinkTarget: (await fs.realpath(path)) ?? path };
    });

  const document = (path: string, format: Format) =>
    Effect.gen(function* () {
      const text = yield* attempt(path, "read", () => readText(platform, path));
      const data = text === undefined ? undefined : yield* fromParse(path, parseDocument(format, text));
      return { text, data };
    });

  const read = (locator: ArtifactLocatorSnapshot): Effect.Effect<ArtifactRead | undefined, ArtifactFailure> =>
    Effect.gen(function* () {
      const { path } = locator;
      const { stat, symlinkTarget } = yield* inspect(path);
      if (stat === undefined) {
        // A dangling link still occupies the path.
        return symlinkTarget === undefined
          ? undefined
          : definedFields({ kind: "symlink", content: "", symlinkTarget } satisfies ArtifactRead);
      }
      switch (locator.kind) {
        case "file":
        case "dir":
          if (stat.kind === "dir") {
            const links: string[] = [];
            const content = yield* attempt(path, "read", () => readTree(platform, path, "", links));
            const target = symlinkTarget ?? links[0];
            return definedFields({ kind: "dir", content, symlinkTarget: target } satisfies ArtifactRead);
          }
          return definedFields({
            kind: "file",
            content: (yield* attempt(path, "read", () => readText(platform, path))) ?? "",
            symlinkTarget
          } satisfies ArtifactRead);
        case "json-entry":
        case "toml-entry": {
          const { data } = yield* document(path, formatOf(locator));
          const value = yield* fromParse(path, entryValue(data, locator));
          return value === undefined
            ? undefined
            : definedFields({ kind: locator.kind, content: value, symlinkTarget } satisfies ArtifactRead);
        }
        case "cli-registration": {
          // An explicitly disabled registration cannot run even when its cached content is unchanged.
          const format: Format = path.endsWith(".toml") ? "toml" : "json";
          const { data } = yield* document(path, format);
          const value = yield* fromParse(
            path,
            entryValue(data, { kind: "json-entry", path, pointer: locatorPointer(locator) })
          );
          const enabled = value === undefined || !DisabledRegistration.safeParse(value).success;
          return value === undefined
            ? undefined
            : definedFields({ kind: "cli-registration", content: enabled, symlinkTarget } satisfies ArtifactRead);
        }
        default:
          return unsupported(locator);
      }
    });

  const writeFile = (path: string, text: string) =>
    attempt(path, "write", async () => {
      await writable(path);
      await fs.mkdir(parentOf(path));
      await fs.writeAtomic(path, text);
    });

  const write = (locator: ArtifactLocatorSnapshot, content: ArtifactContent): Effect.Effect<void, ArtifactFailure> =>
    Effect.gen(function* () {
      const { path } = locator;
      switch (locator.kind) {
        case "file":
          return yield* writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
        case "dir": {
          const parsed = DirectoryContent.safeParse(content);
          if (!parsed.success) {
            return yield* Effect.fail(
              io(path, "write", new Error("Expected directory content to map names to strings"))
            );
          }
          yield* attempt(path, "write", () => writeDirectoryContent(platform, path, parsed.data));
          return;
        }
        case "json-entry":
        case "toml-entry": {
          const format = formatOf(locator);
          const { text, data } = yield* document(path, format);
          const next = yield* fromParse(path, editDocument(format, text, data, locator, content));
          return yield* writeFile(path, next);
        }
        default:
          return unsupported(locator);
      }
    });

  const remove: ArtifactFilesShape["remove"] = (locator, options) =>
    Effect.gen(function* () {
      const { path } = locator;
      switch (locator.kind) {
        case "file":
          return yield* attempt(path, "remove", async () => {
            await writable(path);
            await fs.remove(path);
          });
        case "dir":
          return yield* attempt(path, "remove", () => removeDirectoryContent(platform, path));
        case "json-entry":
        case "toml-entry": {
          const format = formatOf(locator);
          const { text, data } = yield* document(path, format);
          if (text === undefined) {
            return;
          }
          if ((yield* fromParse(path, entryValue(data, locator))) === undefined) {
            return;
          }
          const next = yield* fromParse(path, editDocument(format, text, data, locator, undefined));
          // entryEdits already prunes the removed entry's containers. Any remaining key or comment belongs to
          // someone else, even when its parsed value is empty.
          if (
            options?.removeEmptyFile === true &&
            (next.trim() === "" || (format === "json" && /^\s*\{\s*\}\s*$/.test(next)))
          ) {
            return yield* attempt(path, "remove", async () => {
              await writable(path);
              await fs.remove(path);
            });
          }
          return next === text ? undefined : yield* writeFile(path, next);
        }
        default:
          return unsupported(locator);
      }
    });

  const scan = (source: ArtifactSource) =>
    Effect.gen(function* () {
      if (source.kind === "file") {
        const locator: ArtifactLocatorSnapshot = { kind: "file", path: source.path };
        const found = yield* read(locator);
        return found === undefined ? [] : [{ locator, read: found }];
      }
      if (source.kind === "files") {
        const { dir } = source;
        const stat = yield* attempt(dir, "read", () => fs.stat(dir, { followSymlinks: true }));
        if (stat?.kind !== "dir") {
          return [];
        }
        const files = [];
        for (const entry of yield* attempt(dir, "read", () => fs.list(dir))) {
          if (
            source.extensions !== undefined &&
            !source.extensions.some((extension) => entry.name.endsWith(extension))
          ) {
            continue;
          }
          if (entry.kind === "file" || entry.kind === "symlink") {
            const locator: ArtifactLocatorSnapshot = { kind: "file", path: `${dir}/${entry.name}` };
            const found = yield* read(locator);
            if (found?.kind === "file") {
              files.push({ locator, read: found });
            }
          }
        }
        return files;
      }
      const { path, format, pointer, memberIn, memberKeys } = source;
      const { symlinkTarget } = yield* inspect(path);
      const { data } = yield* document(path, format);
      const kind = format === "toml" ? "toml-entry" : "json-entry";
      return listEntries(data, pointer, memberIn, memberKeys).map((entry) => ({
        locator: { kind, path, ...entry.locator } as ArtifactLocatorSnapshot,
        read: definedFields({ kind, content: entry.value, symlinkTarget } satisfies ArtifactRead)
      }));
    });

  const preview = (path: string, format: Format, changes: readonly EntryChange[]) =>
    Effect.gen(function* () {
      const { text: before } = yield* document(path, format);
      let after = before;
      for (const change of changes) {
        const data = after === undefined ? undefined : yield* fromParse(path, parseDocument(format, after));
        after = yield* fromParse(path, editDocument(format, after, data, change.locator, change.content));
      }
      return definedFields({ before, after });
    });

  return { read, write, remove, scan, preview };
}

/**
 * The agents' files through `PlatformService`: JSON and JSONC entries edited with jsonc-parser, TOML entries with
 * `@decimalturn/toml-patch`, both keeping comments and formatting; whole files written atomically.
 */
export const PlatformArtifactFilesLive: Layer.Layer<ArtifactFiles, never, PlatformService> = Layer.effect(
  ArtifactFiles,
  Effect.gen(function* () {
    return makeArtifactFiles(yield* PlatformService);
  })
);
