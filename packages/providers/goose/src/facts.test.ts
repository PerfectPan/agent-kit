import { expect, it } from "vite-plus/test";
import { homeFromRule } from "@rivus/agent-kit-catalog/spi";
import { GOOSE_HOME, goosePluginsDir } from "./facts.js";

it.each([
  [{}, "linux", "/u/me/.local/share/goose", "default"],
  [{}, "darwin", "/u/me/.local/share/goose", "default"],
  [{ XDG_DATA_HOME: "/xdg" }, "darwin", "/xdg/goose", "env"],
  [{ GOOSE_PATH_ROOT: "/portable", XDG_DATA_HOME: "/xdg" }, "linux", "/portable/data", "env"],
  [{ GOOSE_PATH_ROOT: "relative", XDG_DATA_HOME: "relative" }, "linux", "/u/me/.local/share/goose", "default"],
  [{ GOOSE_PATH_ROOT: "~/portable", XDG_DATA_HOME: "/xdg" }, "linux", "/xdg/goose", "env"],
  [{ APPDATA: "C:/Roaming" }, "win32", "C:/Roaming/Block/goose/data", "env"],
  [{ GOOSE_PATH_ROOT: "D:/portable" }, "win32", "D:/portable/data", "env"],
  [{ GOOSE_PATH_ROOT: "C:relative", APPDATA: "C:/Roaming" }, "win32", "C:/Roaming/Block/goose/data", "env"]
] as const)("resolves verified data roots %j on %s", (env, os, path, kind) => {
  expect(homeFromRule("goose", GOOSE_HOME, { home: "/u/me", env, os })).toMatchObject({
    agent: "goose",
    path,
    source: { kind }
  });
});

it("relocates plugins under an absolute path root, preserving spaces", () => {
  expect(goosePluginsDir({ home: "/u/me", env: { GOOSE_PATH_ROOT: "/portable path/" } })).toBe(
    "/portable path/.agents/plugins"
  );
});
