import type { AgentHome } from "@rivus/agent-kit-catalog/spi";
import { basenamePath, joinPath } from "@rivus/agent-kit-sessions/spi";
import { QWEN_CODE_PROJECTS_DIR, QWEN_CODE_CHATS_DIR } from "./facts.js";

export function qwenRoots(home: AgentHome): string[] {
  return [joinPath(home.path, QWEN_CODE_PROJECTS_DIR)];
}

export function qwenSessionId(path: string): string {
  return basenamePath(path).replace(/\.jsonl$/, "");
}

export function isQwenChat(path: string): boolean {
  return path.includes(`/${QWEN_CODE_CHATS_DIR}/`) && path.endsWith(".jsonl") && !path.endsWith(".ledger.jsonl");
}

export function qwenSubagentDirectory(path: string): string | undefined {
  const suffix = `/${QWEN_CODE_CHATS_DIR}/${basenamePath(path)}`;
  return path.endsWith(suffix) ? `${path.slice(0, -suffix.length)}/subagents/${qwenSessionId(path)}` : undefined;
}

export const QWEN_CHAT_FILES: { match(name: string): boolean; skipDir(name: string): boolean; maxDepth: number } = {
  match: (name) => name.endsWith(".jsonl") && !name.endsWith(".ledger.jsonl"),
  skipDir: (name) => name === "subagents",
  maxDepth: 2
};
