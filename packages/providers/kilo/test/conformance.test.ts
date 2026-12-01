import { describe, expect, it } from "vite-plus/test";
import { hookDialectConformance, probeRecipeConformance } from "@rivus/agent-kit-testing/public";
import { kilo } from "../src/identity.js";
import { kiloProbe } from "../src/discovery.js";
import { kiloHookDialect } from "../src/hooks.js";
import { kiloSamples } from "./fixtures/hooks.js";

const samples = {
  versions: [{ output: { code: 0, stdout: "7.8.40\n", stderr: "" }, version: { output: "7.8.40", number: "7.8.40" } }],
  credentialFiles: [
    {
      path: "~/.local/share/kilo/auth.json",
      json: { kilo: { type: "api", key: "fixture" } },
      reading: { loggedIn: true }
    },
    {
      path: "~/.local/share/kilo/auth.json",
      json: { kilo: { type: "oauth", refresh: "r", access: "a", expires: 1 } },
      reading: { loggedIn: true }
    },
    {
      path: "~/.local/share/kilo/auth.json",
      json: { other: { type: "wellknown", key: "k", token: "t" } },
      reading: { loggedIn: true }
    },
    { path: "~/.local/share/kilo/auth.json", json: { broken: { type: "api" } }, reading: { loggedIn: false } },
    { path: "~/.local/share/kilo/auth.json", json: [], reading: undefined }
  ]
};

for (const [service, checks] of [
  ["discovery", probeRecipeConformance(kiloProbe, samples, { kilo })],
  ["hooks", hookDialectConformance(kiloHookDialect, { samples: kiloSamples }, { kilo: kiloHookDialect })]
] as const) {
  describe(`kilo ${service} conformance`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
