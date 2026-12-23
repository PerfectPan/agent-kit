import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  baseEvent,
  finalizeTranscriptEvents,
  lineId,
  skipRecord,
  type Capability,
  type Lane,
  type ParsedTranscript,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody,
  type TranscriptSession,
  type UnknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { COPILOT_ID } from "../facts.js";
import {
  copilotContentOf,
  copilotRecordOf,
  copilotRecordTime,
  copilotResumeCwdOf,
  copilotSessionStartOf,
  copilotSubagentStartOf,
  isSupportedCopilotVersion
} from "../records.js";
import { COPILOT_CAPABILITIES } from "./capabilities.js";
import {
  emitCopilotCompaction,
  emitCopilotHookOrSystem,
  emitCopilotMessageOrTool,
  type PendingCopilotHook
} from "./parts.js";

interface CopilotStepPart {
  readonly body: TranscriptEventBody;
  readonly mainLane: boolean;
}

type CopilotStep =
  | { readonly ok: true; readonly parts: readonly CopilotStepPart[] }
  | { readonly ok: false; readonly error: UnknownFormatGeneration };

interface CopilotTranslation {
  step(record: SourcedRecord, hasPreviousSegment?: boolean): CopilotStep;
  readonly subagentCount: number;
  readonly capabilities: readonly Capability[];
  finish(fallbackSessionId: string): ParsedTranscript;
}

interface SessionStartUpdate {
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly startedAt?: number;
}

function readCopilotSessionStart(
  envelope: NonNullable<ReturnType<typeof copilotRecordOf>>,
  record: SourcedRecord,
  ts: number
):
  | { readonly ok: true; readonly update: SessionStartUpdate }
  | { readonly ok: false; readonly error: UnknownFormatGeneration } {
  const start = copilotSessionStartOf(envelope);
  if (!isSupportedCopilotVersion(start?.version)) {
    return {
      ok: false,
      error: {
        _tag: "UnknownFormatGeneration",
        agent: COPILOT_ID,
        file: record.file,
        line: record.line
      }
    };
  }
  return {
    ok: true,
    update: definedFields({
      sessionId: start?.sessionId !== undefined && start.sessionId !== "" ? start.sessionId : undefined,
      cwd: start?.cwd !== undefined && start.cwd !== "" ? start.cwd : undefined,
      startedAt: ts > 0 ? ts : undefined
    })
  };
}

function resolveCopilotLaneId(agentId: string | undefined): string | undefined {
  return agentId !== undefined && agentId !== "" && agentId !== COPILOT_ID ? agentId : undefined;
}

function isJournalReplay(
  envelope: NonNullable<ReturnType<typeof copilotRecordOf>>,
  hasPreviousSegment: boolean,
  seenIds: ReadonlySet<string>
): boolean {
  return (
    (hasPreviousSegment && envelope.checkpoint === true) || (envelope.id !== undefined && seenIds.has(envelope.id))
  );
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== "" ? value : undefined;
}

function recordSubagentStart(
  envelope: NonNullable<ReturnType<typeof copilotRecordOf>>,
  laneId: string | undefined,
  toolCallEvents: ReadonlyMap<string, string>,
  ensureSubagentLane: (agentId: string, parentId?: string, spawnEventId?: string, title?: string) => void
): void {
  if (laneId === undefined) {
    return;
  }
  const start = copilotSubagentStartOf(envelope);
  const spawnEventId = start?.callId === undefined ? undefined : toolCallEvents.get(start.callId);
  ensureSubagentLane(laneId, start?.parentId, spawnEventId, start?.title);
}

