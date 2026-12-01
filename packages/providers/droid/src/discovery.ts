import { type ProbeRecipe, VERSION_FLAG } from "@rivus/agent-kit-discovery/spi";
import {
  DROID_API_KEY_ENV,
  DROID_COMMAND,
  DROID_DISPLAY_NAME,
  DROID_HOME,
  DROID_ID,
  DROID_SETTINGS_FILE
} from "./facts.js";

export const droidProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: DROID_ID,
  displayName: DROID_DISPLAY_NAME,
  kind: "cli",
  commands: [DROID_COMMAND],
  appPaths: [],
  configPaths: [{ agentHome: DROID_ID, path: DROID_SETTINGS_FILE }],
  mcpConfigPaths: [{ agentHome: DROID_ID, path: "mcp.json" }],
  version: { ...VERSION_FLAG },
  auth: { env: [{ name: DROID_API_KEY_ENV, method: "api-key" }] },
  warnings: ["only FACTORY_API_KEY presence is observed; its validity and interactive login state are not checked"],
  home: DROID_HOME
};
