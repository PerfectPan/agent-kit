import type { CopyKey } from "../landing/index.ts";
import type { Capability, SupportRow } from "../landing/index.ts";
import { MY_AGENT, renderTaskSnippets, TURN_START } from "./snippet-code.ts";

export const TASK_ORDER = ["detect", "hooks", "sessions", "usage", "drive", "coordinate"] as const;

export type TaskKey = (typeof TASK_ORDER)[number];

export interface DemoSelection {
  readonly task: TaskKey;
  readonly agentId: string;
}

export interface Token {
  readonly text: string;
  readonly tone?: "k" | "s" | "num" | "c";
  readonly swap?: boolean;
}

interface DemoAgent {
  readonly id: string;
  readonly mine: boolean;
  readonly enabled: boolean;
  readonly pressed: boolean;
}

export interface OutputField {
  readonly key: string;
  readonly value: string;
}

export interface DemoView {
  readonly task: TaskKey;
  readonly file: string;
  readonly packageName: string;
  readonly code: readonly (readonly Token[])[];
  readonly output: readonly (readonly Token[])[];
  readonly fields: readonly OutputField[];
  readonly agents: readonly DemoAgent[];
}

interface TaskSpec {
  readonly key: TaskKey;
  readonly file: string;
  readonly packageName: string;
  readonly capability: Capability | null;
  readonly label: CopyKey;
}

const TASKS: readonly TaskSpec[] = [
  { key: "detect", file: "detect.ts", packageName: "@rivus/agent-kit", capability: "discovery", label: "taskDetect" },
  { key: "hooks", file: "hook.ts", packageName: "@rivus/agent-kit", capability: "hooks", label: "taskHooks" },
  {
    key: "sessions",
    file: "sessions.ts",
    packageName: "@rivus/agent-kit",
    capability: "sessions",
    label: "taskSessions"
  },
  { key: "usage", file: "usage.ts", packageName: "@rivus/agent-kit", capability: "usage", label: "taskUsage" },
  { key: "drive", file: "drive.ts", packageName: "@rivus/agent-kit", capability: "acp", label: "taskDrive" },
  {
    key: "coordinate",
    file: "coordinate.ts",
    packageName: "@rivus/agent-kit-collab",
    capability: null,
    label: "taskCoordinate"
  }
];

function taskSpec(task: TaskKey): TaskSpec {
  const spec = TASKS.find((item) => item.key === task);
  if (!spec) {
    throw new Error(`Unknown task ${task}`);
  }
  return spec;
}

export function taskLabel(task: TaskKey): CopyKey {
  return taskSpec(task).label;
}

function agentSupports(row: SupportRow, task: TaskKey): boolean {
  const capability = taskSpec(task).capability;
  if (capability === null) {
    return true;
  }
  return row[capability];
}

function isSelectable(agentId: string, task: TaskKey, rows: readonly SupportRow[]): boolean {
  if (agentId === MY_AGENT) {
    return true;
  }
  const row = rows.find((item) => item.id === agentId);
  return row !== undefined && agentSupports(row, task);
}

function fallbackAgent(task: TaskKey, rows: readonly SupportRow[]): string {
  return rows.find((row) => agentSupports(row, task))?.id ?? MY_AGENT;
}

export function initialSelection(rows: readonly SupportRow[]): DemoSelection {
  const task: TaskKey = "detect";
  return { task, agentId: fallbackAgent(task, rows) };
}

export function selectTask(selection: DemoSelection, task: TaskKey, rows: readonly SupportRow[]): DemoSelection {
  if (isSelectable(selection.agentId, task, rows)) {
    return { task, agentId: selection.agentId };
  }
  return { task, agentId: fallbackAgent(task, rows) };
}

/** Unsupported agents are ignored. The current agent stays. */
export function selectAgent(selection: DemoSelection, agentId: string, rows: readonly SupportRow[]): DemoSelection {
  if (!isSelectable(agentId, selection.task, rows)) {
    return selection;
  }
  return { task: selection.task, agentId };
}

