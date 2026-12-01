import {
  agentsOf,
  groupedHooksFile,
  jsonText,
  ownerSlug,
  renderSharedSkill,
  sharedAgentsDir,
  type BundleRef,
  type InstallAdapter,
  type InstallContext
} from "@rivus/agent-kit-harness/spi";
import { GOOSE_ID, GOOSE_PLUGIN_HOOKS, goosePluginsDir } from "./facts.js";

function pluginDir(context: InstallContext, bundle: BundleRef): string {
  return `${goosePluginsDir(context)}/${GOOSE_ID}-${ownerSlug(bundle.owner)}`;
}

export const gooseInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: GOOSE_ID,
  hookStrategies: ["native-plugin"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [goosePluginsDir(context), sharedAgentsDir(context)],
  hookFile: (_strategy, bundle) => `${pluginDir({ home: "~", env: {} }, bundle)}/${GOOSE_PLUGIN_HOOKS}`,
  renderHooks: (strategy, registrations, bundle, context) =>
    registrations.length === 0
      ? []
      : [
          {
            locator: { kind: "dir", path: pluginDir(context, bundle) },
            content: {
              "plugin.json": jsonText({ name: `${GOOSE_ID}-${ownerSlug(bundle.owner)}`, version: bundle.version }),
              [GOOSE_PLUGIN_HOOKS]: jsonText(groupedHooksFile(registrations))
            },
            strategy,
            agents: agentsOf(registrations)
          }
        ],
  renderSkill: renderSharedSkill,
  hookSources: (context) => [
    {
      path: `${goosePluginsDir(context)}/*/${GOOSE_PLUGIN_HOOKS}`,
      format: "json",
      layout: "grouped"
    }
  ]
};
