import { auggieHookDialect } from "@rivus/agent-kit-provider-auggie/hooks";
import { gooseHookDialect } from "@rivus/agent-kit-provider-goose/hooks";
import { clineHookDialect } from "@rivus/agent-kit-provider-cline/hooks";
import { kiloHookDialect } from "@rivus/agent-kit-provider-kilo/hooks";
import { ampHookDialect } from "@rivus/agent-kit-provider-amp/hooks";
import { qwenCodeHookDialect } from "@rivus/agent-kit-provider-qwen-code/hooks";
import { droidHookDialect } from "@rivus/agent-kit-provider-droid/hooks";
import { codexHookDialect } from "@rivus/agent-kit-provider-codex/hooks";
import { claudeCodeHookDialect } from "@rivus/agent-kit-provider-claude-code/hooks";
import { grokHookDialect } from "@rivus/agent-kit-provider-grok/hooks";
import { opencodeHookDialect } from "@rivus/agent-kit-provider-opencode/hooks";
import { geminiCliHookDialect } from "@rivus/agent-kit-provider-gemini-cli/hooks";
import { cursorHookDialect } from "@rivus/agent-kit-provider-cursor/hooks";
import { piHookDialect } from "@rivus/agent-kit-provider-pi/hooks";
import { qoderHookDialect } from "@rivus/agent-kit-provider-qoder/hooks";
import { dimHookDialect } from "@rivus/agent-kit-provider-dim/hooks";
import { zcodeHookDialect } from "@rivus/agent-kit-provider-zcode/hooks";
import { kimiHookDialect } from "@rivus/agent-kit-provider-kimi/hooks";
import { agyHookDialect } from "@rivus/agent-kit-provider-agy/hooks";
import { copilotHookDialect } from "@rivus/agent-kit-provider-copilot/hooks";
import { mergeService } from "./merge.js";
import type { Provider } from "./types.js";

export const builtinHookDialects: {
  readonly auggie: typeof auggieHookDialect;
  readonly goose: typeof gooseHookDialect;
  readonly "qwen-code": typeof qwenCodeHookDialect;
  readonly codex: typeof codexHookDialect;
  readonly "claude-code": typeof claudeCodeHookDialect;
  readonly grok: typeof grokHookDialect;
  readonly opencode: typeof opencodeHookDialect;
  readonly "gemini-cli": typeof geminiCliHookDialect;
  readonly cursor: typeof cursorHookDialect;
  readonly pi: typeof piHookDialect;
  readonly zcode: typeof zcodeHookDialect;
  readonly kimi: typeof kimiHookDialect;
  readonly qoder: typeof qoderHookDialect;
  readonly dim: typeof dimHookDialect;
  readonly agy: typeof agyHookDialect;
  readonly cline: typeof clineHookDialect;
  readonly kilo: typeof kiloHookDialect;
  readonly amp: typeof ampHookDialect;
  readonly droid: typeof droidHookDialect;
  readonly copilot: typeof copilotHookDialect;
} = {
  auggie: auggieHookDialect,
  goose: gooseHookDialect,
  "qwen-code": qwenCodeHookDialect,
  "claude-code": claudeCodeHookDialect,
  codex: codexHookDialect,
  cursor: cursorHookDialect,
  "gemini-cli": geminiCliHookDialect,
  grok: grokHookDialect,
  opencode: opencodeHookDialect,
  pi: piHookDialect,
  zcode: zcodeHookDialect,
  kimi: kimiHookDialect,
  qoder: qoderHookDialect,
  dim: dimHookDialect,
  agy: agyHookDialect,
  cline: clineHookDialect,
  kilo: kiloHookDialect,
  amp: ampHookDialect,
  droid: droidHookDialect,
  copilot: copilotHookDialect
};

// sniffSource returns the first dialect, in this order, whose payload marker a payload carries. ZCode and Antigravity
// CLI payloads also carry Grok's `hookEventName`, so both precede Grok; Grok then precedes Cursor.
const { zcode, agy, grok, ...otherHooks } = builtinHookDialects;
const builtins = { zcode, agy, grok, ...otherHooks };

export const hooksTable = (providers?: readonly Provider[]): ReturnType<typeof mergeService<"hooks">> =>
  mergeService("hooks", builtins, providers);
