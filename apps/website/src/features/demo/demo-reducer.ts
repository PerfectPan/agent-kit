import {
  changedFieldKeys,
  changedLineIndexes,
  demoView,
  initialSelection,
  isBlockedOutput,
  nextAutoplayStep,
  selectAgent,
  selectTask,
  type DemoSelection,
  type DemoView,
  type TaskKey
} from "./snippets.ts";
import type { SupportRow } from "../landing/index.ts";
import type { TimedEvent } from "../../hooks/use-timed-events.ts";

type Phase = "idle" | "working" | "blocked";

export interface DemoState {
  readonly selection: DemoSelection;
  readonly raw: boolean;
  readonly hopNonce: number;
  readonly phase: Phase;
  readonly shown: number;
  readonly flashNonce: number;
  readonly flashFields: ReadonlySet<string>;
  readonly flashCode: ReadonlySet<number>;
  readonly flashOutput: ReadonlySet<number>;
  readonly previousView: DemoView;
}

export type DemoAction =
  | { readonly type: "task"; readonly task: TaskKey; readonly rows: readonly SupportRow[]; readonly motion: boolean }
  | { readonly type: "agent"; readonly agentId: string; readonly rows: readonly SupportRow[]; readonly motion: boolean }
  | { readonly type: "autoplay"; readonly rows: readonly SupportRow[]; readonly motion: boolean }
  | { readonly type: "raw"; readonly value: boolean }
  | { readonly type: "clear-flash" }
  | { readonly type: "show"; readonly count: number }
  | { readonly type: "phase"; readonly phase: Phase };

export function initialDemoState(rows: readonly SupportRow[]): DemoState {
  const selection = initialSelection(rows);
  const view = demoView(selection, rows);
  return {
    selection,
    raw: false,
    hopNonce: 0,
    phase: "idle",
    shown: view.output.length,
    flashNonce: 0,
    flashFields: new Set(),
    flashCode: new Set(),
    flashOutput: new Set(),
    previousView: view
  };
}

/**
 * Applies a selection change and its flash diff in one synchronous reducer step so the browser never paints a
 * half-transitioned frame before the effect runs.
 */
function applySelection(
  state: DemoState,
  selection: DemoSelection,
  rows: readonly SupportRow[],
  motion: boolean,
  userAction: boolean
): DemoState {
  if (selection === state.selection) {
    return state;
  }
  const view = demoView(selection, rows);
  return {
    ...state,
    selection,
    hopNonce: userAction ? state.hopNonce + 1 : state.hopNonce,
    flashFields: new Set(changedFieldKeys(state.previousView.fields, view.fields)),
    flashCode: new Set(changedLineIndexes(state.previousView.code, view.code)),
    flashOutput: new Set(changedLineIndexes(state.previousView.output, view.output)),
    flashNonce: state.flashNonce + 1,
    previousView: view,
    shown: motion ? 0 : view.output.length,
    phase: motion ? "working" : "idle"
  };
}

export function demoReducer(state: DemoState, action: DemoAction): DemoState {
  switch (action.type) {
    case "task":
      return applySelection(
        state,
        selectTask(state.selection, action.task, action.rows),
        action.rows,
        action.motion,
        true
      );
    case "agent":
      return applySelection(
        state,
        selectAgent(state.selection, action.agentId, action.rows),
        action.rows,
        action.motion,
        true
      );
    case "autoplay":
      return applySelection(state, nextAutoplayStep(state.selection, action.rows), action.rows, action.motion, false);
    case "raw":
      return { ...state, raw: action.value };
    case "clear-flash":
      return { ...state, flashFields: new Set(), flashCode: new Set(), flashOutput: new Set() };
    case "show":
      return { ...state, shown: action.count };
    case "phase":
      return { ...state, phase: action.phase };
  }
}

/**
 * Follow-up timings after a selection changes: clear flashes once the 480ms swap-in finishes (never mid-animation),
 * reveal raw output lines, and settle the mascot phase.
 */
export function demoSequence(view: DemoView, motion: boolean): readonly TimedEvent<DemoAction>[] {
  const events: TimedEvent<DemoAction>[] = [{ delay: 520, event: { type: "clear-flash" } }];
  if (motion) {
    view.output.forEach((_, index) =>
      events.push({ delay: 50 * (index + 1), event: { type: "show", count: index + 1 } })
    );
    const blocked = isBlockedOutput(view.output);
    events.push({ delay: 1200, event: { type: "phase", phase: blocked ? "blocked" : "idle" } });
    if (blocked) {
      events.push({ delay: 2100, event: { type: "phase", phase: "idle" } });
    }
  }
  return events;
}
