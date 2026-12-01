import { GROK_ACP_ARGS, GROK_ACP_ENV, GROK_ID } from "./facts.js";
import { type AcpProfile, BASE_ENV } from "@rivus/agent-kit-acp/spi";

/**
 * `grok agent stdio`, Grok's ACP server over stdio; `grok agent --help` lists it on 1.0.92. Grok Build 2.0 adds
 * `grok acp` beside it, and no 2.0 binary was available to check whether `agent stdio` remains, so the profile keeps
 * the verified form.
 */
export const grokAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: GROK_ID,
  command: GROK_ID,
  args: GROK_ACP_ARGS,
  env: [...BASE_ENV, ...GROK_ACP_ENV],
  systemPrompt: { in: "meta", key: "rules" },
  warnings: [
    "unverified: _meta.rules appends to Grok's system prompt like the --rules flag; it does not replace the prompt",
    "unverified: Grok Build 2.0 documents 'grok acp'; this profile runs 'agent stdio', listed by 'grok agent --help' on 1.0.92, until a 2.0 binary shows which form remains"
  ]
};
