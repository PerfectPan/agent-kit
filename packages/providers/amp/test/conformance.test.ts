import { describe, expect, it } from "vite-plus/test";
import { hookDialectConformance, probeRecipeConformance } from "@rivus/agent-kit-testing/public";
import { ampProbe } from "../src/discovery.js";
import { ampHookDialect } from "../src/hooks.js";
import { amp } from "../src/identity.js";
import { ampSamples } from "./fixtures/hooks.js";

const samples = {
  versions: [
    ["0.0.1775477433-g5ea8dd", "released 2026-04-06T12:14:12.496Z, 7mo ago"],
    ["0.0.1796126448-gd31b65", "released 2026-12-01T12:00:48.000Z, 1h ago"]
  ].map(([number, release]) => {
    const output = `${number} (${release})`;
    return { output: { code: 0, stdout: `${output}\n`, stderr: "" }, version: { output, number } };
  })
};

for (const [service, checks] of [
  ["hooks", hookDialectConformance(ampHookDialect, { samples: ampSamples }, { amp: ampHookDialect })],
  ["discovery", probeRecipeConformance(ampProbe, samples, { amp })]
] as const) {
  describe(`amp ${service} conformance`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
