import { expect, it, vi } from "vite-plus/test";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { createMemoryPlatform, type MemoryRunResult } from "@rivus/agent-kit-testing/public";
import { amp } from "../src/identity.js";
import { ampProbe } from "../src/discovery.js";

const providers = { identity: { amp }, discovery: { amp: ampProbe } };

it("does not mistake skills, plugin files, settings or saved credentials for a runnable CLI or valid login", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    files: {
      "/u/me/.config/amp/settings.json": "{}",
      "/u/me/.config/amp/plugins/observer.js": "export default function () {}",
      "/u/me/.agents/skills/review/SKILL.md": "# Review",
      "/u/me/.local/share/amp/secrets.json": "fixture, deliberately not parsed"
    }
  });
  const read = vi.spyOn(platform.fs, "read");
  const [result] = await detectAgents(platform, { agents: ["amp"], providers, authProbe: "commands" });
  expect(result).toMatchObject({ agent: "amp", status: "missing", auth: { status: "unknown" }, evidence: [] });
  expect(read).not.toHaveBeenCalled();
});

it.each([undefined, "  ", "fixture-api-key"])(
  "observes only nonblank key presence (%s), without running login commands",
  async (key) => {
    const run = vi.fn<(args: readonly string[]) => MemoryRunResult>((_args) => ({
      code: 0,
      stdout: "0.0.1796126448-gd31b65\n"
    }));
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/bin", AMP_API_KEY: key },
      files: { "/u/me/.profile": "" },
      commands: { "/bin/amp": run }
    });
    const [result] = await detectAgents(platform, { agents: ["amp"], providers, authProbe: "commands" });
    expect(result).toMatchObject({
      status: "runnable",
      problems: [],
      auth: { status: key?.trim() ? "logged-in" : "unknown" }
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toEqual(["--version"]);
    expect(JSON.stringify(result)).not.toContain("fixture-api-key");
  }
);
