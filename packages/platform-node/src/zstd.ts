import zlib from "node:zlib";

import type { Compression, Decompress } from "@rivus/agent-kit-platform/public";
import * as z from "zod/mini";

type DecodedChunk = { buffer: Uint8Array; bytesWritten: number };

const ZstdInfoResult = z.object({
  buffer: z.instanceof(Uint8Array),
  engine: z.object({ bytesWritten: z.number() })
});

function readZstdInfoResult(value: unknown): DecodedChunk {
  const parsed = z.safeParse(ZstdInfoResult, value);
  if (!parsed.success) {
    throw new Error("Unexpected zstdDecompressSync info result");
  }
  return { buffer: parsed.data.buffer, bytesWritten: parsed.data.engine.bytesWritten };
}

function startsFrame(bytes: Uint8Array): boolean {
  if (bytes.length < 4) {
    return false;
  }
  const magic = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  return magic === 0xfd2fb528 || (magic & 0xfffffff0) === 0x184d2a50;
}

// These helpers stay outside public.ts; injection exercises older Node behavior on any test runtime.
/** @internal */
export function decompressFrames(bytes: Uint8Array, decodeOnce: (input: Uint8Array) => DecodedChunk): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const remaining = bytes.subarray(offset);
    // A non-frame suffix can be left by an interrupted writer. A recognized frame still goes through zlib's
    // validation, including its checksum; invalid input before any frame must also fail there.
    if (offset > 0 && !startsFrame(remaining)) {
      break;
    }
    const { buffer, bytesWritten } = decodeOnce(remaining);
    if (bytesWritten <= 0 || bytesWritten > remaining.length) {
      throw new Error("Zstandard decompression did not consume a valid input range");
    }
    chunks.push(buffer);
    offset += bytesWritten;
  }
  return Buffer.concat(chunks);
}

/** @internal */
export function createNodeDecompress(
  module: Partial<Pick<typeof zlib, "zstdDecompressSync" | "constants">>
): Decompress | undefined {
  const decode = module.zstdDecompressSync;
  // Feature detection, not a shape guard: the zstd binding exists only on some Node builds, and a caller without it
  // reads the records it can.
  if (typeof decode !== "function") {
    return undefined;
  }
  const decodeZstd = (bytes: Uint8Array): Uint8Array =>
    decompressFrames(bytes, (remaining) => {
      // Flush preserves available output from a torn final frame, so earlier record pointers remain readable.
      // Some Node versions stop after one frame; info reports the consumed input. Node's types omit this overload.
      return readZstdInfoResult(
        decode(remaining, {
          info: true,
          finishFlush: module.constants?.ZSTD_e_flush
        })
      );
    });
  // Exhaustive over `Compression`: a codec added to the union leaves its key missing here and fails the typecheck,
  // so this capability cannot keep answering every format with zstd. The declared `undefined` keeps the lookup
  // honest at runtime: a host passing a format outside the union finds no decoder and gets a clear error instead.
  const decoders: { readonly [format in Compression]: ((bytes: Uint8Array) => Uint8Array) | undefined } = {
    zstd: decodeZstd
  };
  return (format, bytes) => {
    const decoder = decoders[format];
    if (decoder === undefined) {
      throw new Error(`unsupported compression format: ${format}`);
    }
    return decoder(bytes);
  };
}

// The default import also works on Node releases with no Zstandard exports.
export const nodeDecompress: Decompress | undefined = createNodeDecompress(zlib);
