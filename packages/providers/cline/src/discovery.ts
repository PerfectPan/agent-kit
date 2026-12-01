import { type ProbeRecipe, VERSION_FLAG } from "@rivus/agent-kit-discovery/spi";
import { CLINE_API_KEY_ENV, CLINE_COMMAND, CLINE_DISPLAY_NAME, CLINE_HOME, CLINE_ID } from "./facts.js";

export const clineProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: CLINE_ID,
  displayName: CLINE_DISPLAY_NAME,
  kind: "cli",
  commands: [CLINE_COMMAND],
  appPaths: [],
  configPaths: [],
  mcpConfigPaths: [],
  version: {
    ...VERSION_FLAG,
    sideEffects: ["The npm launcher may cache an OS certificate bundle before starting the CLI."]
  },
  auth: { env: [{ name: CLINE_API_KEY_ENV, method: "api-key" }] },
  warnings: [
    "Editor extensions, shared SDK state, hooks and skills do not establish a CLI installation; discovery requires cline on PATH.",
    "Saved provider credentials are not probed. CLINE_API_KEY presence reports configured authentication, not token validity."
  ],
  home: CLINE_HOME
};
