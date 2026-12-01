import { type AcpProfile, BASE_ENV } from "@rivus/agent-kit-acp/spi";
import { KILO_ACP_ENV, KILO_ID } from "./facts.js";

export const kiloAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: KILO_ID,
  command: KILO_ID,
  args: ["acp"],
  env: [...BASE_ENV, ...KILO_ACP_ENV],
  systemPrompt: { in: "first-block" },
  warnings: []
};
