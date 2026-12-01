import * as z from "zod/mini";
import { type AuthReading, type ProbeRecipe, VERSION_FLAG } from "@rivus/agent-kit-discovery/spi";
import {
  KILO_ALIAS,
  KILO_API_KEY_ENV,
  KILO_AUTH_ENV,
  KILO_AUTH_FILE,
  KILO_DATABASE,
  KILO_DISPLAY_NAME,
  KILO_HOME,
  KILO_ID
} from "./facts.js";

const Entries = z.record(z.string(), z.unknown());
const Credential = z.discriminatedUnion("type", [
  z.object({ type: z.literal("api"), key: z.string() }),
  z.object({
    type: z.literal("oauth"),
    refresh: z.string(),
    access: z.string(),
    expires: z.number().check(z.int(), z.nonnegative())
  }),
  z.object({ type: z.literal("wellknown"), key: z.string(), token: z.string() })
]);

function readAuth(json: unknown): AuthReading | undefined {
  const parsed = Entries.safeParse(json);
  return parsed.success
    ? { loggedIn: Object.values(parsed.data).some((entry) => Credential.safeParse(entry).success) }
    : undefined;
}

export const kiloProbe: ProbeRecipe = {
  specificationVersion: "discovery-v1",
  agent: KILO_ID,
  displayName: KILO_DISPLAY_NAME,
  kind: "cli",
  commands: [KILO_ID, KILO_ALIAS],
  appPaths: [],
  configPaths: [
    { agentHome: KILO_ID, path: KILO_DATABASE },
    { agentHome: KILO_ID, path: KILO_AUTH_FILE }
  ],
  mcpConfigPaths: [],
  version: {
    ...VERSION_FLAG,
    sideEffects: ["Kilo initializes its XDG data, config, cache and state directories at startup."]
  },
  auth: {
    credentialFiles: [{ path: { agentHome: KILO_ID, path: KILO_AUTH_FILE }, parse: readAuth }],
    env: [{ name: KILO_API_KEY_ENV, method: "api-key" }, { name: KILO_AUTH_ENV }]
  },
  home: KILO_HOME,
  warnings: [
    "Saved credentials and authentication environment variables report configured authentication, not token validity.",
    "KILO_AUTH_CONTENT is an upstream auth.json override; discovery observes its presence without parsing its secret value."
  ]
};
