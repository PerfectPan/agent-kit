import { BASE_ENV, type AcpProfile } from "@rivus/agent-kit-acp/spi";
import { GOOSE_ID } from "./facts.js";

export const gooseAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: GOOSE_ID,
  command: GOOSE_ID,
  args: ["acp"],
  env: [...BASE_ENV, "GOOSE_*", "ANTHROPIC_*", "OPENAI_*"],
  systemPrompt: { in: "first-block" },
  warnings: [
    "Configure the Goose provider before connecting. Credential variables outside this allowlist must be supplied explicitly."
  ]
};
