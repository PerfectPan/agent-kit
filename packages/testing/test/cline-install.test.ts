import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { agentEnv } from "@rivus/agent-kit-acp/public";
import { clineAcpProfile } from "@rivus/agent-kit-provider-cline/acp";
import { HarnessLive, applyInstall, planInstall, uninstall, verify } from "@rivus/agent-kit-harness/public";
import { readHookEvent } from "@rivus/agent-kit-harness/public/events";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import { PlatformService } from "@rivus/agent-kit-platform/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, expect, it } from "vite-plus/test";

import { builtinHookDialects as hooks, builtinInstallAdapters as install } from "./providers.js";
import { clineSamples } from "../../providers/cline/test/fixtures/hooks.js";

const homes: string[] = [];
const providers = { hooks, install };
const bundle = {
  owner: "cline-test",
  version: "1.0.0",
  digest: "fixture",
  artifacts: [{ type: "hooks" as const, command: "observer", events: { cline: ["agent_start"] } }]
};

function temp(): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "cline-install-")));
  homes.push(home);
  return home;
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

it("installs, forwards native stdin/control, verifies and removes only owned Cline files", async () => {
  const home = temp();
  const config = join(home, "config");
  const hookDir = join(config, "hooks");
  mkdirSync(hookDir, { recursive: true });
  const unrelated = join(hookDir, "PreToolUse.sh");
  writeFileSync(unrelated, "echo user-hook\n");
  const credentials = join(home, "data/settings/providers.json");
  mkdirSync(join(home, "data/settings"), { recursive: true });
  writeFileSync(credentials, "synthetic credentials left untouched");
  const capture = join(home, "capture.cjs");
  const received = join(home, "received.json");
  const control = '{"contextModification":"observed"}';
  writeFileSync(
    capture,
    `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(received)}, fs.readFileSync(0)); process.stdout.write(${JSON.stringify(control)});`
  );
  const installed = {
    ...bundle,
    artifacts: [
      {
        type: "hooks" as const,
        command: `"${process.execPath}" "${capture}"`,
        events: { cline: Object.keys(hooks.cline.events) }
      },
      {
        type: "skill" as const,
        name: "review",
        files: { "SKILL.md": "---\nname: review\ndescription: Review\n---\nReview" }
      }
    ]
  };
  const layer = HarnessLive.pipe(
    Layer.provideMerge(
      Layer.succeed(
        PlatformService,
        createNodePlatform({
          home,
          env: { CLINE_DIR: config, CLINE_DATA_DIR: join(home, "data") }
        })
      )
    )
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      const plan = yield* planInstall(installed, { agents: ["cline"], providers });
      expect(plan.status).toBe("ready");
      yield* applyInstall(plan);
      const report = yield* verify(bundle.owner, { providers });
      expect(report.artifacts).toHaveLength(10);
      expect(report.artifacts.every(({ status }) => status === "in-sync")).toBe(true);
      const eventFiles = {
        agent_start: "TaskStart",
        agent_resume: "TaskResume",
        agent_end: "TaskComplete",
        agent_abort: "TaskCancel",
        agent_error: "TaskError",
        tool_call: "PreToolUse",
        tool_result: "PostToolUse",
        prompt_submit: "UserPromptSubmit",
        session_shutdown: "SessionShutdown"
      };
      for (const [event, name] of Object.entries(eventFiles)) {
        const sample = clineSamples.find(({ expected }) => expected.nativeEvent === event)!;
        const result = spawnSync(process.execPath, [join(hookDir, `${name}.cjs`)], {
          input: JSON.stringify(sample.payload),
          encoding: "utf8",
          timeout: 5000
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(control);
        const payload = JSON.parse(readFileSync(received, "utf8"));
        expect(payload).toEqual(sample.payload);
        expect(readHookEvent("cline", payload, {}, { providers: { hooks } })).toEqual(sample.expected);
      }
      expect(existsSync(join(home, ".agents/skills/review/SKILL.md"))).toBe(true);
      const collision = yield* Effect.flip(
        planInstall({ ...bundle, owner: "another-app" }, { agents: ["cline"], providers })
      );
      expect(collision).toMatchObject({ _tag: "PlanConflict", conflicts: [{ step: { conflict: "other-owner" } }] });
      const removed = yield* uninstall(bundle.owner, { providers });
      expect(removed.kept).toEqual([]);
      for (const name of Object.values(eventFiles)) {
        expect(existsSync(join(hookDir, `${name}.cjs`))).toBe(false);
      }
      expect(existsSync(join(home, ".agents/skills/review"))).toBe(false);
      expect(readFileSync(unrelated, "utf8")).toBe("echo user-hook\n");
      expect(readFileSync(credentials, "utf8")).toBe("synthetic credentials left untouched");
    }).pipe(Effect.provide(layer))
  );
}, 30_000);

it("blocks installation over an unmanaged fixed event filename", async () => {
  const home = temp();
  const dir = join(home, ".cline/hooks");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "TaskStart.cjs");
  writeFileSync(path, "user-hook");
  const layer = HarnessLive.pipe(
    Layer.provideMerge(Layer.succeed(PlatformService, createNodePlatform({ home, env: {} })))
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const failure = yield* Effect.flip(planInstall(bundle, { agents: ["cline"], providers }));
      expect(failure).toMatchObject({ _tag: "PlanConflict", conflicts: [{ step: { conflict: "unmanaged-exists" } }] });
      expect(readFileSync(path, "utf8")).toBe("user-hook");
    }).pipe(Effect.provide(layer))
  );
});

it("bounds generated hook commands and stops their descendants", async () => {
  const home = temp();
  const survived = join(home, "survived");
  const child = join(home, "delayed.cjs");
  writeFileSync(child, `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(survived)}, "late"), 1000)`);
  const artifact = install.cline.renderHooks(
    "scan-directory",
    [
      {
        event: "tool_call",
        command: `"${process.execPath}" "${child}"`,
        agents: ["cline"],
        timeout: 0.1
      }
    ],
    bundle,
    { home, env: {} }
  )[0]!;
  const path = join(home, "hook.cjs");
  writeFileSync(path, artifact.content as string);
  const result = spawnSync(process.execPath, [path], { input: "{}", encoding: "utf8", timeout: 7000 });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(existsSync(survived)).toBe(false);
}, 15_000);

it("passes ACP data and credential paths through the allowlist without enabling auto approval", () => {
  const source = {
    PATH: "/bin",
    CLINE_DIR: "/config",
    CLINE_DATA_DIR: "/data",
    CLINE_SESSION_DATA_DIR: "/sessions",
    CLINE_DB_DATA_DIR: "/db",
    CLINE_PROVIDER_SETTINGS_PATH: "/providers.json",
    CLINE_API_KEY: "synthetic",
    CLINE_PROVIDER: "cline",
    CLINE_MODEL: "model",
    UNRELATED_SECRET: "excluded"
  };
  const { UNRELATED_SECRET: _excluded, ...expected } = source;
  expect(agentEnv(clineAcpProfile, source)).toEqual(expected);
  expect(clineAcpProfile.args).toEqual(["--acp"]);
});
