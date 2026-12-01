import { expect, it } from "vite-plus/test";
import { agentEnv } from "@rivus/agent-kit-acp/public";
import { kiloAcpProfile } from "../src/acp.js";

it("launches the native ACP server with Kilo settings and model credentials", () => {
  expect(kiloAcpProfile.command).toBe("kilo");
  expect(kiloAcpProfile.args).toEqual(["acp"]);
  expect(
    agentEnv(kiloAcpProfile, {
      PATH: "/bin",
      XDG_CONFIG_HOME: "/config",
      XDG_DATA_HOME: "/data",
      KILO_CONFIG_CONTENT: "{}",
      KILO_API_KEY: "fixture",
      OPENAI_API_KEY: "fixture-model-key",
      OPENCODE_CONFIG_CONTENT: "do not inherit",
      UNRELATED_SECRET: "do not inherit",
      KILO_UNSET: undefined
    })
  ).toEqual({
    PATH: "/bin",
    XDG_CONFIG_HOME: "/config",
    XDG_DATA_HOME: "/data",
    KILO_CONFIG_CONTENT: "{}",
    KILO_API_KEY: "fixture",
    OPENAI_API_KEY: "fixture-model-key"
  });
  expect(kiloAcpProfile.systemPrompt).toEqual({ in: "first-block" });
});
