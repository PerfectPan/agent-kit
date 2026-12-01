import { auggieProbe } from "@rivus/agent-kit-provider-auggie/discovery";
import { gooseProbe } from "@rivus/agent-kit-provider-goose/discovery";
import { clineProbe } from "@rivus/agent-kit-provider-cline/discovery";
import { kiloProbe } from "@rivus/agent-kit-provider-kilo/discovery";
import { ampProbe } from "@rivus/agent-kit-provider-amp/discovery";
import { qwenCodeProbe } from "@rivus/agent-kit-provider-qwen-code/discovery";
import { droidProbe } from "@rivus/agent-kit-provider-droid/discovery";
import { codexProbe } from "@rivus/agent-kit-provider-codex/discovery";
import { claudeCodeProbe } from "@rivus/agent-kit-provider-claude-code/discovery";
import { grokProbe } from "@rivus/agent-kit-provider-grok/discovery";
import { opencodeProbe } from "@rivus/agent-kit-provider-opencode/discovery";
import { geminiCliProbe } from "@rivus/agent-kit-provider-gemini-cli/discovery";
import { cursorProbe } from "@rivus/agent-kit-provider-cursor/discovery";
import { piProbe } from "@rivus/agent-kit-provider-pi/discovery";
import { dshProbe } from "@rivus/agent-kit-provider-dsh/discovery";
import { zcodeProbe } from "@rivus/agent-kit-provider-zcode/discovery";
import { qoderProbe } from "@rivus/agent-kit-provider-qoder/discovery";
import { dimProbe } from "@rivus/agent-kit-provider-dim/discovery";
import { kimiProbe } from "@rivus/agent-kit-provider-kimi/discovery";
import { agyProbe } from "@rivus/agent-kit-provider-agy/discovery";
import { copilotProbe } from "@rivus/agent-kit-provider-copilot/discovery";
import { mergeService } from "./merge.js";
import type { Provider } from "./types.js";

const builtinProbeRecipes: {
  readonly auggie: typeof auggieProbe;
  readonly goose: typeof gooseProbe;
  readonly "qwen-code": typeof qwenCodeProbe;
  readonly codex: typeof codexProbe;
  readonly "claude-code": typeof claudeCodeProbe;
  readonly grok: typeof grokProbe;
  readonly opencode: typeof opencodeProbe;
  readonly "gemini-cli": typeof geminiCliProbe;
  readonly cursor: typeof cursorProbe;
  readonly pi: typeof piProbe;
  readonly dsh: typeof dshProbe;
  readonly zcode: typeof zcodeProbe;
  readonly qoder: typeof qoderProbe;
  readonly dim: typeof dimProbe;
  readonly kimi: typeof kimiProbe;
  readonly agy: typeof agyProbe;
  readonly cline: typeof clineProbe;
  readonly kilo: typeof kiloProbe;
  readonly amp: typeof ampProbe;
  readonly droid: typeof droidProbe;
  readonly copilot: typeof copilotProbe;
} = {
  auggie: auggieProbe,
  goose: gooseProbe,
  "qwen-code": qwenCodeProbe,
  opencode: opencodeProbe,
  "claude-code": claudeCodeProbe,
  codex: codexProbe,
  cursor: cursorProbe,
  pi: piProbe,
  "gemini-cli": geminiCliProbe,
  grok: grokProbe,
  dsh: dshProbe,
  zcode: zcodeProbe,
  qoder: qoderProbe,
  dim: dimProbe,
  kimi: kimiProbe,
  agy: agyProbe,
  cline: clineProbe,
  kilo: kiloProbe,
  amp: ampProbe,
  droid: droidProbe,
  copilot: copilotProbe
};

export const discoveryTable = (providers?: readonly Provider[]): ReturnType<typeof mergeService<"discovery">> =>
  mergeService("discovery", builtinProbeRecipes, providers);
