import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  hookDialectConformance,
  probeRecipeConformance,
  sessionAdapterConformance,
  usageDecoderConformance
} from "@rivus/agent-kit-testing/public";
import { kilo } from "../src/identity.js";
import { kiloProbe } from "../src/discovery.js";
import { kiloHookDialect } from "../src/hooks.js";
import { kiloSamples } from "./fixtures/hooks.js";

import { kiloSessionAdapter } from "../src/sessions.js";
import { kiloUsageDecoder } from "../src/usage.js";
import { fixture } from "./support.js";

const { root, path, platform, cleanup } = await fixture();
afterAll(cleanup);

const samples = {
  versions: [
    {
      output: { code: 0, stdout: "7.8.40\n", stderr: "" },
      version: { output: "7.8.40", number: "7.8.40" }
    }
  ],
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
    {
      path: "~/.local/share/kilo/auth.json",
      json: { broken: { type: "api" } },
      reading: { loggedIn: false }
    },
    { path: "~/.local/share/kilo/auth.json", json: [], reading: undefined }
  ]
};

for (const [service, checks] of [
  ["discovery", probeRecipeConformance(kiloProbe, samples, { kilo })],
  ["hooks", hookDialectConformance(kiloHookDialect, { samples: kiloSamples }, { kilo: kiloHookDialect })],
  [
    "sessions",
    sessionAdapterConformance(kiloSessionAdapter, {
      platform,
      root,
      listsRoot: false,
      sessions: [
        {
          path,
          sessionId: "s1",
          records: 17,
          recordKeys: Array.from({ length: 17 }, (_, index) => `${path}\0${index + 1}`),
          capabilities: kiloSessionAdapter.capabilities,
          compactionShadowing: false
        }
      ]
    })
  ],
  [
    "usage",
    usageDecoderConformance(kiloUsageDecoder, {
      platform,
      home: { agent: "kilo", path: root, source: { kind: "default" } },
      sources: [{ path, records: 3 }]
    })
  ]
] as const) {
  describe(`kilo ${service} conformance`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
