import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { readTree } from "../../../testing/test/support.js";

export const fixtureRoot = fileURLToPath(new URL("fixtures/sessions", import.meta.url));
export const root = "/cline/data/sessions";
export const path = `${root}/demo/demo.messages.json`;
export const manifestPath = `${root}/demo/demo.json`;
export const files = await readTree(fixtureRoot, root);
export const snapshot = JSON.parse(await readFile(`${fixtureRoot}/demo/demo.messages.json`, "utf8")) as {
  version: number;
  sessionId: string;
  agent: string;
  updated_at: string;
  origin: { source: string; mode: string; sessionId: string; version: string };
  messages: Record<string, unknown>[];
  system_prompt: string;
};

export async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of stream) {
    items.push(item);
  }
  return items;
}

export function billed(id: string, inputTokens: number, ts = 1796000002000): Record<string, unknown> {
  return { id, role: "assistant", content: [{ type: "text", text: id }], ts, metrics: { inputTokens } };
}
