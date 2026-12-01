import {
  type InstallAdapter,
  type BundleRef,
  type InstallContext,
  ownerSlug,
  renderBridgeHook,
  renderSharedSkill,
  sharedAgentsDir,
  configHome,
  finishSelectorsOf,
  bridgedEvents,
  eventPluginBridgeSource
} from "@rivus/agent-kit-harness/spi";
import { opencodeHookDialect } from "./hooks.js";
import {
  OPENCODE_CURRENT_SESSION_FIELD as opencodeCurrentSessionField,
  OPENCODE_ID,
  OPENCODE_PLUGINS_DIR,
  OPENCODE_CONFIG_FILE,
  OPENCODE_PLUGINS_POINTER,
  OPENCODE_PLUGIN_SUFFIX,
  OPENCODE_PLUGIN_SUFFIXES
} from "./facts.js";

// https://opencode.ai/docs/plugins: every `{plugin,plugins}/*.{js,ts}` file in the configuration directory loads at
// start, and every export of a plugin module must be a plugin function. Checked against packages/opencode/src/config
// at a697115.

/** opencode's configuration directory: `$XDG_CONFIG_HOME/opencode`, or `~/.config/opencode`. */
function opencodeConfigDir(context: InstallContext): string {
  return `${configHome(context)}/${OPENCODE_ID}`;
}

function opencodePluginsDir(context: InstallContext): string {
  return `${opencodeConfigDir(context)}/${OPENCODE_PLUGINS_DIR}`;
}

function opencodePluginFile(context: InstallContext, bundle: BundleRef): string {
  return `${opencodePluginsDir(context)}/${ownerSlug(bundle.owner)}${OPENCODE_PLUGIN_SUFFIX}`;
}

/** Hooks reach opencode through a bridge plugin in its plugins directory, which opencode loads without configuration. */
export const opencodeInstallAdapter: InstallAdapter = {
  specificationVersion: "harness-v1",
  agent: OPENCODE_ID,
  hookStrategies: ["native-plugin"],
  skillStrategies: ["scan-directory"],
  roots: (context) => [opencodeConfigDir(context), sharedAgentsDir(context)],
  hookFile: (_strategy, bundle) =>
    `${opencodePluginsDir({ home: "~", env: {} })}/${ownerSlug(bundle.owner)}${OPENCODE_PLUGIN_SUFFIX}`,
  renderHooks: (strategy, registrations, bundle, context) =>
    renderBridgeHook(strategy, registrations, opencodePluginFile(context, bundle), (command) =>
      eventPluginBridgeSource({
        dialect: opencodeHookDialect,
        currentSessionField: opencodeCurrentSessionField,
        owner: bundle.owner,
        command,
        events: bridgedEvents(opencodeHookDialect, registrations),
        finish: finishSelectorsOf(opencodeHookDialect.events)
      })
    ),
  renderSkill: renderSharedSkill,
  legacySources: (context) => [
    { kind: "files", dir: opencodePluginsDir(context), extensions: OPENCODE_PLUGIN_SUFFIXES },
    {
      kind: "entries",
      format: "json",
      path: `${opencodeConfigDir(context)}/${OPENCODE_CONFIG_FILE}`,
      pointer: OPENCODE_PLUGINS_POINTER,
      memberIn: "element"
    }
  ],
  bridgeSources: (context) => [
    {
      dir: opencodePluginsDir(context),
      extensions: OPENCODE_PLUGIN_SUFFIXES,
      events: Object.keys(opencodeHookDialect.events).toSorted()
    }
  ]
};
