import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { createNodeProcess } from "../src/process.js";

const fixture = readFileSync(new URL("fixtures/npm-shim/agent.cmd", import.meta.url), "utf8");
const script = readFileSync(new URL("fixtures/npm-shim/cli.cjs", import.meta.url), "utf8");
const homes: string[] = [];

function shim(extension = "cmd") {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-kit npm & ^ %PATH% !-")));
  homes.push(home);
  const target = "cli & ^ %PATH% !.cjs";
  const command = join(home, `agent.${extension}`);
  writeFileSync(command, fixture.replace("cli.cjs", target));
  writeFileSync(join(home, target), script);
  // A shim-local Node must not choose the runtime, and PATH deliberately contains no Node.
  writeFileSync(join(home, "node.exe"), "not an executable");
  return { home, command, process: createNodeProcess({ PATH: home, MARKER: "injected" }, "win32") };
}

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// The explicit os exercises resolution on every host; on Windows these same cases also exercise native argv quoting.
describe("npm shim execution", () => {
  it.each(["cmd", "bat", "CMD", "BAT"])("runs .%s with the host Node and unchanged arguments", async (extension) => {
    const test = shim(extension);
    const marker = join(test.home, "injected.txt");
    const args = [
      "",
      "two words",
      'embedded "quotes"',
      String.raw`backslash\"quote`,
      "trailing space and slash\\",
      "&",
      "|",
      "^",
      "%",
      "%PATH%",
      "%1",
      "%%",
      "!MARKER!",
      "<in>out",
      "(a) && b || c",
      "line one\r\nline two",
      "中文🙂",
      `" & echo injected > "${marker}" & rem "`
    ];
    const result = await test.process.run(test.command, args, { cwd: test.home, timeoutMs: 10_000 });
    expect(result).toEqual({
      code: 0,
      signal: null,
      timedOut: false,
      stderr: "shim stderr",
      stdout: JSON.stringify({ args, node: process.execPath, cwd: test.home, marker: "injected" })
    });
    expect(existsSync(marker)).toBe(false);
  });

  it("preserves explicit environment, working directory and nonzero exit status", async () => {
    const test = shim();
    const result = await test.process.run(test.command, ["plugin", "remove"], {
      cwd: test.home,
      env: { MARKER: "explicit", SHIM_EXIT_CODE: "7" },
      timeoutMs: 10_000
    });
    expect(result).toMatchObject({ code: 7, stderr: "shim stderr", timedOut: false });
    expect(result.stdout).toBe(
      JSON.stringify({ args: ["plugin", "remove"], node: process.execPath, cwd: test.home, marker: "explicit" })
    );
  });

  it("terminates a shim's Node process on timeout or abort", async () => {
    const test = shim();
    const options = { env: { SHIM_WAIT: "1" }, timeoutMs: 200 };
    expect(await test.process.run(test.command, [], options)).toMatchObject({
      code: null,
      signal: "SIGTERM",
      timedOut: true
    });
    const controller = new AbortController();
    const pending = test.process.run(test.command, [], { ...options, timeoutMs: 10_000, signal: controller.signal });
    const reason = new Error("stop shim");
    const timer = setTimeout(() => controller.abort(reason), 200);
    try {
      await expect(pending).rejects.toBe(reason);
    } finally {
      clearTimeout(timer);
    }
    await expect(
      test.process.run(join(test.home, "missing.cmd"), [], { ...options, signal: AbortSignal.abort(reason) })
    ).rejects.toBe(reason);
  });

  it("rejects an unsupported wrapper without executing any batch command", async () => {
    const test = shim();
    const marker = join(test.home, "injected.txt");
    writeFileSync(test.command, `${fixture}echo injected > "${marker}"\r\n`);
    await expect(test.process.run(test.command, [], { timeoutMs: 10_000 })).rejects.toMatchObject({
      code: "EINVAL",
      message: expect.stringContaining("Unsupported Windows shim")
    });
    expect(existsSync(marker)).toBe(false);
  });

  it("does not search for a relative shim in PATH or the child's working directory", async () => {
    const test = shim();
    await expect(test.process.run("agent.cmd", [], { cwd: test.home, timeoutMs: 10_000 })).rejects.toMatchObject({
      code: "EINVAL"
    });
  });

  it("reports a missing shim as a start failure", async () => {
    const test = shim();
    rmSync(test.command);
    await expect(test.process.run(test.command, [], { timeoutMs: 10_000 })).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")("keeps POSIX .cmd executables on the ordinary no-shell path", async () => {
    const test = shim();
    writeFileSync(test.command, script.replace("#!/usr/bin/env node", `#!${process.execPath}`));
    chmodSync(test.command, 0o755);
    const result = await createNodeProcess({}, "linux").run(test.command, ["%PATH%", "a&b"], {
      cwd: test.home,
      timeoutMs: 10_000
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(JSON.stringify({ args: ["%PATH%", "a&b"], node: process.execPath, cwd: test.home }));
  });
});
