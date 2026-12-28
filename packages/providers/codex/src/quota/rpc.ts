import * as z from "zod/mini";

const RpcEnvelope = z.looseObject({
  id: z.optional(z.union([z.number(), z.string()])),
  result: z.optional(z.unknown()),
  error: z.optional(z.looseObject({ code: z.optional(z.number()), message: z.optional(z.string()) }))
});

export interface RpcEnvelopeData {
  readonly id?: number | string | undefined;
  readonly result?: unknown;
  readonly error?: { readonly code?: number | undefined; readonly message?: string | undefined } | undefined;
}

function parseEnvelopeLine(line: string): RpcEnvelopeData | undefined {
  if (line === "") {
    return undefined;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(line);
  } catch {
    return undefined;
  }
  const env = z.safeParse(RpcEnvelope, parsedJson);
  return env.success ? env.data : undefined;
}

function recordEnvelope(
  line: string,
  state: { account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined }
): void {
  const env = parseEnvelopeLine(line);
  if (env?.id === 2) {
    state.account = env;
  } else if (env?.id === 3) {
    state.limits = env;
  }
}

async function readAppServerEnvelopes(
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<{ account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined }> {
  const decoder = new TextDecoder();
  const state: { account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined } = {
    account: undefined,
    limits: undefined
  };
  let buffer = "";

  while (state.account === undefined || state.limits === undefined) {
    const chunk = await reader.read();
    if (chunk.done) {
      buffer += decoder.decode();
      const tail = buffer.trim();
      if (tail !== "") {
        recordEnvelope(tail, state);
      }
      break;
    }
    buffer += decoder.decode(chunk.value, { stream: true });
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) {
        break;
      }
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      recordEnvelope(line, state);
    }
  }
  return state;
}

/** Continuously reads and discards a stream (such as stderr) so the child process cannot block on a full pipe. */
export function drainStream(stream: ReadableStream<Uint8Array>): ReadableStreamDefaultReader<Uint8Array> {
  const reader = stream.getReader();
  void (async () => {
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) {
          break;
        }
      }
    } catch {
      // Ignore stderr read errors or cancellation on shutdown.
    }
  })();
  return reader;
}

/** Sends the `codex app-server` initialization, account, and rate-limit requests and collects responses 2 and 3. */
export async function exchangeAppServerEnvelopes(
  writer: WritableStreamDefaultWriter<Uint8Array>,
  reader: ReadableStreamDefaultReader<Uint8Array>
): Promise<{ account: RpcEnvelopeData | undefined; limits: RpcEnvelopeData | undefined }> {
  const encoder = new TextEncoder();
  const send = (payload: unknown): Promise<void> => writer.write(encoder.encode(`${JSON.stringify(payload)}\n`));
  await send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { clientInfo: { name: "agent-kit", version: "1.0.0" } }
  });
  await send({ jsonrpc: "2.0", method: "initialized" });
  await send({ jsonrpc: "2.0", id: 2, method: "account/read", params: {} });
  await send({ jsonrpc: "2.0", id: 3, method: "account/rateLimits/read", params: null });
  return readAppServerEnvelopes(reader);
}
