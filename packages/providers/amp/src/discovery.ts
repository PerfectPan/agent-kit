import { type ProbeRecipe, VERSION_FLAG } from "@rivus/agent-kit-discovery/spi";
import { AMP_API_KEY_ENV, AMP_COMMAND, AMP_DISPLAY_NAME, AMP_HOME, AMP_ID } from "./facts.js";

export const ampProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: AMP_ID,
  displayName: AMP_DISPLAY_NAME,
  kind: "cli",
  commands: [AMP_COMMAND],
  appPaths: [],
  configPaths: [],
  mcpConfigPaths: [],
  version: VERSION_FLAG,
  auth: { env: [{ name: AMP_API_KEY_ENV, method: "api-key" }] },
  warnings: [
    "Settings, plugins and skills are not installation evidence; discovery requires the amp executable.",
    "Saved accounts are not probed. AMP_API_KEY presence reports configured authentication, not token validity."
  ],
  home: AMP_HOME
};
