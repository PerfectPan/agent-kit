import { VERSION_FLAG, type ProbeRecipe } from "@rivus/agent-kit-discovery/spi";
import { GOOSE_DATABASE, GOOSE_DISPLAY_NAME, GOOSE_HOME, GOOSE_ID, GOOSE_SESSIONS_DIR } from "./facts.js";

export const gooseProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: GOOSE_ID,
  displayName: GOOSE_DISPLAY_NAME,
  kind: "cli",
  commands: [GOOSE_ID],
  appPaths: [],
  home: GOOSE_HOME,
  configPaths: [{ agentHome: GOOSE_ID, path: `${GOOSE_SESSIONS_DIR}/${GOOSE_DATABASE}` }],
  mcpConfigPaths: [],
  version: VERSION_FLAG,
  auth: { env: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].map((name) => ({ name, method: "api-key" })) },
  warnings: [
    "API key presence does not establish that the selected Goose provider is authenticated; keyring and secrets.yaml credentials are not inspected."
  ]
};
