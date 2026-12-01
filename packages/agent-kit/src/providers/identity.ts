import { auggie } from "@rivus/agent-kit-provider-auggie/identity";
import { goose } from "@rivus/agent-kit-provider-goose/identity";
import { cline } from "@rivus/agent-kit-provider-cline/identity";
import { kilo } from "@rivus/agent-kit-provider-kilo/identity";
import { amp } from "@rivus/agent-kit-provider-amp/identity";
import { qwenCode } from "@rivus/agent-kit-provider-qwen-code/identity";
import { droid } from "@rivus/agent-kit-provider-droid/identity";
import { codex } from "@rivus/agent-kit-provider-codex/identity";
import { dsh } from "@rivus/agent-kit-provider-dsh/identity";
import { claudeCode } from "@rivus/agent-kit-provider-claude-code/identity";
import { grok } from "@rivus/agent-kit-provider-grok/identity";
import { opencode } from "@rivus/agent-kit-provider-opencode/identity";
import { geminiCli } from "@rivus/agent-kit-provider-gemini-cli/identity";
import { cursor } from "@rivus/agent-kit-provider-cursor/identity";
import { validateIdentities } from "@rivus/agent-kit-catalog/public";
import { pi } from "@rivus/agent-kit-provider-pi/identity";
import { zcode } from "@rivus/agent-kit-provider-zcode/identity";
import { qoder } from "@rivus/agent-kit-provider-qoder/identity";
import { kimi } from "@rivus/agent-kit-provider-kimi/identity";
import { agy } from "@rivus/agent-kit-provider-agy/identity";
import { copilot } from "@rivus/agent-kit-provider-copilot/identity";
import { dim } from "@rivus/agent-kit-provider-dim/identity";
import { mergeService } from "./merge.js";
import type { Provider } from "./types.js";

const builtinCodingAgents: {
  readonly auggie: typeof auggie;
  readonly goose: typeof goose;
  readonly codex: typeof codex;
  readonly dsh: typeof dsh;
  readonly "claude-code": typeof claudeCode;
  readonly grok: typeof grok;
  readonly opencode: typeof opencode;
  readonly "gemini-cli": typeof geminiCli;
  readonly cursor: typeof cursor;
  readonly pi: typeof pi;
  readonly zcode: typeof zcode;
  readonly qoder: typeof qoder;
  readonly dim: typeof dim;
  readonly kimi: typeof kimi;
  readonly agy: typeof agy;
  readonly cline: typeof cline;
  readonly kilo: typeof kilo;
  readonly amp: typeof amp;
  readonly droid: typeof droid;
  readonly copilot: typeof copilot;
  readonly "qwen-code": typeof qwenCode;
} = {
  auggie: auggie,
  goose: goose,
  "claude-code": claudeCode,
  codex: codex,
  dsh: dsh,
  cursor: cursor,
  "gemini-cli": geminiCli,
  grok: grok,
  opencode: opencode,
  pi: pi,
  zcode: zcode,
  qoder,
  dim,
  kimi,
  agy,
  cline,
  kilo,
  amp,
  copilot,
  "qwen-code": qwenCode,
  droid
};

export const identityTable = (providers?: readonly Provider[]): ReturnType<typeof mergeService<"identity">> => {
  const table = mergeService("identity", builtinCodingAgents, providers);
  validateIdentities(table);
  return table;
};

/** Built-in ids come from the shell's provider identities, not a second list in a context. */
export type BuiltinCodingAgentId = keyof typeof builtinCodingAgents;

/** Accept third-party ids while keeping editor completion for built-ins. */
export type CodingAgentId = BuiltinCodingAgentId | (string & {});

export function isBuiltinCodingAgentId(value: string): value is BuiltinCodingAgentId {
  return Object.hasOwn(builtinCodingAgents, value);
}