export function createCopilotTranslation({ retain }: { readonly retain: boolean }): CopilotTranslation {
  const events: TranscriptEvent[] = [];
  const skipped: ParsedTranscript["skipped"] = [];
  const subagentLanes = new Map<string, Lane>();
  const toolCallEvents = new Map<string, string>();
  const pendingHooks = new Map<string, PendingCopilotHook>();
  const seenIds = new Set<string>();
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let startedAt: number | undefined;
  let hasSystemPrompt = false;

  const ensureSubagentLane = (agentId: string, parentId?: string, spawnEventId?: string, title?: string): void => {
    const resolvedParent = parentId !== undefined && parentId !== "" && parentId !== agentId ? parentId : undefined;
    const existing = subagentLanes.get(agentId);
    if (existing !== undefined) {
      if (retain && (resolvedParent !== undefined || spawnEventId !== undefined || title !== undefined)) {
        subagentLanes.set(
          agentId,
          definedFields({
            id: agentId,
            parentId: resolvedParent ?? existing.parentId ?? COPILOT_ID,
            spawnEventId: spawnEventId ?? existing.spawnEventId,
            title: title ?? existing.title
          })
        );
      }
      return;
    }
    subagentLanes.set(
      agentId,
      definedFields({
        id: agentId,
        parentId: resolvedParent ?? COPILOT_ID,
        spawnEventId,
        title
      })
    );
  };

  return {
    get subagentCount(): number {
      return subagentLanes.size;
    },

    get capabilities(): readonly Capability[] {
      return hasSystemPrompt ? COPILOT_CAPABILITIES : COPILOT_CAPABILITIES.filter((c) => c !== "systemPrompt");
    },

    step(record: SourcedRecord, hasPreviousSegment = false): CopilotStep {
      const envelope = copilotRecordOf(record.value);
      if (envelope === undefined) {
        if (retain) {
          skipRecord(skipped, record, "invalid-shape");
        }
        return { ok: true, parts: [] };
      }

      // Skip checkpoint replays or duplicate record ids carried over from a rotated journal segment.
      if (isJournalReplay(envelope, hasPreviousSegment, seenIds)) {
        if (retain) {
          skipRecord(skipped, record, "journal-replay");
        }
        return { ok: true, parts: [] };
      }
      if (envelope.id !== undefined) {
        seenIds.add(envelope.id);
      }

      const ts = copilotRecordTime(envelope) ?? 0;
      const laneId = resolveCopilotLaneId(envelope.agentId);
      if (laneId !== undefined) {
        ensureSubagentLane(laneId);
      }
      const mainLane = laneId === undefined;
      const parts: CopilotStepPart[] = [];
      let partIndex = 0;

      const emit = (body: TranscriptEventBody, requestId?: string): TranscriptEvent | undefined => {
        parts.push({ body, mainLane });
        const id = lineId(record, partIndex++);
        if (!retain) {
          return undefined;
        }
        const event = baseEvent(record, body.kind, body.payload, definedFields({ id, ts, requestId, agentId: laneId }));
        events.push(event);
        return event;
      };

      let emitted = false;
      switch (envelope.type) {
        case "session.start": {
          const started = readCopilotSessionStart(envelope, record, ts);
          if (!started.ok) {
            return started;
          }
          sessionId = started.update.sessionId ?? sessionId;
          cwd = started.update.cwd ?? cwd;
          startedAt ??= started.update.startedAt;
          break;
        }
        case "session.resume": {
          cwd = nonEmpty(copilotResumeCwdOf(envelope)) ?? cwd;
          break;
        }
        case "system.message": {
          const content = nonEmpty(copilotContentOf(envelope));
          if (content !== undefined) {
            hasSystemPrompt = true;
            emit({ kind: "system", payload: { type: "prompt_snapshot", systemPrompt: content } });
            emitted = true;
          }
          break;
        }
        case "user.message":
        case "assistant.message":
        case "tool.execution_start":
        case "tool.execution_complete":
          emitted = emitCopilotMessageOrTool(envelope, retain, toolCallEvents, emit);
          break;
        case "session.compaction_complete":
          emitted = emitCopilotCompaction(envelope, events, emit);
          break;
        case "subagent.started": {
          recordSubagentStart(envelope, laneId, toolCallEvents, ensureSubagentLane);
          break;
        }
        default:
          emitted = emitCopilotHookOrSystem(envelope, ts, pendingHooks, emit);
          break;
      }

      if (!emitted && retain) {
        skipRecord(skipped, record, envelope.type);
      }

      return { ok: true, parts };
    },

    finish(fallbackSessionId: string): ParsedTranscript {
      finalizeTranscriptEvents(events);
      const session: TranscriptSession = definedFields({
        id: sessionId ?? fallbackSessionId,
        cwd,
        startedAt
      });
      return {
        session,
        agents: [{ id: COPILOT_ID }, ...subagentLanes.values()],
        events,
        skipped
      };
    }
  };
}
