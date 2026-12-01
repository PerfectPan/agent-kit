import { auggieAcpProfile } from "@rivus/agent-kit-provider-auggie/acp";
import { gooseAcpProfile } from "@rivus/agent-kit-provider-goose/acp";
import { clineAcpProfile } from "@rivus/agent-kit-provider-cline/acp";
import { kiloAcpProfile } from "@rivus/agent-kit-provider-kilo/acp";
import { qwenCodeAcpProfile } from "@rivus/agent-kit-provider-qwen-code/acp";
import { droidAcpProfile } from "@rivus/agent-kit-provider-droid/acp";
import type { AcpProfiles } from "@rivus/agent-kit-acp/public";
import { codexAcpProfile } from "@rivus/agent-kit-provider-codex/acp";
import { claudeCodeAcpProfile } from "@rivus/agent-kit-provider-claude-code/acp";
import { cursorAcpProfile } from "@rivus/agent-kit-provider-cursor/acp";
import { grokAcpProfile } from "@rivus/agent-kit-provider-grok/acp";
import { opencodeAcpProfile } from "@rivus/agent-kit-provider-opencode/acp";
import { geminiCliAcpProfile } from "@rivus/agent-kit-provider-gemini-cli/acp";
import { dshAcpProfile } from "@rivus/agent-kit-provider-dsh/acp";
import { piAcpProfile } from "@rivus/agent-kit-provider-pi/acp";
import { qoderAcpProfile } from "@rivus/agent-kit-provider-qoder/acp";
import { kimiAcpProfile } from "@rivus/agent-kit-provider-kimi/acp";
import { agyAcpProfile } from "@rivus/agent-kit-provider-agy/acp";
import { copilotAcpProfile } from "@rivus/agent-kit-provider-copilot/acp";
import { dimAcpProfile } from "@rivus/agent-kit-provider-dim/acp";
import { zcodeAcpProfile } from "@rivus/agent-kit-provider-zcode/acp";
import { mergeService } from "./merge.js";
import type { Provider } from "./types.js";

const builtinAcpProfiles: AcpProfiles = {
  auggie: auggieAcpProfile,
  goose: gooseAcpProfile,
  cline: clineAcpProfile,
  "qwen-code": qwenCodeAcpProfile,
  "claude-code": claudeCodeAcpProfile,
  codex: codexAcpProfile,
  cursor: cursorAcpProfile,
  dsh: dshAcpProfile,
  "gemini-cli": geminiCliAcpProfile,
  grok: grokAcpProfile,
  kilo: kiloAcpProfile,
  opencode: opencodeAcpProfile,
  pi: piAcpProfile,
  qoder: qoderAcpProfile,
  dim: dimAcpProfile,
  kimi: kimiAcpProfile,
  agy: agyAcpProfile,
  droid: droidAcpProfile,
  copilot: copilotAcpProfile,
  zcode: zcodeAcpProfile
};

export const acpTable = (providers?: readonly Provider[]): ReturnType<typeof mergeService<"acp">> =>
  mergeService("acp", builtinAcpProfiles, providers);