/** @internal */
export function outputFields(task: TaskKey, agentId: string): readonly OutputField[] {
  switch (task) {
    case "detect":
      return [
        { key: "agent", value: agentId },
        { key: "status", value: "runnable" },
        { key: "auth", value: "logged-in" },
        { key: "version", value: "…" }
      ];
    case "hooks": {
      const native = TURN_START[agentId];
      if (native === undefined) {
        throw new Error(`No turn-start event for ${agentId}`);
      }
      return [
        { key: "agent", value: agentId },
        { key: "phase", value: "start" },
        { key: "scope", value: "turn" },
        { key: "nativeEvent", value: native }
      ];
    }
    case "sessions":
      return [
        { key: "agent", value: agentId },
        { key: "title", value: "Fix the failing date test" },
        { key: "path", value: "…" }
      ];
    case "usage":
      return [
        { key: "agent", value: agentId },
        { key: "granularity", value: agentId === "grok" ? "turn" : "request" },
        { key: "inputTokens", value: "18304" },
        { key: "cacheReadTokens", value: "16128" },
        { key: "outputTokens", value: "412" }
      ];
    case "drive":
      return [
        { key: "text-delta", value: "The README describes…" },
        { key: "event", value: "tool_call" },
        { key: "finish", value: "stop" }
      ];
    case "coordinate":
      return [
        { key: "worker A", value: `acquired task:42 · fencing token 7 · ${agentId}` },
        { key: "worker B", value: "LeaseHeld" }
      ];
    default: {
      const exhaustive: never = task;
      throw new Error(`Unknown task ${String(exhaustive)}`);
    }
  }
}

/** The most output fields any task shows. */
export const MAX_OUTPUT_FIELDS: number = Math.max(...TASK_ORDER.map((task) => outputFields(task, MY_AGENT).length));

const SWAP_FIELD_KEYS = new Set(["agent", "nativeEvent", "granularity", "worker A"]);

export function isSwapField(key: string): boolean {
  return SWAP_FIELD_KEYS.has(key);
}

export function changedFieldKeys(prev: readonly OutputField[], next: readonly OutputField[]): readonly string[] {
  const before = new Map(prev.map((field) => [field.key, field.value]));
  return next.filter((field) => before.get(field.key) !== field.value).map((field) => field.key);
}

export function changedLineIndexes(
  prev: readonly (readonly Token[])[],
  next: readonly (readonly Token[])[]
): readonly number[] {
  return next.flatMap((line, index) => {
    const earlier = prev[index];
    if (earlier === undefined) {
      return [index];
    }
    const before = earlier.map((token) => token.text).join("");
    const after = line.map((token) => token.text).join("");
    return before === after ? [] : [index];
  });
}

/** The most code lines any task shows; my-agent adds the provider line, so it is the longest variant. */
export const MAX_CODE_LINES: number = Math.max(
  ...TASK_ORDER.map((task) => renderTaskSnippets(task, MY_AGENT).code.length)
);

/** @internal */
export function plainText(lines: readonly (readonly Token[])[]): string {
  return lines.map((line) => line.map((token) => token.text).join("")).join("\n");
}

export function demoView(selection: DemoSelection, rows: readonly SupportRow[]): DemoView {
  const agentId = isSelectable(selection.agentId, selection.task, rows)
    ? selection.agentId
    : fallbackAgent(selection.task, rows);
  const spec = taskSpec(selection.task);
  const rendered = renderTaskSnippets(selection.task, agentId);
  const agents: DemoAgent[] = [
    ...rows.map((row) => ({
      id: row.id,
      mine: false,
      enabled: agentSupports(row, selection.task),
      pressed: row.id === agentId
    })),
    { id: MY_AGENT, mine: true, enabled: true, pressed: agentId === MY_AGENT }
  ];
  return {
    task: selection.task,
    file: spec.file,
    packageName: spec.packageName,
    code: rendered.code,
    output: rendered.output,
    fields: outputFields(selection.task, agentId),
    agents
  };
}

/** Next supported Agent on this task, then the next task's first supported Agent. */
export function nextAutoplayStep(selection: DemoSelection, rows: readonly SupportRow[]): DemoSelection {
  const enabled = demoView(selection, rows).agents.filter((agent) => agent.enabled);
  const index = enabled.findIndex((agent) => agent.id === selection.agentId);
  const nextAgent = enabled[index + 1];
  if (nextAgent !== undefined) {
    return { task: selection.task, agentId: nextAgent.id };
  }
  const taskIndex = TASK_ORDER.indexOf(selection.task);
  const task = TASK_ORDER[(taskIndex + 1) % TASK_ORDER.length] ?? TASK_ORDER[0];
  const first = demoView({ task, agentId: MY_AGENT }, rows).agents.find((agent) => agent.enabled);
  return { task, agentId: first?.id ?? MY_AGENT };
}

export function isBlockedOutput(output: DemoView["output"]): boolean {
  return plainText(output).includes("LeaseHeld");
}
