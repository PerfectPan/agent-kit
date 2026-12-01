import { BASE_ENV, type AcpProfile } from "@rivus/agent-kit-acp/spi";
import { QWEN_CODE_ID, QWEN_CODE_COMMAND, QWEN_CODE_ACP_ARGS, QWEN_CODE_ACP_ENV } from "./facts.js";

export const qwenCodeAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: QWEN_CODE_ID,
  command: QWEN_CODE_COMMAND,
  args: QWEN_CODE_ACP_ARGS,
  env: [...BASE_ENV, ...QWEN_CODE_ACP_ENV],
  systemPrompt: { in: "first-block" },
  warnings: ["Custom credential environment variables outside the profile allowlist must be supplied explicitly."]
};
