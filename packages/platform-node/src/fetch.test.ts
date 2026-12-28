import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { nodeFetch } from "./fetch.js";

const servers: ReturnType<typeof createServer>[] = [];

async function startServer(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      )
  );
});

describe("nodeFetch", () => {
  it("sends method and headers and normalizes response headers to lowercase", async () => {
    let seenMethod: string | undefined;
    let seenAuth: string | undefined;
    const base = await startServer((req, res) => {
      seenMethod = req.method;
      seenAuth = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "application/json", "X-Custom-Test": "ok" });
      res.end('{"hello":"world"}');
    });

    const response = await nodeFetch(`${base}/status`, {
      method: "GET",
      headers: { Authorization: "Bearer test-token" },
      timeoutMs: 2_000
    });

    expect(seenMethod).toBe("GET");
    expect(seenAuth).toBe("Bearer test-token");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/json");
    expect(response.headers["x-custom-test"]).toBe("ok");
    expect(response.body).toBe('{"hello":"world"}');
  });

  it("aborts when the timeout expires", async () => {
    const base = await startServer((_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.end("late");
        }
      }, 500);
    });

    await expect(nodeFetch(`${base}/slow`, { timeoutMs: 40 })).rejects.toThrow(/aborted|timeout/i);
  });

  it("aborts when the caller signal aborts", async () => {
    const base = await startServer((_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.end("late");
        }
      }, 500);
    });
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));

    await expect(nodeFetch(`${base}/abort`, { timeoutMs: 2_000, signal: controller.signal })).rejects.toThrow(
      /cancelled|abort/i
    );
  });
});
