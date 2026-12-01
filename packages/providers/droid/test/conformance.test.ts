import { describe, expect, it } from "vite-plus/test";
import { hookDialectConformance, probeRecipeConformance } from "@rivus/agent-kit-testing/public";
import { droidProbe } from "../src/discovery.js";
import { droidHookDialect } from "../src/hooks.js";
import { droid } from "../src/identity.js";
import { droidSamples } from "./fixtures/hooks.js";

for (const [service, checks] of [
  ["hooks", hookDialectConformance(droidHookDialect, { samples: droidSamples }, { droid: droidHookDialect })],
  [
    "discovery",
    probeRecipeConformance(
      droidProbe,
      {
        versions: [
          { output: { code: 0, stdout: "1.24.0\n", stderr: "" }, version: { output: "1.24.0", number: "1.24.0" } }
        ]
      },
      { droid }
    )
  ]
] as const) {
  describe(`droid ${service} conformance`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
