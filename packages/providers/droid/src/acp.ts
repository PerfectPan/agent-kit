import { type AcpProfile, BASE_ENV } from "@rivus/agent-kit-acp/spi";
import { DROID_ACP_ARGS, DROID_API_KEY_ENV, DROID_COMMAND, DROID_HOME_ENV, DROID_ID } from "./facts.js";

/** Factory's documented stdio ACP entry; permissions remain with the client's permission handler. */
export const droidAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: DROID_ID,
  command: DROID_COMMAND,
  args: DROID_ACP_ARGS,
  env: [...BASE_ENV, DROID_HOME_ENV, DROID_API_KEY_ENV],
  systemPrompt: { in: "first-block" },
  warnings: [
    "unverified: whether session/new accepts a system prompt in _meta; the profile opens the first prompt with it"
  ]
};
