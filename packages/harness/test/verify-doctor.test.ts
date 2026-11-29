import { builtinInstallAdapters as testInstall } from "./support/providers.js";
import { builtinHookDialects as testHooks } from "./support/providers.js";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { LedgerRepository } from "../src/application/ports.js";
import { applyInstall } from "../src/application/use-cases/apply-install.js";
import { doctor } from "../src/application/use-cases/doctor.js";
import { inventory } from "../src/application/use-cases/inventory.js";
import { planInstall } from "../src/application/use-cases/plan-install.js";
import { verify } from "../src/application/use-cases/verify.js";
import { locatorKey } from "../src/domain/install-plan/value-objects/artifact-locator.js";
import type { LedgerSnapshot } from "../src/domain/ledger/aggregates/ledger.js";
import { demoBundle, SHIM } from "./support/bundles.js";
import { removeTestHomes, testHome } from "./support/home.js";

afterEach(removeTestHomes);

describe("verify", () => {
  it.effect(
    "S98: tells the user's changes, deletions and outdated content apart, and records a ledger that is behind",
    () => {
      const home = testHome();
      return Effect.gen(function* () {
        yield* applyInstall(
          yield* planInstall(demoBundle("1.0.0"), {
            agents: ["gemini-cli", "grok"],
            providers: { install: testInstall, hooks: testHooks }
          })
        );
        const before = yield* inventory();

        home.write(".grok/hooks/demo-app.json", "{}\n");
        // Someone wrote exactly what 2.0.0 wants into the extension's manifest.
        home.write(
          ".gemini/extensions/demo-app/gemini-extension.json",
          `${JSON.stringify({ name: "demo-app", version: "2.0.0" }, null, 2)}\n`
        );
        const plain = yield* verify("demo-app", {
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(
          plain.artifacts.map((artifact) => [artifact.locator.path.slice(home.home.length), artifact.status])
        ).toEqual([
          ["/.agents/skills/demo-skill", "in-sync"],
          ["/.gemini/extensions/demo-app", "user-modified"],
          ["/.grok/hooks/demo-app.json", "user-modified"]
        ]);
        expect(plain.acknowledged).toEqual([]);

        const withBundle = yield* verify("demo-app", {
          bundle: demoBundle("2.0.0"),
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(withBundle.acknowledged.map((locator) => locator.path)).toEqual([
          home.path(".gemini/extensions/demo-app")
        ]);
        expect(withBundle.artifacts.find((artifact) => artifact.locator.path.endsWith("demo-app"))?.status).toBe(
          "in-sync"
        );
        const after = yield* inventory();
        expect(after.revision).toBe(before.revision + 1);
      }).pipe(Effect.provide(home.layer()));
    }
  );

  it.effect(
    "verifies the ledger's agents even when one of them has no install adapter and the bundle does not need it",
    () => {
      const home = testHome();
      const bundle = demoBundle("1.0.0", {
        artifacts: [{ type: "hooks", command: SHIM, timeoutSeconds: 5, events: { grok: ["Stop"] } }]
      });
      return Effect.gen(function* () {
        yield* applyInstall(
          yield* planInstall(bundle, {
            agents: ["grok"],
            providers: { install: testInstall, hooks: testHooks }
          })
        );
        // Another tool recorded its own agent under the owner's entries; verify covers the ledger's agents.
        const stored = JSON.parse(home.read(".local/state/agent-kit/harness/user/ledger.json") ?? "{}");
        for (const entry of Object.values<(typeof stored.entries)[string]>(stored.entries)) {
          entry.agents = [...entry.agents, "my-agent"];
        }
        home.write(".local/state/agent-kit/harness/user/ledger.json", `${JSON.stringify(stored)}\n`);
        const report = yield* verify("demo-app", {
          bundle,
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(report.acknowledged).toEqual([]);
        expect(report.artifacts.map((artifact) => [artifact.locator.path, artifact.status])).toEqual([
          [home.path(".grok/hooks/demo-app.json"), "in-sync"]
        ]);
      }).pipe(Effect.provide(home.layer()));
    }
  );
});

describe("doctor", () => {
  it.effect.each(["existing", "removed"] as const)(
    "checks the full quoted hook program path when the file is %s",
    (state) => {
      const home = testHome();
      const program = home.path("bin/demo hook");
      const command = `'${program}' --agent {agent}`;
      home.write("bin/demo hook", "hook fixture\n");
      const bundle = demoBundle("1.0.0", {
        artifacts: [{ type: "hooks", command, timeoutSeconds: 5, events: { grok: ["Stop"] } }],
        legacyMarkers: []
      });
      const platform = {
        ...home.platform,
        clock: { now: () => 0, monotonic: () => 0 },
        process: {
          run: () => Promise.reject(new Error("Unexpected external command")),
          spawn: () => {
            throw new Error("Unexpected external command");
          },
          self: { host: "test", bootId: "test", pid: 1, startTime: 0 },
          identify: () => undefined
        }
      } satisfies typeof home.platform;
      return Effect.gen(function* () {
        yield* applyInstall(
          yield* planInstall(bundle, {
            agents: ["grok"],
            providers: { install: testInstall, hooks: testHooks }
          })
        );
        if (state === "removed") {
          yield* Effect.promise(() => home.platform.fs.remove(program));
        }
        const checks = yield* doctor({
          agents: ["grok"],
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(checks.filter((check) => check.name === "stale-path")).toEqual(
          state === "existing"
            ? []
            : [
                {
                  name: "stale-path",
                  status: "warn",
                  message: `${program} does not exist`,
                  locator: {
                    kind: "json-entry",
                    path: home.path(".grok/hooks/demo-app.json"),
                    pointer: "/hooks/Stop",
                    member: command.replace("{agent}", "grok"),
                    memberIn: "hook-group"
                  }
                }
              ]
        );
      }).pipe(Effect.provide(home.layer(platform)));
    }
  );

  it.effect(
    "reports hooks that never run, wrong timeout units, missing programs and duplicates; never changes them",
    () => {
      const home = testHome();
      const settings = `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [{ hooks: [{ type: "command", command: "/gone/bin/old-hook", timeout: 5 }] }],
            AfterAgent: [
              { hooks: [{ type: "command", command: "/gone/bin/old-hook", timeout: 5 }] },
              { hooks: [{ type: "command", command: "/gone/bin/old-hook", timeout: 5 }] }
            ]
          }
        },
        null,
        2
      )}\n`;
      home.write(".gemini/settings.json", settings);
      return Effect.gen(function* () {
        const checks = yield* doctor({
          agents: ["gemini-cli"],
          providers: { install: testInstall, hooks: testHooks }
        });
        const found = (name: string) =>
          checks.filter((check) => check.name === name).map((check) => check.locator?.pointer);
        expect(checks.find((check) => check.name === "ledger")).toMatchObject({ status: "ok" });
        expect(checks.find((check) => check.name === "lock")).toMatchObject({ status: "ok" });
        expect(found("unknown-event")).toEqual(["/hooks/PreToolUse"]);
        expect(found("timeout-unit")).toEqual(["/hooks/PreToolUse", "/hooks/AfterAgent", "/hooks/AfterAgent"]);
        expect(found("stale-path")).toHaveLength(3);
        expect(found("duplicate-hook")).toEqual(["/hooks/AfterAgent"]);
        expect(home.read(".gemini/settings.json")).toBe(settings);
      }).pipe(Effect.provide(home.layer()));
    }
  );

  it.effect("on Windows counts a program as present under an executable extension, a dot in its name or not", () => {
    const home = testHome();
    const present = String.raw`"C:\tools\notify" --x`;
    // A version in the name is no extension to the shells: cmd and PowerShell run `tool-1.2.exe` for it too.
    const versioned = String.raw`"C:\tools\tool-1.2" --x`;
    const missing = "C:/tools/other --x";
    home.write(
      ".gemini/settings.json",
      `${JSON.stringify(
        {
          hooks: {
            Stop: [
              { hooks: [{ type: "command", command: present }] },
              { hooks: [{ type: "command", command: versioned }] },
              { hooks: [{ type: "command", command: missing }] }
            ]
          }
        },
        null,
        2
      )}\n`
    );
    const stat = home.platform.fs.stat.bind(home.platform.fs);
    // The disk holds `notify.exe` and `tool-1.2.exe` only, as a Windows installation commonly does.
    const onDisk = new Set([String.raw`C:\tools\notify.exe`, String.raw`C:\tools\tool-1.2.exe`]);
    const platform = {
      ...home.platform,
      os: "win32",
      fs: {
        ...home.platform.fs,
        stat: (path: string, options?: { readonly followSymlinks?: boolean }) =>
          onDisk.has(path) ? Promise.resolve({ kind: "file", size: 0, mtimeMs: 0 }) : stat(path, options)
      }
    } satisfies typeof home.platform;
    return Effect.gen(function* () {
      const checks = yield* doctor({
        agents: ["gemini-cli"],
        providers: { install: testInstall, hooks: testHooks }
      });
      expect(checks.filter((check) => check.name === "stale-path").map((check) => check.message)).toEqual([
        "C:/tools/other does not exist"
      ]);
    }).pipe(Effect.provide(home.layer(platform)));
  });

  it.effect(
    "reads a hook file leniently: a timeout of another type counts as absent, and hooks it cannot read are skipped",
    () => {
      const home = testHome();
      home.write(
        ".gemini/settings.json",
        `${JSON.stringify(
          {
            hooks: {
              Stop: [{ hooks: [{ type: "command", command: "/gone/bin/old-hook", timeout: "5" }] }],
              PreToolUse: [{ hooks: [{ command: "/gone/bin/old-hook" }, "not a hook"] }],
              SessionStart: "not a list"
            }
          },
          null,
          2
        )}\n`
      );
      return Effect.gen(function* () {
        const checks = yield* doctor({
          agents: ["gemini-cli"],
          providers: { install: testInstall, hooks: testHooks }
        });
        const found = (name: string) =>
          checks.filter((check) => check.name === name).map((check) => check.locator?.pointer);
        expect(found("timeout-unit")).toEqual([]);
        expect(found("unknown-event")).toEqual(["/hooks/Stop", "/hooks/PreToolUse"]);
        expect(found("stale-path")).toEqual(["/hooks/Stop", "/hooks/PreToolUse"]);
      }).pipe(Effect.provide(home.layer()));
    }
  );

  it.effect(
    "S110: reports an old hook in a settings file next to the plugin that replaced it, in every agent that runs both",
    () => {
      const home = testHome();
      home.write(
        ".claude/settings.json",
        `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "npx legacy-demo hook --event Stop" }] }] } })}\n`
      );
      return Effect.gen(function* () {
        // Installed without the legacy markers, so the old hook stays.
        const bundle = demoBundle("1.0.0", { legacyMarkers: [] });
        yield* applyInstall(
          yield* planInstall(bundle, {
            agents: ["claude-code", "grok"],
            providers: { install: testInstall, hooks: testHooks }
          })
        );
        const checks = yield* doctor({
          agents: ["claude-code", "grok"],
          markers: ["legacy-demo hook", "demo-hook"],
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(checks.filter((check) => check.name === "duplicate-hook").map((check) => check.message)).toEqual([
          "claude-code runs 2 hooks of one application for Stop",
          "grok runs 2 hooks of one application for Stop"
        ]);
        expect(
          yield* doctor({
            agents: ["claude-code"],
            providers: { install: testInstall, hooks: testHooks }
          })
        ).not.toContainEqual(expect.objectContaining({ name: "duplicate-hook" }));
      }).pipe(Effect.provide(home.layer()));
    }
  );

  it.effect(
    "S140: counts a second bridge of one owner in a plugin directory as a duplicate, for every event it forwards",
    () => {
      const home = testHome();
      return Effect.gen(function* () {
        yield* applyInstall(
          yield* planInstall(demoBundle("1.0.0", { legacyMarkers: [] }), {
            agents: ["opencode", "pi"],
            providers: { install: testInstall, hooks: testHooks }
          })
        );
        // One bridge of the owner alone is clean, wherever the markers match its content.
        expect(
          (yield* doctor({
            agents: ["opencode", "pi"],
            markers: ["demo-hook"],
            providers: { install: testInstall, hooks: testHooks }
          })).filter((check) => check.name === "duplicate-hook")
        ).toEqual([]);
        // An older release's bridge under another name fires twice for every event, next to the installed one;
        // a file the agent does not load (other suffixes) is not counted.
        home.write(
          ".config/opencode/plugins/demo-app-duplicate.js",
          `// Generated for demo-app by @rivus/agent-kit\nconst COMMAND = "/opt/demo/bin/demo-hook --agent opencode"\n`
        );
        home.write(".config/opencode/plugins/demo-app-notes.txt", "/opt/demo/bin/demo-hook\n");
        home.write(
          ".pi/agent/extensions/demo-app-duplicate.ts",
          `// Generated for demo-app by @rivus/agent-kit\nconst COMMAND = "/opt/demo/bin/demo-hook --agent pi"\n`
        );
        const duplicates = (yield* doctor({
          agents: ["opencode", "pi"],
          markers: ["demo-hook"],
          providers: { install: testInstall, hooks: testHooks }
        })).filter((check) => check.name === "duplicate-hook");
        expect(
          duplicates.filter((check) => check.message.startsWith("opencode ")).map((check) => check.message)
        ).toEqual(
          Object.keys(testHooks.opencode.events)
            .toSorted()
            .map((event) => `opencode runs 2 hooks of one application for ${event}`)
        );
        expect(duplicates.filter((check) => check.message.startsWith("pi ")).map((check) => check.message)).toEqual(
          Object.keys(testHooks.pi.events)
            .toSorted()
            .map((event) => `pi runs 2 hooks of one application for ${event}`)
        );
        // The copy and the installed bridge carry the finding; the unloaded file never appears.
        expect(
          duplicates.every((check) => check.locator?.path.endsWith(".js") || check.locator?.path.endsWith(".ts"))
        ).toBe(true);
      }).pipe(Effect.provide(home.layer()));
    }
  );

  it.effect(
    "audits Claude Code's settings.local.json in the runner that loads it too, not in Claude Code's own audit",
    () => {
      const home = testHome();
      const settings = (variant: string) =>
        `${JSON.stringify({
          hooks: { Stop: [{ hooks: [{ type: "command", command: `npx legacy-demo hook --event Stop (${variant})` }] }] }
        })}\n`;
      home.write(".claude/settings.json", settings("settings.json"));
      home.write(".claude/settings.local.json", settings("settings.local.json"));
      return Effect.gen(function* () {
        // Grok runs both of Claude Code's files, so the application fires twice there.
        const grok = yield* doctor({
          agents: ["grok"],
          markers: ["legacy-demo hook"],
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(grok.filter((check) => check.name === "duplicate-hook").map((check) => check.message)).toEqual([
          "grok runs 2 hooks of one application for Stop"
        ]);
        // Claude Code's own audit reads neither file as a runner, so it sees one hook of the application.
        const claude = yield* doctor({
          agents: ["claude-code"],
          markers: ["legacy-demo hook"],
          providers: { install: testInstall, hooks: testHooks }
        });
        expect(claude.filter((check) => check.name === "duplicate-hook")).toEqual([]);
      }).pipe(Effect.provide(home.layer()));
    }
  );

  it("reports drift of owned Artifacts and a missing lock implementation", async () => {
    const home = testHome();
    await Effect.runPromise(
      Effect.flatMap(
        planInstall(demoBundle(), {
          agents: ["grok"],
          providers: { install: testInstall, hooks: testHooks }
        }),
        applyInstall
      ).pipe(Effect.provide(home.layer()))
    );
    home.write(".grok/hooks/demo-app.json", "{}\n");
    // A run of its own: Layers built in one run are shared by the Effects of that run.
    const checks = await Effect.runPromise(
      doctor({ agents: ["grok"], providers: { install: testInstall, hooks: testHooks } }).pipe(
        Effect.provide(home.layer({ ...home.platform, sqlite: undefined }))
      )
    );
    expect(checks.filter((check) => check.status !== "ok").map((check) => [check.name, check.message])).toEqual([
      ["drift", "user-modified"],
      ["lock", "the platform has no SQLite, and no other LedgerLock was provided"]
    ]);
  });

  it.effect("says why the ledger cannot be used and which record was refused, not the error's tag alone", () => {
    const home = testHome();
    const hook = {
      kind: "json-entry",
      path: String.raw`C:\me\.claude/settings.json`,
      pointer: "/hooks/Stop",
      member: "/opt/demo/bin/demo-hook --agent claude-code",
      memberIn: "hook-group"
    } as const;
    const entry = {
      locator: hook,
      owners: ["demo-app"],
      activeOwner: "demo-app",
      agents: ["claude-code"],
      bundleVersion: "1",
      toolVersion: "0.28.0",
      contentHash: `sha256:${"a".repeat(64)}`,
      preImage: { existed: false },
      appliedAt: "2026-11-01T00:00:00.000Z",
      entryRevision: 1
    };
    const forward = { ...hook, path: "C:/me/.claude/settings.json" };
    // Two entries for one hook, one spelled as 0.28.0 spelled the path and one as the kit does: nothing says which
    // record is true, so the ledger is refused, and the user is told which record to look at and what to do.
    home.write(
      ".local/state/agent-kit/harness/user/ledger.json",
      `${JSON.stringify({
        schemaVersion: 2,
        lineage: "lineage",
        revision: 1,
        entries: { [locatorKey(hook)]: entry, [locatorKey(forward)]: { ...entry, locator: forward } },
        pending: []
      })}\n`
    );
    return Effect.gen(function* () {
      const checks = yield* doctor({ agents: ["grok"], providers: { install: testInstall, hooks: testHooks } });
      const ledger = checks.find((check) => check.name === "ledger");
      expect(ledger).toMatchObject({ name: "ledger", status: "error" });
      // Both records are named as the file keys them, one per spelling, with the remedy; the file repository names
      // no file, as the message is the same for a repository that has none.
      expect(ledger?.message).toBe(
        "the ledger cannot be used: two entries name one locator once read with forward separators, as an earlier " +
          `version stored it under both spellings, under the keys ${locatorKey(hook)} and ${locatorKey(forward)}: ` +
          "keep the entry that describes what is installed and delete the other from the ledger"
      );
    }).pipe(Effect.provide(home.layer()));
  });

  it.effect("reports a ledger of an unknown version that a repository hands over unread, instead of failing", () => {
    // A repository that leaves the version to the kit hands over what a newer kit wrote: entries of another shape.
    // Read before its version is judged, such a record ends the use case as a defect, which nothing reports.
    const home = testHome();
    const newer = {
      schemaVersion: 4,
      lineage: "lineage",
      revision: 1,
      entries: { k: { target: "C:/x" } },
      pending: []
    };
    const unread = Layer.succeed(LedgerRepository, {
      // A repository that does not honor the port's declared return type.
      load: () => Effect.succeed(newer as unknown as LedgerSnapshot),
      save: () => Effect.die("unexpected save"),
      putPreImage: () => Effect.die("unexpected putPreImage"),
      getPreImage: () => Effect.die("unexpected getPreImage")
    });
    return Effect.gen(function* () {
      const checks = yield* doctor({ agents: ["grok"], providers: { install: testInstall, hooks: testHooks } });
      expect(checks.find((check) => check.name === "ledger")).toEqual({
        name: "ledger",
        status: "error",
        message: "the ledger cannot be used: schema version 4 is not supported; this kit reads 1, 2, 3"
      });
    }).pipe(Effect.provide(Layer.merge(home.layer(), unread)));
  });

  it.effect(
    "reads named-hooks sources: skips disabled hooks, handles grouped/flat entries and detects duplicates",
    () => {
      const home = testHome();
      const namedAdapter = {
        specificationVersion: "harness-v1" as const,
        agent: "named-agent",
        hookStrategies: ["native-plugin" as const],
        roots: (context: { readonly home: string }) => [`${context.home}/.named`],
        hookFile: () => "~/.named/hooks.json",
        renderHooks: () => [],
        renderSkill: () => [],
        hookSources: (context: { readonly home: string }) => [
          { path: `${context.home}/.named/hooks.json`, format: "json" as const, layout: "named-hooks" as const },
          {
            path: `${context.home}/.named/plugins/*/hooks.json`,
            format: "json" as const,
            layout: "named-hooks" as const
          }
        ]
      };
      const namedDialect = {
        specificationVersion: "harness-v1" as const,
        agent: "named-agent",
        delivery: "command" as const,
        timeout: { unit: "seconds" as const, default: 30 },
        output: {
          emptyStdout: "proceed" as const,
          invalidStdout: "proceed" as const,
          exitCode2: "proceed" as const,
          otherExitCodes: "proceed" as const,
          passThrough: "{}"
        },
        fields: { event: { paths: [["hookEventName"]] } },
        events: {
          PreToolUse: { lifecycle: { phase: "activity" as const } },
          SessionStart: { lifecycle: { phase: "start" as const, scope: "session" as const } }
        }
      };
      home.write(
        ".named/hooks.json",
        `${JSON.stringify({
          $schema: "https://example.invalid/hooks.schema.json",
          "disabled-hook": {
            enabled: false,
            SessionStart: [{ type: "command", command: "demo-marker start" }]
          },
          "a/b~c": {
            PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "demo-marker pre" }] }],
            SessionStart: [{ type: "command", command: "demo-marker start" }],
            UnknownEvent: [{ type: "command", command: "demo-marker unknown" }]
          }
        })}\n`
      );
      home.write(
        ".named/plugins/p1/hooks.json",
        `${JSON.stringify({
          p1: {
            PreToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: "demo-marker pre" }] }]
          }
        })}\n`
      );
      return Effect.gen(function* () {
        const checks = yield* doctor({
          agents: ["named-agent"],
          markers: ["demo-marker"],
          providers: {
            install: { "named-agent": namedAdapter },
            hooks: { "named-agent": namedDialect }
          }
        });
        const duplicates = checks.filter((check) => check.name === "duplicate-hook").map((check) => check.message);
        expect(duplicates).toEqual(["named-agent runs this hook twice for PreToolUse"]);
        const unknown = checks.filter((check) => check.name === "unknown-event");
        expect(unknown).toHaveLength(1);
        expect(unknown[0]?.locator).toMatchObject({
          pointer: "/a~1b~0c/UnknownEvent",
          memberIn: "element"
        });
      }).pipe(Effect.provide(home.layer()));
    }
  );
});
