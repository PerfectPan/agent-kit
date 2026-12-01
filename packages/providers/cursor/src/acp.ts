import { type AcpProfile, BASE_ENV } from "@rivus/agent-kit-acp/spi";
import { CURSOR_ACP_ARGS, CURSOR_ACP_ENV, CURSOR_AGENT_COMMAND, CURSOR_ID } from "./facts.js";

/**
 * `cursor-agent acp`: the legacy Cursor CLI's Agent Client Protocol stdio JSON-RPC server. Uses `cursor-agent`, the
 * CLI's unambiguous command name, to avoid colliding with unrelated `agent` binaries on `PATH`. Authentication accepts
 * `CURSOR_API_KEY`, `CURSOR_AUTH_TOKEN`, or an existing `cursor-agent login` session (`methodId: "cursor_login"`).
 * The Grok Build CLI reference does not cover the Cursor CLI, so these facts come from the Cursor CLI's own docs;
 * Grok Build 2.0 documents `grok acp`, and whether `cursor-agent acp` remains after `cursor-agent update --channel grok`
 * is unchecked.
 */
export const cursorAcpProfile: AcpProfile = {
  specificationVersion: "acp-v1",
  agent: CURSOR_ID,
  command: CURSOR_AGENT_COMMAND,
  args: CURSOR_ACP_ARGS,
  env: [...BASE_ENV, ...CURSOR_ACP_ENV],
  systemPrompt: { in: "first-block" },
  warnings: [
    "unverified: 'cursor-agent acp' is the legacy Cursor CLI's entry point, documented by Cursor and not by the Grok Build CLI reference; this profile invokes 'cursor-agent' to avoid colliding with unrelated 'agent' binaries on PATH",
    "unverified: Grok Build 2.0 documents 'grok acp'; whether 'cursor-agent acp' remains after 'cursor-agent update --channel grok' switches the CLI to Grok Build is unchecked",
    "unverified: whether session/new reads a system prompt from _meta; the profile opens the first prompt with it",
    "unverified: Cursor CLI ACP authentication uses methodId 'cursor_login' or CURSOR_API_KEY / CURSOR_AUTH_TOKEN; not live-verified against a local cursor-agent binary"
  ]
};
