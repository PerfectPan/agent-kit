import { BASE_ENV, type AcpProfile } from "@rivus/agent-kit-acp/spi";
import { AUGGIE_ACP_ENV, AUGGIE_ID } from "./facts.js";

export const auggieAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: AUGGIE_ID,
  command: AUGGIE_ID,
  args: ["--acp"],
  env: [...BASE_ENV, ...AUGGIE_ACP_ENV],
  systemPrompt: { in: "first-block" },
  warnings: [
    "Sign in before connecting. The native --append-system-prompt launch option is not an ACP session metadata channel; supplied system prompts become the first text block."
  ]
};
