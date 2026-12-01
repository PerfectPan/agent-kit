import { expect, it } from "vite-plus/test";
import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { auggie } from "../src/identity.js";
import { auggieProbe } from "../src/discovery.js";
import { auggieAcpProfile } from "../src/acp.js";

const providers = { identity: { auggie }, discovery: { auggie: auggieProbe } };

it("keeps platform credentials at the cache root and never returns their values", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    env: { AUGMENT_CACHE_DIR: "~/cache", AUGGIE_CODING_AGENT_DIR: "/agent", PATH: "/bin" },
    commands: { "/bin/auggie": { stdout: "1.2.3\ncommit: 87eb934e\nbuilt: 2026-11-25T02:34:57Z\n" } },
    files: {
      "/u/me/cache/session.json": JSON.stringify({
        accessToken: "test-token",
        tenantURL: "https://example.com"
      })
    }
  });
  const [found] = await detectAgents(platform, { agents: ["auggie"], providers });
  expect(found).toMatchObject({
    status: "runnable",
    version: { number: "1.2.3" },
    auth: { status: "logged-in", source: { path: "/u/me/cache/session.json" } }
  });
  expect(JSON.stringify(found)).not.toContain("test-token");
  expect(homeFromRule("auggie", auggie.home, platform).path).toBe("/agent");
});

it("does not mistake installed hooks/skills or invalid credentials for authentication", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    files: {
      "/u/me/.augment/settings.json": '{"hooks":{}}',
      "/u/me/.augment/skills/example/SKILL.md": "Example"
    }
  });
  expect((await detectAgents(platform, { agents: ["auggie"], providers }))[0]).toMatchObject({
    status: "missing",
    auth: { status: "unknown" }
  });
  for (const value of [{}, { accessToken: " ", tenantURL: "https://example.com" }, { accessToken: "token" }, null]) {
    expect(auggieProbe.auth!.credentialFiles![0]!.parse!(value)).toEqual({ loggedIn: false, method: "session" });
  }
});

it("launches native ACP without permission flags and documents its first-block system prompt", () => {
  expect(auggieAcpProfile).toMatchObject({ command: "auggie", args: ["--acp"], systemPrompt: { in: "first-block" } });
  expect(auggieAcpProfile.env).toEqual(expect.arrayContaining(["AUGMENT_*", "AUGGIE_*"]));
});
