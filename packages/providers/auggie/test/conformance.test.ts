import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  createMemoryPlatform,
  hookDialectConformance,
  oversizedSession,
  probeRecipeConformance,
  sessionAdapterConformance,
  usageDecoderConformance
} from "@rivus/agent-kit-testing/public";
import { nodeReadFs, readTree } from "../../../testing/test/support.js";
import { auggie } from "../src/identity.js";
import { auggieProbe } from "../src/discovery.js";
import { auggieHookDialect } from "../src/hooks.js";
import { auggieSessionAdapter } from "../src/sessions.js";
import { auggieUsageDecoder } from "../src/usage.js";
import { auggieSamples } from "./fixtures/hooks.js";

const root = fileURLToPath(new URL("fixtures", import.meta.url));
const relative = "sessions-v2/--work-project--/session-1.jsonl";
const files = await readTree(root, "/augment");
const oversized = { root: "/large/sessions-v2", file: "/large/sessions-v2/--project--/large.jsonl" };
const header = (await readFile(`${root}/${relative}`, "utf8")).split("\n")[0]!;
const platform = createMemoryPlatform({
  files: { ...files, [oversized.file]: oversizedSession(header) },
  chunkSize: 1000
});
for (const [service, checks] of [
  ["hooks", hookDialectConformance(auggieHookDialect, { samples: auggieSamples }, { auggie: auggieHookDialect })],
  [
    "discovery",
    probeRecipeConformance(
      auggieProbe,
      {
        credentialFiles: [
          {
            path: "~/.augment/session.json",
            json: { accessToken: "test-token", tenantURL: "https://example.com" },
            reading: { loggedIn: true, method: "session" }
          }
        ],
        versions: [
          { output: { code: 0, stdout: "1.2.3\n", stderr: "" }, version: { output: "1.2.3", number: "1.2.3" } }
        ]
      },
      { auggie }
    )
  ],
  [
    "usage",
    usageDecoderConformance(auggieUsageDecoder, {
      platform,
      home: { agent: "auggie", path: "/augment", source: { kind: "default" } },
      sources: [{ path: `/augment/${relative}`, records: 5 }]
    })
  ]
] as const) {
  describe(`auggie ${service}`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
for (const [name, io, directory] of [
  ["memory", platform, "/augment"],
  ["filesystem", { fs: nodeReadFs() }, root]
] as const) {
  describe(`auggie sessions (${name})`, () => {
    const checks = sessionAdapterConformance(auggieSessionAdapter, {
      platform: io,
      root: `${directory}/sessions-v2`,
      sessions: [
        {
          path: `${directory}/${relative}`,
          sessionId: "session-1",
          records: 16,
          capabilities: auggieSessionAdapter.capabilities
        }
      ],
      ...(name === "memory" ? { oversized } : {})
    });
    for (const { name: check, run } of checks) {
      it(`${check}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}
