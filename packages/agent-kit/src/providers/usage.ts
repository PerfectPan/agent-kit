import { clineUsageDecoder } from "@rivus/agent-kit-provider-cline/usage";
import { kiloUsageDecoder } from "@rivus/agent-kit-provider-kilo/usage";
import { auggieUsageDecoder } from "@rivus/agent-kit-provider-auggie/usage";
import { gooseUsageDecoder } from "@rivus/agent-kit-provider-goose/usage";
import { qwenCodeUsageDecoder } from "@rivus/agent-kit-provider-qwen-code/usage";
import { codexUsageDecoder } from "@rivus/agent-kit-provider-codex/usage";
import { claudeCodeUsageDecoder } from "@rivus/agent-kit-provider-claude-code/usage";
import { dshUsageDecoder } from "@rivus/agent-kit-provider-dsh/usage";
import { grokUsageDecoder } from "@rivus/agent-kit-provider-grok/usage";
import { opencodeUsageDecoder } from "@rivus/agent-kit-provider-opencode/usage";
import { geminiCliUsageDecoder } from "@rivus/agent-kit-provider-gemini-cli/usage";
import { piUsageDecoder } from "@rivus/agent-kit-provider-pi/usage";
import { zcodeUsageDecoder } from "@rivus/agent-kit-provider-zcode/usage";
import { dimUsageDecoder } from "@rivus/agent-kit-provider-dim/usage";
import { kimiUsageDecoder } from "@rivus/agent-kit-provider-kimi/usage";
import { agyUsageDecoder } from "@rivus/agent-kit-provider-agy/usage";
import { copilotUsageDecoder } from "@rivus/agent-kit-provider-copilot/usage";
import { qoderUsageDecoder } from "@rivus/agent-kit-provider-qoder/usage";
import { mergeService } from "./merge.js";
import type { Provider } from "./types.js";

const builtinUsageDecoders: {
  readonly cline: typeof clineUsageDecoder;
  readonly kilo: typeof kiloUsageDecoder;
  readonly auggie: typeof auggieUsageDecoder;
  readonly goose: typeof gooseUsageDecoder;
  readonly "qwen-code": typeof qwenCodeUsageDecoder;
  readonly codex: typeof codexUsageDecoder;
  readonly "claude-code": typeof claudeCodeUsageDecoder;
  readonly dsh: typeof dshUsageDecoder;
  readonly grok: typeof grokUsageDecoder;
  readonly opencode: typeof opencodeUsageDecoder;
  readonly "gemini-cli": typeof geminiCliUsageDecoder;
  readonly pi: typeof piUsageDecoder;
  readonly zcode: typeof zcodeUsageDecoder;
  readonly dim: typeof dimUsageDecoder;
  readonly kimi: typeof kimiUsageDecoder;
  readonly agy: typeof agyUsageDecoder;
  readonly copilot: typeof copilotUsageDecoder;
  readonly qoder: typeof qoderUsageDecoder;
} = {
  cline: clineUsageDecoder,
  kilo: kiloUsageDecoder,
  auggie: auggieUsageDecoder,
  goose: gooseUsageDecoder,
  "qwen-code": qwenCodeUsageDecoder,
  "claude-code": claudeCodeUsageDecoder,
  codex: codexUsageDecoder,
  dsh: dshUsageDecoder,
  "gemini-cli": geminiCliUsageDecoder,
  grok: grokUsageDecoder,
  opencode: opencodeUsageDecoder,
  pi: piUsageDecoder,
  zcode: zcodeUsageDecoder,
  dim: dimUsageDecoder,
  kimi: kimiUsageDecoder,
  agy: agyUsageDecoder,
  copilot: copilotUsageDecoder,
  qoder: qoderUsageDecoder
};

export const usageTable = (providers?: readonly Provider[]): ReturnType<typeof mergeService<"usage">> =>
  mergeService("usage", builtinUsageDecoders, providers);
