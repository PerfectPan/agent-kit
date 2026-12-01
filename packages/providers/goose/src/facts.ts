import type { HomeContext, HomeRule } from "@rivus/agent-kit-catalog/spi";

export const GOOSE_ID = "goose";
export const GOOSE_DISPLAY_NAME = "Goose";
/** @public */
export const GOOSE_PATH_ROOT = "GOOSE_PATH_ROOT";
export const GOOSE_DATABASE = "sessions.db";
export const GOOSE_SESSIONS_DIR = "sessions";
export const GOOSE_PLUGIN_HOOKS = "hooks/hooks.json";

function windows(context: HomeContext): boolean {
  return context.os === "win32" || (context.os === undefined && /^[A-Za-z]:[/\\]/.test(context.home));
}

function absolute(path: string | undefined, context: HomeContext): path is string {
  return path !== undefined && (windows(context) ? /^(?:[A-Za-z]:[/\\]|[/\\]{2})/.test(path) : path.startsWith("/"));
}

function join(base: string, ...parts: string[]): string {
  return `${base.replace(/[/\\]+$/, "")}/${parts.join("/")}`;
}

/** Why: upstream ignores relative overrides and does not trim or expand them. */
function goosePathRoot(context: HomeContext): string | undefined {
  const root = context.env[GOOSE_PATH_ROOT];
  return absolute(root, context) ? root : undefined;
}

function dataHome(context: HomeContext): {
  path: string;
  source: { kind: "env"; variable: string } | { kind: "default" };
} {
  const root = goosePathRoot(context);
  if (root !== undefined) {
    return { path: join(root, "data"), source: { kind: "env", variable: GOOSE_PATH_ROOT } };
  }
  if (windows(context)) {
    const appData = context.env.APPDATA;
    return {
      path: join(appData || join(context.home, "AppData", "Roaming"), "Block", GOOSE_ID, "data"),
      source: appData ? { kind: "env", variable: "APPDATA" } : { kind: "default" }
    };
  }
  const xdg = context.env.XDG_DATA_HOME;
  return absolute(xdg, context)
    ? { path: join(xdg, GOOSE_ID), source: { kind: "env", variable: "XDG_DATA_HOME" } }
    : { path: join(context.home, ".local", "share", GOOSE_ID), source: { kind: "default" } };
}

export const GOOSE_HOME: HomeRule = { defaultPath: [".local", "share", GOOSE_ID], resolve: dataHome };

export function goosePluginsDir(context: HomeContext): string {
  return join(goosePathRoot(context) ?? context.home, ".agents", "plugins");
}

/** @public */
export const agentMarkers: readonly string[] = [GOOSE_ID, GOOSE_PATH_ROOT];
