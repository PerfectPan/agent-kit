import { auggieSamples } from "../../providers/auggie/test/fixtures/hooks.js";
import { gooseSamples } from "../../providers/goose/test/fixtures/hooks.js";
import { droidSamples } from "../../providers/droid/test/fixtures/hooks.js";
import { kiloSamples } from "../../providers/kilo/test/fixtures/hooks.js";
import { builtinHookDialects as testHooks } from "./providers.js";
import { readHookEvent } from "@rivus/agent-kit-harness/public/events";
import { describe, expect, it } from "vite-plus/test";

import { type HookDialectSample, hookDialectConformance } from "../src/hook-dialect-conformance.js";
import { claudeCodeSamples } from "../../providers/claude-code/test/fixtures/hooks.js";
import { cursorSamples } from "../../providers/cursor/test/fixtures/hooks.js";
import { geminiCliSamples } from "../../providers/gemini-cli/test/fixtures/hooks.js";
import { grokSamples } from "../../providers/grok/test/fixtures/hooks.js";
import { opencodeSamples } from "../../providers/opencode/test/fixtures/hooks.js";
import { piSamples } from "../../providers/pi/test/fixtures/hooks.js";
import { codexSamples } from "../../providers/codex/test/fixtures/hooks.js";
import { zcodeSamples } from "../../providers/zcode/test/fixtures/hooks.js";
import { qoderSamples } from "../../providers/qoder/test/fixtures/hooks.js";
import { kimiSamples } from "../../providers/kimi/test/fixtures/hooks.js";
import { dimSamples } from "../../providers/dim/test/fixtures/hooks.js";
import { agySamples } from "../../providers/agy/test/fixtures/hooks.js";
import { clineSamples } from "../../providers/cline/test/fixtures/hooks.js";
import { ampSamples } from "../../providers/amp/test/fixtures/hooks.js";
import { copilotSamples } from "../../providers/copilot/test/fixtures/hooks.js";
import { cursorHostSamples } from "./fixtures/hooks/cursor-host.js";
import { grokHostSamples } from "./fixtures/hooks/grok-host.js";
import { zcodeHostSamples } from "./fixtures/hooks/zcode-host.js";

import { qwenCodeSamples } from "../../providers/qwen-code/test/fixtures/hooks.js";

const samples: Record<keyof typeof testHooks, readonly HookDialectSample[]> = {
  auggie: auggieSamples,
  goose: gooseSamples,
  "claude-code": claudeCodeSamples,
  codex: codexSamples,
  cursor: cursorSamples,
  "gemini-cli": geminiCliSamples,
  grok: grokSamples,
  opencode: opencodeSamples,
  pi: piSamples,
  kimi: kimiSamples,
  zcode: zcodeSamples,
  qoder: qoderSamples,
  dim: dimSamples,
  agy: agySamples,
  amp: ampSamples,
  droid: droidSamples,
  cline: clineSamples,
  kilo: kiloSamples,
  copilot: copilotSamples,
  "qwen-code": qwenCodeSamples
};

for (const [agent, dialect] of Object.entries(testHooks)) {
  describe(`${agent} hook dialect conformance`, () => {
    for (const { name, run } of hookDialectConformance(
      dialect,
      {
        samples: samples[dialect.agent as keyof typeof samples]
      },
      testHooks
    )) {
      it(`${name}`, async () => {
        await expect(run()).resolves.toBeUndefined();
      });
    }
  });
}

// Cross-agent host resolution needs the full table, assembled only by this test package.
describe("Cursor running Claude Code hooks", () => {
  for (const sample of cursorHostSamples) {
    it(`${sample.name}`, () => {
      expect(
        readHookEvent(sample.declaredAgent!, sample.payload, sample.env ?? {}, { providers: { hooks: testHooks } })
      ).toStrictEqual(sample.expected);
    });
  }
});

describe("Grok running Claude Code hooks", () => {
  for (const sample of grokHostSamples) {
    it(`${sample.name}`, () => {
      expect(
        readHookEvent(sample.declaredAgent!, sample.payload, sample.env ?? {}, { providers: { hooks: testHooks } })
      ).toStrictEqual(sample.expected);
    });
  }
});

describe("ZCode running hooks registered for another agent", () => {
  for (const sample of zcodeHostSamples) {
    it(`${sample.name}`, () => {
      expect(
        readHookEvent(sample.declaredAgent!, sample.payload, sample.env ?? {}, { providers: { hooks: testHooks } })
      ).toStrictEqual(sample.expected);
    });
  }
});
