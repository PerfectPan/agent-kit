import { expect, it } from "vite-plus/test";

import { homeFromRule } from "./home-from-rule.js";

it("resolves ordered fallbacks with the same tilde and subpath rules", () => {
  const rule = {
    envVar: "DEMO_HOME",
    fallbackEnvVars: ["DEMO_CACHE", "LEGACY_CACHE"],
    expandsTilde: true,
    envSubpath: ["data"],
    defaultPath: ["default"]
  };
  const context = { home: "/u/me", env: { DEMO_HOME: " ", DEMO_CACHE: "~/cache/", LEGACY_CACHE: "/legacy" } };
  expect(homeFromRule("demo", rule, context)).toEqual({
    agent: "demo",
    path: "/u/me/cache/data",
    source: { kind: "env", variable: "DEMO_CACHE" }
  });
  expect(homeFromRule("demo", rule, { ...context, env: { ...context.env, DEMO_HOME: "/primary" } }).path).toBe(
    "/primary/data"
  );
  expect(homeFromRule("demo", rule, { home: context.home, env: {} }).path).toBe("/u/me/default");
});

it("passes the host context to a provider resolver before static fallbacks", () => {
  const context = { home: "/user", env: { ROOT: "/portable" }, os: "linux" };
  expect(
    homeFromRule(
      "demo",
      {
        defaultPath: ["unused"],
        resolve: (host) => {
          expect(host).toBe(context);
          return { path: `${host.env.ROOT}/data`, source: { kind: "env", variable: "ROOT" } };
        }
      },
      context
    )
  ).toEqual({ agent: "demo", path: "/portable/data", source: { kind: "env", variable: "ROOT" } });
});

it.each([
  ["/u/me", "", "/u/me/data"],
  ["/", "", "/data"],
  ["C:\\", "", "C:\\data"],
  ["C:\\Users\\me", "", "C:\\Users\\me/data"],
  ["/u/me", "  ~/a/../b/  ", "/u/me/a/../b/logs"],
  ["/u/me", "//server/share/", "//server/share/logs"]
])("preserves home spelling for %j and override %j", (home, override, expected) => {
  expect(
    homeFromRule(
      "demo",
      { envVar: "DEMO_HOME", envSubpath: ["logs"], expandsTilde: true, defaultPath: ["data"] },
      {
        home,
        env: { DEMO_HOME: override }
      }
    )
  ).toEqual({
    agent: "demo",
    path: expected,
    source: override ? { kind: "env", variable: "DEMO_HOME" } : { kind: "default" }
  });
});
