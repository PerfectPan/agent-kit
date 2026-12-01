import { expect, it } from "vite-plus/test";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { agentEnv } from "@rivus/agent-kit-acp/public";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { gooseProbe } from "../src/discovery.js";
import { goose } from "../src/identity.js";
import { gooseAcpProfile } from "../src/acp.js";

const providers = { discovery: { goose: gooseProbe }, identity: { goose } };

it("does not use installer artifacts or uninspected secrets as installation or login evidence", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    files: {
      "/u/me/.agents/plugins/goose-test/hooks/hooks.json": "{}",
      "/u/me/.agents/skills/test/SKILL.md": "# Test",
      "/u/me/.config/goose/secrets.yaml": "unread: fixture-only"
    }
  });
  const [result] = await detectAgents(platform, { providers });
  expect(result).toMatchObject({ status: "missing", auth: { status: "unknown" } });
});

it.each([
  ["linux", { GOOSE_PATH_ROOT: "/portable" }, "/portable/data/sessions/sessions.db"],
  ["darwin", { XDG_DATA_HOME: "/data" }, "/data/goose/sessions/sessions.db"],
  ["win32", { APPDATA: "C:/Roaming" }, "C:/Roaming/Block/goose/data/sessions/sessions.db"]
] as const)("finds agent-owned database evidence on %s without revealing API keys", async (os, env, path) => {
  const platform = createMemoryPlatform({
    os,
    home: "/u/me",
    env: { ...env, OPENAI_API_KEY: "fixture-secret" },
    files: { [path]: "sqlite-fixture" }
  });
  const [result] = await detectAgents(platform, { providers });
  expect(result).toMatchObject({ status: "found", auth: { status: "logged-in" } });
  expect(JSON.stringify(result)).not.toContain("fixture-secret");
});

it("forwards ACP configuration and known provider credentials while excluding unrelated secrets", () => {
  const inherited = agentEnv(gooseAcpProfile, {
    GOOSE_PATH_ROOT: "/portable",
    GOOSE_PROVIDER: "anthropic",
    GOOSE_MODEL: "example",
    ANTHROPIC_API_KEY: "fixture",
    OPENAI_API_KEY: "fixture",
    XDG_CONFIG_HOME: "/config",
    APPDATA: "C:/Roaming",
    UNRELATED_SECRET: "hidden"
  });
  expect(inherited).toEqual({
    GOOSE_PATH_ROOT: "/portable",
    GOOSE_PROVIDER: "anthropic",
    GOOSE_MODEL: "example",
    ANTHROPIC_API_KEY: "fixture",
    OPENAI_API_KEY: "fixture",
    XDG_CONFIG_HOME: "/config",
    APPDATA: "C:/Roaming"
  });
  expect(gooseAcpProfile.args).toEqual(["acp"]);
});
