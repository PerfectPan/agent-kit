import { describe, expect, it } from "vite-plus/test";
import {
  createMemoryPlatform,
  hookDialectConformance,
  probeRecipeConformance,
  sessionAdapterConformance,
  usageDecoderConformance
} from "@rivus/agent-kit-testing/public";
import { nodeReadFs } from "../../../testing/test/support.js";
import { clineProbe } from "../src/discovery.js";
import { clineHookDialect } from "../src/hooks.js";
import { cline } from "../src/identity.js";
import { clineSamples } from "./fixtures/hooks.js";
import { clineSessionAdapter } from "../src/sessions.js";
import { clineUsageDecoder } from "../src/usage.js";
import { files, fixtureRoot, path, root, snapshot } from "./support.js";

const oversized = { root: "/large", file: "/large/big/big.messages.json" };
const platform = createMemoryPlatform({
  files: {
    ...files,
    [oversized.file]: JSON.stringify({
      ...snapshot,
      sessionId: "big",
      messages: [{ role: "user", content: "a".repeat(150000) }]
    })
  },
  chunkSize: 1000
});

const samples = {
  versions: [{ output: { code: 0, stdout: "3.0.76\n", stderr: "" }, version: { output: "3.0.76", number: "3.0.76" } }]
};

for (const [service, checks] of [
  ["hooks", hookDialectConformance(clineHookDialect, { samples: clineSamples }, { cline: clineHookDialect })],
  ["discovery", probeRecipeConformance(clineProbe, samples, { cline })],
  [
    "usage",
    usageDecoderConformance(clineUsageDecoder, {
      platform,
      home: { agent: "cline", path: root, source: { kind: "default" } },
      sources: [
        { path, records: 3 },
        { path: `${root}/demo/explore.messages.json`, records: 1 },
        { path: `${root}/demo/reviewer__first.messages.json`, records: 1 },
        { path: `${root}/demo/reviewer__second.messages.json`, records: 2 }
      ]
    })
  ]
] as const) {
  describe(`cline ${service} conformance`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}

for (const [name, io, directory] of [
  ["memory", platform, root],
  ["filesystem", { fs: nodeReadFs() }, fixtureRoot]
] as const) {
  describe(`cline sessions (${name})`, () => {
    const sources = ["demo", "explore", "reviewer__first", "reviewer__second"].map(
      (stem) => `${directory}/demo/${stem}.messages.json`
    );
    for (const { name: check, run } of sessionAdapterConformance(clineSessionAdapter, {
      platform: io,
      root: directory,
      sessions: [
        {
          path: sources[0]!,
          sessionId: "demo",
          records: 4,
          recordKeys: sources.flatMap((source, index) =>
            Array.from({ length: [10, 2, 2, 4][index]! }, (_, message) => `${source}\0${message + 1}`)
          ),
          capabilities: clineSessionAdapter.capabilities,
          compactionShadowing: false
        }
      ],
      ...(name === "memory" ? { oversized } : {})
    })) {
      it(`${check}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
