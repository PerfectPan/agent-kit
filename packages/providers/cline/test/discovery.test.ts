import { expect, it, vi } from "vite-plus/test";
import { detectAgents } from "@rivus/agent-kit-discovery/public";
import { createMemoryPlatform, type MemoryRunResult } from "@rivus/agent-kit-testing/public";
import { cline } from "../src/identity.js";
import { clineProbe } from "../src/discovery.js";

const providers = { identity: { cline }, discovery: { cline: clineProbe } };

it("does not identify an editor extension, SDK state or installed skills as the CLI", async () => {
  const platform = createMemoryPlatform({
    home: "/u/me",
    files: {
      "/u/me/.vscode/extensions/cline.cline/package.json": "{}",
      "/u/me/.cline/hooks/TaskStart.cjs": "",
      "/u/me/.agents/skills/review/SKILL.md": "Review",
      "/u/me/.cline/data/settings/providers.json": "not read",
      "/u/me/.cline/data/sessions/example/messages.json": "[]"
    }
  });
  const read = vi.spyOn(platform.fs, "read");
  const [result] = await detectAgents(platform, { agents: ["cline"], providers, authProbe: "commands" });
  expect(result).toMatchObject({
    agent: "cline",
    kind: "cli",
    status: "missing",
    auth: { status: "unknown" },
    evidence: []
  });
  expect(read).not.toHaveBeenCalled();
});

it.each([undefined, "  ", "fixture-key"])(
  "observes only key presence (%s), without opening saved credentials",
  async (key) => {
    const run = vi.fn<(args: readonly string[]) => MemoryRunResult>(() => ({ code: 0, stdout: "3.0.76\n" }));
    const platform = createMemoryPlatform({
      home: "/u/me",
      env: { PATH: "/bin", CLINE_API_KEY: key, CLINE_DIR: "/config", CLINE_DATA_DIR: "/data" },
      files: { "/u/me/.profile": "", "/data/settings/providers.json": "private fixture" },
      commands: { "/bin/cline": run }
    });
    const read = vi.spyOn(platform.fs, "read");
    const [result] = await detectAgents(platform, { agents: ["cline"], providers, authProbe: "commands" });
    expect(result).toMatchObject({
      status: "runnable",
      problems: [],
      auth: { status: key?.trim() ? "logged-in" : "unknown" }
    });
    expect(run.mock.calls.map(([args]) => args)).toEqual([["--version"]]);
    expect(read).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("fixture-key");
  }
);
