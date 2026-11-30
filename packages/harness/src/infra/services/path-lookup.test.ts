import type { FileStat, Platform } from "@rivus/agent-kit-platform/public";
import { describe, expect, it } from "vite-plus/test";

import { findOnPath } from "./path-lookup.js";

/** A platform whose file system holds exactly `files`. */
function platform(os: Platform["os"], path: string, files: readonly string[]): Pick<Platform, "env" | "os" | "fs"> {
  const stat = async (target: string): Promise<FileStat | undefined> =>
    files.includes(target) ? { kind: "file", size: 0, mtimeMs: 0 } : undefined;
  return { os, env: { PATH: path }, fs: { stat } as unknown as Platform["fs"] };
}

describe("findOnPath", () => {
  it("finds a command in the absolute directories of PATH, skipping relative and empty entries", async () => {
    const posix = platform("linux", "bin::/opt/a:/opt/b", ["bin/codex", "/opt/b/codex"]);
    expect(await findOnPath(posix, "codex")).toBe("/opt/b/codex");
  });

  it.each(["exe", "cmd", "bat"])("finds a Windows .%s in an absolute PATH directory", async (extension) => {
    const windows = platform("win32", "bin;;C:\\npm;C:/tools/", [
      `bin/codex.${extension}`,
      `C:/tools/codex.${extension}`,
      "C:\\npm/codex"
    ]);
    expect(await findOnPath(windows, "codex")).toBe(`C:/tools/codex.${extension}`);
  });

  it("uses directory order before extension order and prefers .exe, then .cmd, then .bat", async () => {
    const files = ["C:/npm/codex.bat", "C:/npm/codex.cmd", "C:/npm/codex.exe", "C:/tools/codex.exe"];
    for (const extension of ["exe", "cmd", "bat"]) {
      expect(await findOnPath(platform("win32", "C:/npm;C:/tools", files), "codex")).toBe(`C:/npm/codex.${extension}`);
      files.splice(files.indexOf(`C:/npm/codex.${extension}`), 1);
    }
  });

  it("does not use PATHEXT or a bare Windows file, and leaves POSIX extension lookup unchanged", async () => {
    const windows = platform("win32", "C:/npm", ["C:/npm/codex", "C:/npm/codex.ps1"]);
    expect(await findOnPath({ ...windows, env: { PATH: "C:/npm", PATHEXT: ".PS1" } }, "codex")).toBeUndefined();
    expect(await findOnPath(platform("darwin", "/opt/bin", ["/opt/bin/codex.cmd"]), "codex")).toBeUndefined();
  });

  it("uses Path when PATH is absent and skips directories or inaccessible candidates", async () => {
    const windows = platform("win32", "", ["C:/npm/codex.bat"]);
    const base = windows.fs.stat.bind(windows.fs);
    windows.fs.stat = async (target, options) => {
      if (target.endsWith(".exe")) {
        return { kind: "dir", size: 0, mtimeMs: 0 };
      }
      if (target.endsWith(".cmd")) {
        throw new Error("denied");
      }
      return base(target, options);
    };
    expect(await findOnPath({ ...windows, env: { Path: "C:/npm" } }, "codex")).toBe("C:/npm/codex.bat");
  });
});
