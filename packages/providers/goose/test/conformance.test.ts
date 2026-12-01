import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { posix } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { createNodePlatform } from "@rivus/agent-kit-platform-node/public";
import {
  hookDialectConformance,
  probeRecipeConformance,
  sessionAdapterConformance,
  usageDecoderConformance
} from "@rivus/agent-kit-testing/public";
import { goose } from "../src/identity.js";
import { gooseProbe } from "../src/discovery.js";
import { gooseHookDialect } from "../src/hooks.js";
import { gooseSessionAdapter } from "../src/sessions.js";
import { gooseUsageDecoder } from "../src/usage.js";
import { createGooseFixture } from "./fixtures/database.js";
import { gooseSamples } from "./fixtures/hooks.js";

const root = await mkdtemp(posix.join(tmpdir(), "goose-conformance-"));
afterAll(() => rm(root, { recursive: true, force: true }));
const platform = createNodePlatform({ home: root, env: {} });
const path = `${root}/sessions/sessions.db`;
await platform.fs.mkdir(`${root}/sessions`);
const db = platform.sqlite!.open(path);
createGooseFixture(db);
db.close();

for (const [service, checks] of [
  [
    "discovery",
    probeRecipeConformance(
      gooseProbe,
      {
        versions: [
          {
            output: { code: 0, stdout: "goose 1.61.1\n", stderr: "" },
            version: { output: "goose 1.61.1", number: "1.61.1" }
          }
        ]
      },
      { goose }
    )
  ],
  ["hooks", hookDialectConformance(gooseHookDialect, { samples: gooseSamples }, { goose: gooseHookDialect })],
  [
    "usage",
    usageDecoderConformance(gooseUsageDecoder, {
      platform,
      home: { agent: "goose", path: root, source: { kind: "default" } },
      sources: [{ path, records: 4 }]
    })
  ],
  [
    "sessions",
    sessionAdapterConformance(gooseSessionAdapter, {
      platform,
      root: `${root}/sessions`,
      listsRoot: false,
      sessions: [
        {
          path,
          sessionId: "s1",
          records: 12,
          recordKeys: [1, 3, 5, 7, 9, 11, 13, 15, 2, 4, 6, 8].map((line) => `${path}\0${line}`),
          compactionShadowing: false,
          capabilities: gooseSessionAdapter.capabilities
        },
        {
          path,
          sessionId: "fork",
          records: 2,
          recordKeys: [17, 19].map((line) => `${path}\0${line}`),
          capabilities: []
        }
      ]
    })
  ]
] as const) {
  describe(`goose ${service} conformance`, () => {
    for (const check of checks) {
      it(`${check.name}`, async () => {
        await expect(check.run()).resolves.toBeUndefined();
      });
    }
  });
}
