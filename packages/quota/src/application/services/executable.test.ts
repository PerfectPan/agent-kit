import { createMemoryPlatform } from "@rivus/agent-kit-testing/public";
import { describe, expect, it } from "vite-plus/test";

import { findExecutable } from "./executable.js";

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
});
