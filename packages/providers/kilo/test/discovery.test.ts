import { expect, it, vi } from "vite-plus/test";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { createMemoryPlatform, type MemoryRunResult } from "@rivus/agent-kit-testing/public";
import { kilo } from "../src/identity.js";
import { kiloProbe } from "../src/discovery.js";

const providers = { identity: { kilo }, discovery: { kilo: kiloProbe } };

it("does not treat installer files, legacy extension state or OpenCode state as a Kilo installation", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    files: {
      "/u/me/.config/kilo/kilo.json": "{}",
      "/u/me/.config/kilo/plugins/observer.js": "export default () => ({})",
      "/u/me/.agents/skills/review/SKILL.md": "# Review",
      "/u/me/.kilocode/cli/config.json": "{}",
      "/u/me/.local/share/opencode/auth.json": "{}",
      "/u/me/.local/share/opencode/opencode.db": "fixture"
    }
  });
  const [result] = await detectAgents(platform, { agents: ["kilo"], providers });
  expect(result).toMatchObject({ status: "missing", evidence: [] });
});

it.each(["kilo.db", "auth.json"])("follows XDG data for agent-owned %s without requiring a command", async (file) => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    env: { XDG_DATA_HOME: "/data" },
    files: { [`/data/kilo/${file}`]: "{}" }
  });
  const [result] = await detectAgents(platform, { agents: ["kilo"], providers });
  expect(result).toMatchObject({ status: "found" });
  expect(result?.evidence).toContainEqual(expect.objectContaining({ kind: "config", path: `/data/kilo/${file}` }));
});

it.each(["kilo", "kilocode"])("runs only --version for %s and never exposes credentials", async (command) => {
  const run = vi.fn<(args: readonly string[]) => MemoryRunResult>((_args) => ({ code: 0, stdout: "7.8.40\n" }));
  const platform = createMemoryPlatform({
    home: "/u/me",
    env: { PATH: "/bin", XDG_DATA_HOME: "/data" },
    commands: { [`/bin/${command}`]: run },
    files: {
      "/u/me/.profile": "",
      "/data/kilo/auth.json": JSON.stringify({ kilo: { type: "api", key: "fixture-secret-value" } })
    }
  });
  const [result] = await detectAgents(platform, { agents: ["kilo"], providers, authProbe: "commands" });
  expect(result).toMatchObject({
    status: "runnable",
    command: `/bin/${command}`,
    version: { number: "7.8.40" },
    auth: { status: "logged-in" }
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0]?.[0]).toEqual(["--version"]);
  expect(JSON.stringify(result)).not.toContain("fixture-secret-value");
});

it.each(["KILO_API_KEY", "KILO_AUTH_CONTENT"])("reports configured %s without exposing its value", async (name) => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    env: { [name]: "fixture-secret-value" },
    files: { "/u/me/.local/share/kilo/kilo.db": "fixture" }
  });
  const [result] = await detectAgents(platform, { agents: ["kilo"], providers, authProbe: "files" });
  expect(result?.auth.status).toBe("logged-in");
  expect(JSON.stringify(result)).not.toContain("fixture-secret-value");
});
