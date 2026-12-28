import { raceAbort, type QuotaPlatform } from "@rivus/agent-kit-quota/spi";

/** Maximum bytes read from the tail of each rollout JSONL file during fallback. */
const TAIL_READ_BYTES = 512 * 1024;
const NEWLINE_BYTE = 0x0a;

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1 && chunks[0] !== undefined) {
    return chunks[0];
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readTailBytes(
  platform: QuotaPlatform,
  path: string,
  readStart: number,
  end: number,
  maxBytes: number,
  signal: AbortSignal
): Promise<Uint8Array> {
  const stream = platform.fs.read(path, { start: readStart, end });
  const iterator = stream[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let completed = false;
  try {
    while (totalBytes < maxBytes) {
      const step = await raceAbort(iterator.next(), signal);
      if (step.done) {
        completed = true;
        break;
      }
      const remaining = maxBytes - totalBytes;
      const chunk = step.value.byteLength > remaining ? step.value.subarray(0, remaining) : step.value;
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
    }
  } finally {
    if (!completed) {
      iterator.return?.().catch(() => undefined);
    }
  }
  return concatChunks(chunks, totalBytes);
}

/** Reads up to the last 512 KiB of a rollout file, dropping a leading partial line when starting mid-file. */
export async function readTailText(
  platform: QuotaPlatform,
  file: { readonly path: string; readonly size: number },
  signal: AbortSignal
): Promise<string> {
  if (file.size <= 0) {
    return "";
  }
  const rawStart = Math.max(0, file.size - TAIL_READ_BYTES);
  const readStart = rawStart > 0 ? rawStart - 1 : 0;
  const maxBytes = file.size - readStart;
  const buf = await readTailBytes(platform, file.path, readStart, file.size, maxBytes, signal);
  if (buf.byteLength === 0) {
    return "";
  }
  const decoder = new TextDecoder();
  if (rawStart === 0) {
    return decoder.decode(buf);
  }
  const startsAtLineBoundary = buf[0] === NEWLINE_BYTE;
  const decoded = decoder.decode(buf.subarray(1));
  if (startsAtLineBoundary) {
    return decoded;
  }
  const firstNewline = decoded.indexOf("\n");
  return firstNewline >= 0 ? decoded.slice(firstNewline + 1) : "";
}
