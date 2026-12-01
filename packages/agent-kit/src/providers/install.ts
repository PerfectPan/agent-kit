import { auggieInstallAdapter } from "@rivus/agent-kit-provider-auggie/install";
import { gooseInstallAdapter } from "@rivus/agent-kit-provider-goose/install";
import { clineInstallAdapter } from "@rivus/agent-kit-provider-cline/install";
import { kiloInstallAdapter } from "@rivus/agent-kit-provider-kilo/install";
import { ampInstallAdapter } from "@rivus/agent-kit-provider-amp/install";
import { qwenCodeInstallAdapter } from "@rivus/agent-kit-provider-qwen-code/install";
import { droidInstallAdapter } from "@rivus/agent-kit-provider-droid/install";
import { codexInstallAdapter } from "@rivus/agent-kit-provider-codex/install";
import { claudeCodeInstallAdapter } from "@rivus/agent-kit-provider-claude-code/install";
import { grokInstallAdapter } from "@rivus/agent-kit-provider-grok/install";
import { opencodeInstallAdapter } from "@rivus/agent-kit-provider-opencode/install";
import { geminiCliInstallAdapter } from "@rivus/agent-kit-provider-gemini-cli/install";
import { cursorInstallAdapter } from "@rivus/agent-kit-provider-cursor/install";
import { piInstallAdapter } from "@rivus/agent-kit-provider-pi/install";
import { kimiInstallAdapter } from "@rivus/agent-kit-provider-kimi/install";
import { qoderInstallAdapter } from "@rivus/agent-kit-provider-qoder/install";
import { dimInstallAdapter } from "@rivus/agent-kit-provider-dim/install";
import { zcodeInstallAdapter } from "@rivus/agent-kit-provider-zcode/install";
import { agyInstallAdapter } from "@rivus/agent-kit-provider-agy/install";
import { copilotInstallAdapter } from "@rivus/agent-kit-provider-copilot/install";
import { dshInstallAdapter } from "@rivus/agent-kit-provider-dsh/install";
import { mergeService } from "./merge.js";
import type { Provider } from "./types.js";

const builtinInstallAdapters: {
  readonly auggie: typeof auggieInstallAdapter;
  readonly goose: typeof gooseInstallAdapter;
  readonly "qwen-code": typeof qwenCodeInstallAdapter;
  readonly codex: typeof codexInstallAdapter;
  readonly "claude-code": typeof claudeCodeInstallAdapter;
  readonly grok: typeof grokInstallAdapter;
  readonly opencode: typeof opencodeInstallAdapter;
  readonly "gemini-cli": typeof geminiCliInstallAdapter;
  readonly cursor: typeof cursorInstallAdapter;
  readonly pi: typeof piInstallAdapter;
  readonly zcode: typeof zcodeInstallAdapter;
  readonly kimi: typeof kimiInstallAdapter;
  readonly qoder: typeof qoderInstallAdapter;
  readonly dim: typeof dimInstallAdapter;
  readonly agy: typeof agyInstallAdapter;
  readonly cline: typeof clineInstallAdapter;
  readonly kilo: typeof kiloInstallAdapter;
  readonly amp: typeof ampInstallAdapter;
  readonly droid: typeof droidInstallAdapter;
  readonly copilot: typeof copilotInstallAdapter;
  readonly dsh: typeof dshInstallAdapter;
} = {
  auggie: auggieInstallAdapter,
  goose: gooseInstallAdapter,
  "qwen-code": qwenCodeInstallAdapter,
  "claude-code": claudeCodeInstallAdapter,
  codex: codexInstallAdapter,
  cursor: cursorInstallAdapter,
  "gemini-cli": geminiCliInstallAdapter,
  grok: grokInstallAdapter,
  opencode: opencodeInstallAdapter,
  pi: piInstallAdapter,
  zcode: zcodeInstallAdapter,
  kimi: kimiInstallAdapter,
  qoder: qoderInstallAdapter,
  dim: dimInstallAdapter,
  agy: agyInstallAdapter,
  cline: clineInstallAdapter,
  kilo: kiloInstallAdapter,
  amp: ampInstallAdapter,
  droid: droidInstallAdapter,
  copilot: copilotInstallAdapter,
  dsh: dshInstallAdapter
};

export const installTable = (providers?: readonly Provider[]): ReturnType<typeof mergeService<"install">> =>
  mergeService("install", builtinInstallAdapters, providers);
