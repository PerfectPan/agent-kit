import {
  type InstallAdapter,
  type InstallContext,
  type BundleRef,
  configHome,
  ownerSlug,
  renderBridgeHook,
  renderSharedSkill,
  sharedAgentsDir,
  bridgedEvents,
  eventPluginBridgeSource,
  finishSelectorsOf
} from "@rivus/agent-kit-harness/spi";
import { KILO_CURRENT_SESSION_FIELD, KILO_ID, KILO_PLUGINS_DIR, KILO_PLUGIN_SUFFIXES } from "./facts.js";
import { kiloHookDialect } from "./hooks.js";

function pluginsDir(context: InstallContext): string {
  // Why: KILO_CONFIG_DIR adds another search root; the global XDG directory is still loaded by Kilo.
  return `${configHome(context)}/${KILO_ID}/${KILO_PLUGINS_DIR}`;
}

function pluginFile(context: InstallContext, bundle: BundleRef): string {
  return `${pluginsDir(context)}/${ownerSlug(bundle.owner)}.js`;
}

export const kiloInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: KILO_ID,
  hookStrategies: ["native-plugin"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [`${configHome(context)}/${KILO_ID}`, sharedAgentsDir(context)],
  hookFile: (_strategy, bundle) => pluginFile({ home: "~", env: {} }, bundle),
  renderHooks: (strategy, registrations, bundle, context) =>
    renderBridgeHook(strategy, registrations, pluginFile(context, bundle), (command) =>
      eventPluginBridgeSource({
        dialect: kiloHookDialect,
        currentSessionField: KILO_CURRENT_SESSION_FIELD,
        owner: bundle.owner,
        command,
        events: bridgedEvents(kiloHookDialect, registrations),
        finish: finishSelectorsOf(kiloHookDialect.events)
      })
    ),
  renderSkill: renderSharedSkill,
  legacySources: (context) => [{ kind: "files", dir: pluginsDir(context), extensions: KILO_PLUGIN_SUFFIXES }],
  bridgeSources: (context) => [
    {
      dir: pluginsDir(context),
      extensions: KILO_PLUGIN_SUFFIXES,
      events: Object.keys(kiloHookDialect.events).toSorted()
    }
  ]
};
