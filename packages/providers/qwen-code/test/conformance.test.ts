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
import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { nodeReadFs, readTree } from "../../../testing/test/support.js";
import { qwenCode } from "../src/identity.js";
import { qwenCodeProbe } from "../src/discovery.js";
import { qwenCodeHookDialect } from "../src/hooks.js";
import { qwenCodeSessionAdapter } from "../src/sessions.js";
import { qwenCodeUsageDecoder } from "../src/usage.js";
import { qwenCodeSamples } from "./fixtures/hooks.js";

const fixtureRoot = fileURLToPath(new URL("fixtures", import.meta.url));
const files = await readTree(fixtureRoot, "/qwen");
const oversized = { root: "/large/projects", file: "/large/projects/demo/chats/large.jsonl" };
const line = (await readFile(`${fixtureRoot}/projects/demo/chats/sess-1.jsonl`, "utf8")).split("\n")[0]!;
const platform = createMemoryPlatform({
  files: { ...files, [oversized.file]: oversizedSession(line) },
  chunkSize: 1000
});

for (const [service, checks] of [
  [
    "hooks",
    hookDialectConformance(qwenCodeHookDialect, { samples: qwenCodeSamples }, { "qwen-code": qwenCodeHookDialect })
  ],
  [
    "discovery",
    probeRecipeConformance(
      qwenCodeProbe,
      {
        versions: [
          { output: { code: 0, stdout: "0.29.1\n", stderr: "" }, version: { output: "0.29.1", number: "0.29.1" } }
        ]
      },
      { "qwen-code": qwenCode }
    )
  ],
  [
    "usage",
    usageDecoderConformance(qwenCodeUsageDecoder, {
      platform,
      home: homeFromRule("qwen-code", qwenCode.home, { home: "/u/me", env: { QWEN_HOME: "/qwen" } }),
      sources: [{ path: "/qwen/usage/token-usage-2026-11.jsonl", records: 3 }]
    })
  ]
] as const) {
  describe(`qwen-code ${service}`, () => {
    for (const { name, run } of checks) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}

for (const [name, fsPlatform, root] of [
  ["memory", platform, "/qwen"],
  ["filesystem", { fs: nodeReadFs() }, fixtureRoot]
] as const) {
  describe(`qwen-code sessions (${name})`, () => {
    const main = `${root}/projects/demo/chats/sess-1.jsonl`;
    const sub = `${root}/projects/demo/subagents/sess-1/agent-explore-1.jsonl`;
    const checks = sessionAdapterConformance(qwenCodeSessionAdapter, {
      platform: fsPlatform,
      root: `${root}/projects`,
      sessions: [
        {
          path: main,
          sessionId: "sess-1",
          files: [main, sub],
          records: 14,
          capabilities: qwenCodeSessionAdapter.capabilities,
          compactionShadowing: false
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
