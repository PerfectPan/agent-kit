import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { QuotaAbortedError } from "./deadline.js";
import { findExecutable, findExecutableCandidates, isEaccesError } from "./executable.js";

describe("findExecutable", () => {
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

    const found = await findExecutable(platform, "codex");
    expect(found).toBe("C:\\Bin\\codex.exe");
  });

  it("ignores relative directories on POSIX", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: ".:relative/bin:/opt/bin" },
      files: {
        "relative/bin/agy": "#!/bin/sh",
        "/opt/bin/agy": "#!/bin/sh"
      }
    });

    const found = await findExecutable(platform, "agy");
    expect(found).toBe("/opt/bin/agy");
  });

  it("throws QuotaAbortedError when signal aborts during a hanging stat call", async () => {
    const base = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: "/opt/bin" }
    });
    const controller = new AbortController();
    const platform = {
      ...base,
      fs: {
        ...base.fs,
        stat: () => new Promise<undefined>(() => undefined)
      }
    };

    const pending = findExecutable(platform, "agy", controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(QuotaAbortedError);
  });

  it("throws QuotaAbortedError immediately when signal is already aborted", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: "/opt/bin" },
      files: { "/opt/bin/agy": "#!/bin/sh" }
    });
    const controller = new AbortController();
    controller.abort();
    await expect(findExecutable(platform, "agy", controller.signal)).rejects.toBeInstanceOf(QuotaAbortedError);
  });

  it("lists all candidates in PATH order and classifies EACCES errors", async () => {
    const platform = createMemoryPlatform({
      home: "/u/me",
      os: "darwin",
      env: { PATH: "/first/bin:/missing:/second/bin" },
      files: {
        "/first/bin/agy": "#!/bin/sh",
        "/second/bin/agy": "#!/bin/sh"
      }
    });
    expect(await findExecutableCandidates(platform, "agy")).toEqual(["/first/bin/agy", "/second/bin/agy"]);
    expect(isEaccesError(Object.assign(new Error("denied"), { code: "EACCES" }))).toBe(true);
    expect(isEaccesError(new Error("spawn /bin/agy EACCES"))).toBe(true);
    expect(isEaccesError(Object.assign(new Error("missing"), { code: "ENOENT" }))).toBe(false);
  });
});
