import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { AgentCli } from "../src/application/ports.js";
import { removeTestHomes, testHome } from "./support/home.js";

const fixture = readFileSync(new URL("fixtures/npm-shim/agent.cmd", import.meta.url), "utf8");
const script = readFileSync(new URL("fixtures/npm-shim/cli.cjs", import.meta.url), "utf8");

afterEach(removeTestHomes);

// CI's windows job runs the package test script, including this fixture with the actual Windows Node platform.
describe.skipIf(process.platform !== "win32")("Windows npm-installed agent CLI", () => {
  for (const extension of ["cmd", "bat"]) {
    it.effect(`finds and runs a real .${extension} shim with literal arguments`, () => {
      const home = testHome();
      home.write(`bin/agent.${extension}`, fixture);
      home.write("bin/cli.cjs", script);
      const args = ["plugin", "add", "two words", 'a"b', "a&b|c^d", "%PATH%", "%1", "!HOME!", "<in>out", ""];
      return Effect.gen(function* () {
        const cli = yield* AgentCli;
        expect(yield* cli.available("agent")).toBe(true);
        const result = yield* cli.run({ agent: "test-agent", command: "agent", args });
        expect(result).toMatchObject({ code: 0, stdout: JSON.stringify(args), stderr: "", timedOut: false });
      }).pipe(Effect.provide(home.layer()));
    });
  }

  it.effect("reports an unsupported batch file as a CLI failure", () => {
    const home = testHome();
    home.write("bin/agent.cmd", "@echo unexpected\r\n");
    return Effect.gen(function* () {
      const cli = yield* AgentCli;
      const failure = yield* Effect.flip(cli.run({ agent: "test-agent", command: "agent", args: [] }));
      expect(failure).toMatchObject({
        _tag: "AgentCliFailure",
        reason: "failed",
        message: expect.stringContaining("Unsupported Windows shim")
      });
    }).pipe(Effect.provide(home.layer()));
  });
});
