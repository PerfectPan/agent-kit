import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { QuotaAbortedError } from "./deadline.js";
import { findExecutableCandidates, isEaccesError } from "./executable.js";

describe("findExecutableCandidates", () => {
  it("matches case-insensitive Path entries, strips quotes, skips relative dirs, and only accepts .exe on Windows", async () => {
    const platform = createMemoryPlatform({
      home: "C:\\Users\\dev",
      os: "win32",
      env: { Path: '.;bin;"C:\\Tools";C:\\Bin' },
      files: {
        "C:\\Tools\\codex.cmd": "@echo off",
        "C:\\Tools\\codex": "#!/bin/sh",
        "C:\\Bin\\codex.exe": "MZ"
      }
    });

    expect(await findExecutableCandidates(platform, "codex")).toEqual(["C:\\Bin\\codex.exe"]);
  });

  it("skips relative dirs, preserves PATH order on POSIX, and classifies EACCES errors", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: ".:relative/bin:/first/bin:/missing:/second/bin" },
      files: {
        "relative/bin/agy": "#!/bin/sh",
        "/first/bin/agy": "#!/bin/sh",
        "/second/bin/agy": "#!/bin/sh"
      }
    });

    expect(await findExecutableCandidates(platform, "agy")).toEqual(["/first/bin/agy", "/second/bin/agy"]);
    expect(isEaccesError(Object.assign(new Error("denied"), { code: "EACCES" }))).toBe(true);
    expect(isEaccesError(new Error("spawn /bin/agy EACCES"))).toBe(true);
    expect(isEaccesError(Object.assign(new Error("missing"), { code: "ENOENT" }))).toBe(false);
  });

  it("throws QuotaAbortedError when signal is already aborted or aborts during stat", async () => {
    const preAborted = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: "/opt/bin" },
      files: { "/opt/bin/agy": "#!/bin/sh" }
    });
    const abortedController = new AbortController();
    abortedController.abort();
    await expect(findExecutableCandidates(preAborted, "agy", abortedController.signal)).rejects.toBeInstanceOf(
      QuotaAbortedError
    );

    const base = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: "/opt/bin" }
    });
    const inflightController = new AbortController();
    const hanging = {
      ...base,
      fs: {
        ...base.fs,
        stat: () => new Promise<undefined>(() => undefined)
      }
    };
    const pending = findExecutableCandidates(hanging, "agy", inflightController.signal);
    inflightController.abort();
    await expect(pending).rejects.toBeInstanceOf(QuotaAbortedError);
  });
});
