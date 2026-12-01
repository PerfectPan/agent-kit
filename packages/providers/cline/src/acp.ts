import { BASE_ENV, type AcpProfile } from "@rivus/agent-kit-acp/spi";
import { CLINE_ACP_ENV, CLINE_COMMAND, CLINE_ID } from "./facts.js";

export const clineAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: CLINE_ID,
  command: CLINE_COMMAND,
  args: ["--acp"],
  env: [...BASE_ENV, ...CLINE_ACP_ENV],
  systemPrompt: { in: "first-block" },
  warnings: [
    "Cline CLI 3.0.76 advertises image prompts but its ACP prompt handler forwards only text blocks.",
    "Custom credential environment variables outside the profile allowlist must be supplied explicitly."
  ]
};
