import { lenient, readText, type SessionPlatform } from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";

const Metadata = z.object({
  agentId: z.string(),
  parentAgentId: lenient(z.nullable(z.string())),
  description: lenient(z.string()),
  toolUseId: lenient(z.string())
});

export interface QwenSubagentMetadata {
  agentId: string;
  parentAgentId?: string | null;
  description?: string;
  toolUseId?: string;
}

export async function readQwenSubagentMetadata(
  platform: SessionPlatform,
  path: string,
  signal: AbortSignal | undefined
): Promise<QwenSubagentMetadata | undefined> {
  const metadataPath = path.replace(/\.jsonl$/, ".meta.json");
  if ((await platform.fs.stat(metadataPath, { followSymlinks: true }))?.kind !== "file") {
    return undefined;
  }
  const text = await readText(platform, metadataPath, { signal });
  try {
    return z.safeParse(Metadata, JSON.parse(text) as unknown).data;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}
