import { VERSION_FLAG, type ProbeRecipe } from "@rivus/agent-kit-discovery/spi";
import * as z from "zod/mini";
import { AUGGIE_AUTH_ENV, AUGGIE_AUTH_FILE, AUGGIE_CACHE_HOME, AUGGIE_DISPLAY_NAME, AUGGIE_ID } from "./facts.js";

const Credentials = z.looseObject({
  accessToken: z.string().check(z.trim(), z.minLength(1)),
  tenantURL: z.string().check(z.trim(), z.minLength(1))
});

export const auggieProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: AUGGIE_ID,
  displayName: AUGGIE_DISPLAY_NAME,
  kind: "cli",
  commands: [AUGGIE_ID],
  appPaths: [],
  // Why: platform credentials remain in the cache root even when the coding-agent directory is overridden.
  home: AUGGIE_CACHE_HOME,
  configPaths: [{ agentHome: AUGGIE_ID, path: AUGGIE_AUTH_FILE }],
  mcpConfigPaths: [],
  version: VERSION_FLAG,
  auth: {
    credentialFiles: [
      {
        path: { agentHome: AUGGIE_ID, path: AUGGIE_AUTH_FILE },
        parse: (value) => ({ loggedIn: z.safeParse(Credentials, value).success, method: "session" })
      }
    ],
    env: [{ name: AUGGIE_AUTH_ENV, method: "session" }]
  },
  warnings: [
    "Authentication observes stored credential fields or environment presence, not validity; custom provider auth.json and command-line session overrides are not probed."
  ]
};
