import { describe, expect, it } from "vite-plus/test";
import { hookDialectConformance, probeRecipeConformance } from "@rivus/agent-kit-testing/public";
import { clineProbe } from "../src/discovery.js";
import { clineHookDialect } from "../src/hooks.js";
import { cline } from "../src/identity.js";
import { clineSamples } from "./fixtures/hooks.js";

const samples = {
  versions: [{ output: { code: 0, stdout: "3.0.76\n", stderr: "" }, version: { output: "3.0.76", number: "3.0.76" } }]
};

for (const [service, checks] of [
  ["hooks", hookDialectConformance(clineHookDialect, { samples: clineSamples }, { cline: clineHookDialect })],
  ["discovery", probeRecipeConformance(clineProbe, samples, { cline })]
] as const) {
  describe(`cline ${service} conformance`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
