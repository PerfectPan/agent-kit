import { clineSessionAdapter } from "@rivus/agent-kit-provider-cline/sessions";
import { clineUsageDecoder } from "@rivus/agent-kit-provider-cline/usage";
import { kiloUsageDecoder } from "@rivus/agent-kit-provider-kilo/usage";
import { kiloSessionAdapter } from "@rivus/agent-kit-provider-kilo/sessions";
import { auggieUsageDecoder } from "@rivus/agent-kit-provider-auggie/usage";
import { auggieSessionAdapter } from "@rivus/agent-kit-provider-auggie/sessions";
import { auggieInstallAdapter } from "@rivus/agent-kit-provider-auggie/install";
import { auggieHookDialect } from "@rivus/agent-kit-provider-auggie/hooks";
import { auggieProbe } from "@rivus/agent-kit-provider-auggie/discovery";
import { auggie } from "@rivus/agent-kit-provider-auggie/identity";
import { gooseUsageDecoder } from "@rivus/agent-kit-provider-goose/usage";
import { gooseSessionAdapter } from "@rivus/agent-kit-provider-goose/sessions";
import { gooseInstallAdapter } from "@rivus/agent-kit-provider-goose/install";
import { gooseHookDialect } from "@rivus/agent-kit-provider-goose/hooks";
import { gooseProbe } from "@rivus/agent-kit-provider-goose/discovery";
import { goose } from "@rivus/agent-kit-provider-goose/identity";
import { clineInstallAdapter } from "@rivus/agent-kit-provider-cline/install";
import { clineHookDialect } from "@rivus/agent-kit-provider-cline/hooks";
import { clineProbe } from "@rivus/agent-kit-provider-cline/discovery";
import { cline } from "@rivus/agent-kit-provider-cline/identity";
import { kilo } from "@rivus/agent-kit-provider-kilo/identity";
import { kiloProbe } from "@rivus/agent-kit-provider-kilo/discovery";
import { kiloHookDialect } from "@rivus/agent-kit-provider-kilo/hooks";
import { kiloInstallAdapter } from "@rivus/agent-kit-provider-kilo/install";
import { amp } from "@rivus/agent-kit-provider-amp/identity";
import { ampProbe } from "@rivus/agent-kit-provider-amp/discovery";
import { ampHookDialect } from "@rivus/agent-kit-provider-amp/hooks";
import { ampInstallAdapter } from "@rivus/agent-kit-provider-amp/install";
import { qwenCodeUsageDecoder } from "@rivus/agent-kit-provider-qwen-code/usage";
import { qwenCodeSessionAdapter } from "@rivus/agent-kit-provider-qwen-code/sessions";
import { qwenCodeInstallAdapter } from "@rivus/agent-kit-provider-qwen-code/install";
import { qwenCodeHookDialect } from "@rivus/agent-kit-provider-qwen-code/hooks";
import { qwenCodeProbe } from "@rivus/agent-kit-provider-qwen-code/discovery";
import { qwenCode } from "@rivus/agent-kit-provider-qwen-code/identity";
import { droidInstallAdapter } from "@rivus/agent-kit-provider-droid/install";
import { droidHookDialect } from "@rivus/agent-kit-provider-droid/hooks";
import { droidProbe } from "@rivus/agent-kit-provider-droid/discovery";
import { droid } from "@rivus/agent-kit-provider-droid/identity";
import { codexUsageDecoder } from "@rivus/agent-kit-provider-codex/usage";
import { codexSessionAdapter } from "@rivus/agent-kit-provider-codex/sessions";
import { codexInstallAdapter } from "@rivus/agent-kit-provider-codex/install";
import { codexHookDialect } from "@rivus/agent-kit-provider-codex/hooks";
import { codexProbe } from "@rivus/agent-kit-provider-codex/discovery";
import { codex } from "@rivus/agent-kit-provider-codex/identity";
import { claudeCodeUsageDecoder } from "@rivus/agent-kit-provider-claude-code/usage";
import { claudeCodeSessionAdapter } from "@rivus/agent-kit-provider-claude-code/sessions";
import { claudeCodeInstallAdapter } from "@rivus/agent-kit-provider-claude-code/install";
import { claudeCodeHookDialect } from "@rivus/agent-kit-provider-claude-code/hooks";
import { claudeCodeProbe } from "@rivus/agent-kit-provider-claude-code/discovery";
import { claudeCode } from "@rivus/agent-kit-provider-claude-code/identity";
import { grokSessionAdapter } from "@rivus/agent-kit-provider-grok/sessions";
import { grokUsageDecoder } from "@rivus/agent-kit-provider-grok/usage";
import { grokInstallAdapter } from "@rivus/agent-kit-provider-grok/install";
import { grokHookDialect } from "@rivus/agent-kit-provider-grok/hooks";
import { grokProbe } from "@rivus/agent-kit-provider-grok/discovery";
import { grok } from "@rivus/agent-kit-provider-grok/identity";
import { opencodeUsageDecoder } from "@rivus/agent-kit-provider-opencode/usage";
import { opencodeInstallAdapter } from "@rivus/agent-kit-provider-opencode/install";
import { opencodeHookDialect } from "@rivus/agent-kit-provider-opencode/hooks";
import { opencodeProbe } from "@rivus/agent-kit-provider-opencode/discovery";
import { opencode } from "@rivus/agent-kit-provider-opencode/identity";
import { geminiCliUsageDecoder } from "@rivus/agent-kit-provider-gemini-cli/usage";
import { geminiCliInstallAdapter } from "@rivus/agent-kit-provider-gemini-cli/install";
import { geminiCliHookDialect } from "@rivus/agent-kit-provider-gemini-cli/hooks";
import { geminiCliProbe } from "@rivus/agent-kit-provider-gemini-cli/discovery";
import { geminiCli } from "@rivus/agent-kit-provider-gemini-cli/identity";
import { cursorProbe } from "@rivus/agent-kit-provider-cursor/discovery";
import { cursor } from "@rivus/agent-kit-provider-cursor/identity";
import { cursorInstallAdapter } from "@rivus/agent-kit-provider-cursor/install";
import { cursorHookDialect } from "@rivus/agent-kit-provider-cursor/hooks";
// Complete built-ins for cross-agent integration tests while providers move out of contexts.
import { pi } from "@rivus/agent-kit-provider-pi/identity";
import { piProbe } from "@rivus/agent-kit-provider-pi/discovery";
import { piHookDialect } from "@rivus/agent-kit-provider-pi/hooks";
import { piInstallAdapter } from "@rivus/agent-kit-provider-pi/install";
import { piUsageDecoder } from "@rivus/agent-kit-provider-pi/usage";
import { zcodeHookDialect } from "@rivus/agent-kit-provider-zcode/hooks";
import { qoder } from "@rivus/agent-kit-provider-qoder/identity";
import { qoderProbe } from "@rivus/agent-kit-provider-qoder/discovery";
import { qoderHookDialect } from "@rivus/agent-kit-provider-qoder/hooks";
import { qoderInstallAdapter } from "@rivus/agent-kit-provider-qoder/install";
import { qoderSessionAdapter } from "@rivus/agent-kit-provider-qoder/sessions";
import { qoderUsageDecoder } from "@rivus/agent-kit-provider-qoder/usage";
import { dim } from "@rivus/agent-kit-provider-dim/identity";
import { dimProbe } from "@rivus/agent-kit-provider-dim/discovery";
import { dimHookDialect } from "@rivus/agent-kit-provider-dim/hooks";
import { dimInstallAdapter } from "@rivus/agent-kit-provider-dim/install";
import { dimUsageDecoder } from "@rivus/agent-kit-provider-dim/usage";
import { dimSessionAdapter } from "@rivus/agent-kit-provider-dim/sessions";
import { kimi } from "@rivus/agent-kit-provider-kimi/identity";
import { kimiProbe } from "@rivus/agent-kit-provider-kimi/discovery";
import { kimiHookDialect } from "@rivus/agent-kit-provider-kimi/hooks";
import { kimiInstallAdapter } from "@rivus/agent-kit-provider-kimi/install";
import { kimiUsageDecoder } from "@rivus/agent-kit-provider-kimi/usage";
import { kimiSessionAdapter } from "@rivus/agent-kit-provider-kimi/sessions";
import { agy } from "@rivus/agent-kit-provider-agy/identity";
import { agyProbe } from "@rivus/agent-kit-provider-agy/discovery";
import { agyHookDialect } from "@rivus/agent-kit-provider-agy/hooks";
import { agyInstallAdapter } from "@rivus/agent-kit-provider-agy/install";
import { agySessionAdapter } from "@rivus/agent-kit-provider-agy/sessions";
import { agyUsageDecoder } from "@rivus/agent-kit-provider-agy/usage";
import { copilot } from "@rivus/agent-kit-provider-copilot/identity";
import { copilotProbe } from "@rivus/agent-kit-provider-copilot/discovery";
import { copilotHookDialect } from "@rivus/agent-kit-provider-copilot/hooks";
import { copilotInstallAdapter } from "@rivus/agent-kit-provider-copilot/install";
import { copilotSessionAdapter } from "@rivus/agent-kit-provider-copilot/sessions";
import { copilotUsageDecoder } from "@rivus/agent-kit-provider-copilot/usage";
export const builtinCodingAgents = {
  auggie: auggie,
  goose: goose,
  cline,
  kilo,
  amp,
  "claude-code": claudeCode,
  codex: codex,
  copilot,
  droid,
  cursor: cursor,
  "gemini-cli": geminiCli,
  grok: grok,
  opencode: opencode,
  pi: pi,
  qoder,
  dim,
  kimi,
  agy,
  "qwen-code": qwenCode
};
export const builtinProbeRecipes = {
  auggie: auggieProbe,
  opencode: opencodeProbe,
  "claude-code": claudeCodeProbe,
  codex: codexProbe,
  cursor: cursorProbe,
  pi: piProbe,
  "gemini-cli": geminiCliProbe,
  grok: grokProbe,
  kimi: kimiProbe,
  qoder: qoderProbe,
  dim: dimProbe,
  agy: agyProbe,
  amp: ampProbe,
  droid: droidProbe,
  kilo: kiloProbe,
  copilot: copilotProbe,
  "qwen-code": qwenCodeProbe,
  cline: clineProbe,
  goose: gooseProbe
};
// ZCode and Antigravity CLI first, as in the shell: both carry Grok's payload marker (`hookEventName`).
export const builtinHookDialects = {
  auggie: auggieHookDialect,
  goose: gooseHookDialect,
  cline: clineHookDialect,
  amp: ampHookDialect,
  kilo: kiloHookDialect,
  zcode: zcodeHookDialect,
  agy: agyHookDialect,
  "claude-code": claudeCodeHookDialect,
  codex: codexHookDialect,
  copilot: copilotHookDialect,
  droid: droidHookDialect,
  cursor: cursorHookDialect,
  "gemini-cli": geminiCliHookDialect,
  grok: grokHookDialect,
  opencode: opencodeHookDialect,
  kimi: kimiHookDialect,
  pi: piHookDialect,
  qoder: qoderHookDialect,
  dim: dimHookDialect,
  "qwen-code": qwenCodeHookDialect
};
export const builtinInstallAdapters = {
  auggie: auggieInstallAdapter,
  goose: gooseInstallAdapter,
  cline: clineInstallAdapter,
  amp: ampInstallAdapter,
  kilo: kiloInstallAdapter,
  "claude-code": claudeCodeInstallAdapter,
  codex: codexInstallAdapter,
  copilot: copilotInstallAdapter,
  droid: droidInstallAdapter,
  cursor: cursorInstallAdapter,
  "gemini-cli": geminiCliInstallAdapter,
  grok: grokInstallAdapter,
  opencode: opencodeInstallAdapter,
  pi: piInstallAdapter,
  qoder: qoderInstallAdapter,
  dim: dimInstallAdapter,
  kimi: kimiInstallAdapter,
  agy: agyInstallAdapter,
  "qwen-code": qwenCodeInstallAdapter
};
export const builtinUsageDecoders = {
  cline: clineUsageDecoder,
  kilo: kiloUsageDecoder,
  auggie: auggieUsageDecoder,
  goose: gooseUsageDecoder,
  "claude-code": claudeCodeUsageDecoder,
  codex: codexUsageDecoder,
  copilot: copilotUsageDecoder,
  "gemini-cli": geminiCliUsageDecoder,
  grok: grokUsageDecoder,
  opencode: opencodeUsageDecoder,
  pi: piUsageDecoder,
  dim: dimUsageDecoder,
  kimi: kimiUsageDecoder,
  agy: agyUsageDecoder,
  qoder: qoderUsageDecoder,
  "qwen-code": qwenCodeUsageDecoder
};

export const builtinSessionAdapters = {
  cline: clineSessionAdapter,
  kilo: kiloSessionAdapter,
  auggie: auggieSessionAdapter,
  goose: gooseSessionAdapter,
  "claude-code": claudeCodeSessionAdapter,
  codex: codexSessionAdapter,
  copilot: copilotSessionAdapter,
  grok: grokSessionAdapter,
  dim: dimSessionAdapter,
  kimi: kimiSessionAdapter,
  agy: agySessionAdapter,
  qoder: qoderSessionAdapter,
  "qwen-code": qwenCodeSessionAdapter
};
