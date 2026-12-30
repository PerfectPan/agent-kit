import { definedFields } from "@rivus/agent-kit-catalog/spi";
import * as z from "zod/mini";
import {
  baseEvent,
  finalizeTranscriptEvents,
  lenient,
  OUTPUT_KINDS,
  placeRequest,
  skipRecord,
  type ParsedTranscript,
  type SourcedRecord,
  type TranscriptEvent,
  type TranscriptEventBody,
  type TranscriptSession,
  type UnknownFormatGeneration,
  unknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { KIMI_ID } from "../facts.js";
import {
  kimiAppendMessageOf,
  kimiApplyCompactionOf,
  kimiCompactionSummaryText,
  kimiLoopEventOf,
  kimiProfileBindOf,
  kimiSubagentSpawnedOf,
  kimiTurnEndedOf,
  kimiTurnPromptOf,
  kimiContentText,
  kimiUsageOf
} from "../records.js";

// The wire's record stream becomes the kit's flat event list: appended messages become user events (the agent's own
// `<system-reminder>` injections carry `injected`, a blocked hook's result becomes a hook event), loop events become
// reasoning, assistant text, tool calls and results, and a finished step becomes the request of the model call that
// produced the step's output, with the usage the step reports. `context.apply_compaction` marks the point where the
// agent reset its context to the summary (older wire lines stay in the file but out of the model's context, so the
// post-pass shadows the lane's earlier events), and `subagent.spawned` names the subagent whose own wire is the lane.
// Times ride the records' `time` field; `inheritTimes` fills the gaps.

export interface KimiStep {
  ok: boolean;
  /** The bodies the record produced; empty for bookkeeping records the transcript never shows. */
  parts: readonly TranscriptEventBody[];
}

/** The bodies one record produces, with the `request` placed after its step's output in retain mode. */
type StepResult = { generation?: true } | { parts: readonly TranscriptEventBody[] };

function definedRequestFields(ts: number, requestId: string | undefined) {
  return requestId === undefined ? { ts } : { ts, requestId };
}

function placeKimiStepRequest(events: TranscriptEvent[], event: TranscriptEvent): void {
  // The request sits before the step's own output: past the previous request and the outputs it
  // already owns, so an earlier step's events stay its own.
  let anchor = 0;
  for (let index = events.length - 1; index >= 0; index--) {
    if (events[index]!.kind === "request") {
      anchor = index + 1;
      break;
    }
  }
  while (anchor < events.length && OUTPUT_KINDS.has(events[anchor]!.kind)) {
    anchor += 1;
  }
  placeRequest(events, anchor, event);
  // The skip moved `from` past this step's own outputs, so `placeRequest` stamped none of them; stamp
  // the output run the request closes, back to the previous request or the turn's start.
  if (event.requestId === undefined) {
    return;
  }
  const at = events.lastIndexOf(event);
  for (let index = at - 1; index >= 0 && OUTPUT_KINDS.has(events[index]!.kind); index--) {
    if (events[index]!.requestId === undefined) {
      events[index]!.requestId = event.requestId;
    }
  }
}

interface KimiRecordContext {
  readonly record: SourcedRecord;
  readonly retain: boolean;
  readonly skipped: ParsedTranscript["skipped"];
  readonly emitOne: (body: TranscriptEventBody) => { readonly parts: TranscriptEventBody[] };
}

function translateKimiAppendMessage(value: unknown, ctx: KimiRecordContext): StepResult {
  const appended = kimiAppendMessageOf(value);
  const message = appended?.message;
  if (message === undefined) {
    if (ctx.retain) {
      skipRecord(ctx.skipped, ctx.record, "invalid-message");
    }
    return { parts: [] };
  }
  const text = kimiContentText(message.content);
  if (message.origin?.kind === "hook_result") {
    // A hook's verdict rides an appended message; the kit models it as the hook event, not as model output.
    return ctx.emitOne({
      kind: "hook",
      payload: definedFields({
        type: "hook_result",
        event: message.origin.event,
        blocked: message.origin.blocked === true ? true : undefined
      })
    });
  }
  if (message.role === "user") {
    if (text === undefined && message.origin?.kind !== "injection") {
      return { parts: [] };
    }
    return ctx.emitOne({
      kind: "user",
      payload: definedFields({
        text,
        injected: message.origin?.kind === "injection" ? true : undefined
      })
    });
  }
  if (message.role === "assistant" && text !== undefined) {
    return ctx.emitOne({ kind: "assistant", payload: { text } });
  }
  return { parts: [] };
}

type KimiLoopEvent = NonNullable<ReturnType<typeof kimiLoopEventOf>>;

function translateKimiContentPart(
  part: KimiLoopEvent["part"],
  emitOne: (body: TranscriptEventBody) => { readonly parts: TranscriptEventBody[] }
): StepResult {
  if (part?.type === "think") {
    const think = part.think;
    return think === undefined || think === ""
      ? { parts: [] }
      : emitOne({ kind: "reasoning", payload: { text: think } });
  }
  const text = part?.type === "text" ? part.text : undefined;
  return text === undefined || text === "" ? { parts: [] } : emitOne({ kind: "assistant", payload: { text } });
}

function translateKimiStepEnd(
  loop: KimiLoopEvent,
  record: SourcedRecord,
  ts: number,
  retain: boolean,
  events: TranscriptEvent[],
  turnPrompts: ReadonlyMap<string, string>,
  model: string | undefined
): StepResult {
  const usage = kimiUsageOf(loop.usage ?? {});
  if (usage === undefined) {
    return { parts: [] };
  }
  // One model call, one id: the step's own uuid, with the turn's prompt id kept beside it in the payload.
  const promptId = loop.turnId === undefined ? undefined : turnPrompts.get(String(loop.turnId));
  const requestId = loop.uuid ?? promptId;
  const body: TranscriptEventBody = {
    kind: "request",
    payload: definedFields({
      model: loop.model || model || undefined,
      responseId: loop.messageId,
      finishReason: loop.finishReason,
      promptId: requestId !== undefined ? promptId : undefined,
      usage,
      granularity: "request" as const
    })
  };
  if (retain) {
    placeKimiStepRequest(events, baseEvent(record, body.kind, body.payload, definedRequestFields(ts, requestId)));
  }
  return { parts: [body] };
}

function translateKimiCompaction(value: unknown, ctx: KimiRecordContext): StepResult {
  const compaction = kimiApplyCompactionOf(value);
  if (compaction === undefined) {
    if (ctx.retain) {
      skipRecord(ctx.skipped, ctx.record, "invalid-compaction");
    }
    return { parts: [] };
  }
  const summary = kimiCompactionSummaryText(compaction.summary, compaction.contextSummary);
  return ctx.emitOne({
    kind: "compaction",
    payload: definedFields({
      preTokens: compaction.tokensBefore,
      postTokens: compaction.tokensAfter,
      summary
    })
  });
}

function translateKimiSubagentSpawned(
  value: unknown,
  record: SourcedRecord,
  ts: number,
  retain: boolean,
  events: TranscriptEvent[],
  skipped: ParsedTranscript["skipped"],
  spawns: Map<string, string>
): StepResult {
  const spawned = kimiSubagentSpawnedOf(value);
  if (spawned === undefined) {
    if (retain) {
      skipRecord(skipped, record, "invalid-spawned");
    }
    return { parts: [] };
  }
  const body: TranscriptEventBody = {
    kind: "system",
    payload: definedFields({
      type: "subagent",
      agentId: spawned.subagentId,
      name: spawned.subagentName,
      description: spawned.description,
      runInBackground: spawned.runInBackground === true ? true : undefined
    })
  };
  if (retain) {
    const event = baseEvent(record, body.kind, body.payload, { ts });
    spawns.set(spawned.subagentId, event.id);
    events.push(event);
  }
  return { parts: [body] };
}

function translateKimiLoopEvent(
  rawEvent: unknown,
  ctx: KimiRecordContext,
  ts: number,
  events: TranscriptEvent[],
  turnPrompts: ReadonlyMap<string, string>,
  model: string | undefined
): StepResult {
  const loop = kimiLoopEventOf(rawEvent);
  if (loop === undefined) {
    if (ctx.retain) {
      skipRecord(ctx.skipped, ctx.record, "invalid-loop-event");
    }
    return { parts: [] };
  }
  switch (loop.type) {
    case "content.part":
      return translateKimiContentPart(loop.part, ctx.emitOne);
    case "tool.call":
      return loop.toolCallId === undefined || loop.name === undefined
        ? { parts: [] }
        : ctx.emitOne({ kind: "tool_call", payload: { callId: loop.toolCallId, name: loop.name, args: loop.args } });
    case "tool.result":
      return loop.toolCallId === undefined
        ? { parts: [] }
        : ctx.emitOne({
            kind: "tool_result",
            payload: { callId: loop.toolCallId, output: loop.result?.output, isError: loop.result?.isError === true }
          });
    case "step.end":
      return translateKimiStepEnd(loop, ctx.record, ts, ctx.retain, events, turnPrompts, model);
    default:
      return { parts: [] };
  }
}

const KimiWireRecord = z.looseObject({
  type: z.string(),
  protocol_version: lenient(z.string()),
  event: z.optional(z.unknown()),
  tools: lenient(z.array(z.unknown())),
  model: lenient(z.string())
});

function createKimiTranslationInner({ retain }: { readonly retain: boolean }) {
  const events: TranscriptEvent[] = [];
  const skipped: ParsedTranscript["skipped"] = [];
  const turnPrompts = new Map<string, string>();
  /** The subagent a `subagent.spawned` record names, pointing at the system event that records the spawn. */
  const spawns = new Map<string, string>();
  let tools: unknown;
  let systemPrompt: string | undefined;
  let model: string | undefined;
  let generation: SourcedRecord | undefined;

  const translate = (record: SourcedRecord, ts: number): StepResult => {
    const value = record.value;
    const envelope = z.safeParse(KimiWireRecord, value).data;
    if (envelope === undefined) {
      if (retain) {
        skipRecord(skipped, record, "invalid-shape");
      }
      return { parts: [] };
    }
    const emitOne = (body: TranscriptEventBody): { readonly parts: TranscriptEventBody[] } => {
      if (retain) {
        events.push(baseEvent(record, body.kind, body.payload, { ts }));
      }
      return { parts: [body] };
    };
    switch (envelope.type) {
      case "metadata": {
        if (envelope.protocol_version === undefined || !envelope.protocol_version.startsWith("1.")) {
          generation = record;
          return { generation: true };
        }
        return { parts: [] };
      }
      case "turn.prompt": {
        const prompt = kimiTurnPromptOf(value);
        if (prompt === undefined) {
          if (retain) {
            skipRecord(skipped, record, "invalid-turn-prompt");
          }
          return { parts: [] };
        }
        turnPrompts.set(String(prompt.turnId), prompt.promptId);
        return { parts: [] };
      }
      case "usage.record": {
        if (envelope.model) {
          model = envelope.model;
        }
        return { parts: [] };
      }
      case "context.append_message":
        return translateKimiAppendMessage(value, { record, retain, skipped, emitOne });
      case "context.append_loop_event":
        return translateKimiLoopEvent(
          envelope.event,
          { record, retain, skipped, emitOne },
          ts,
          events,
          turnPrompts,
          model
        );
      case "context.apply_compaction":
        return translateKimiCompaction(value, { record, retain, skipped, emitOne });
      case "subagent.spawned":
        return translateKimiSubagentSpawned(value, record, ts, retain, events, skipped, spawns);
      case "turn.ended": {
        const ended = kimiTurnEndedOf(value);
        if (ended?.durationMs === undefined) {
          return { parts: [] };
        }
        return emitOne({ kind: "system", payload: { type: "turn_duration", durationMs: ended.durationMs } });
      }
      case "llm.tools_snapshot": {
        if (envelope.tools !== undefined) {
          tools = envelope.tools;
        }
        return { parts: [] };
      }
      case "profile.bind": {
        const profile = kimiProfileBindOf(value);
        if (profile?.systemPrompt === undefined) {
          return { parts: [] };
        }
        systemPrompt = profile.systemPrompt;
        return emitOne({ kind: "system", payload: { type: "prompt_snapshot", systemPrompt: profile.systemPrompt } });
      }
      default:
        return { parts: [] };
    }
  };

  return {
    events,
    skipped,
    step(record: SourcedRecord, ts: number): KimiStep {
      const result = translate(record, ts);
      if ("generation" in result || !("parts" in result)) {
        return { ok: false, parts: [] };
      }
      // A record that became no event is bookkeeping the transcript never shows; the skipped list accounts for it.
      if (retain && result.parts.length === 0) {
        skipRecord(skipped, record, "bookkeeping");
      }
      return { ok: true, parts: result.parts };
    },
    spawns: retain ? spawns : new Map<string, string>(),
    finish(session: TranscriptSession, agents: ParsedTranscript["agents"]): ParsedTranscript {
      finalizeTranscriptEvents(events);
      return {
        events,
        skipped,
        session: definedFields({
          ...session,
          tools: tools ?? session.tools,
          systemPrompt: systemPrompt ?? session.systemPrompt
        }),
        agents: agents.length > 0 ? agents : [{ id: KIMI_ID }]
      };
    },
    generationError(): UnknownFormatGeneration | undefined {
      return generation === undefined ? undefined : unknownFormatGeneration(KIMI_ID, generation);
    }
  };
}

interface KimiRetainedTranslation {
  /** This lane's events; `finish` finalizes them in place. */
  readonly events: TranscriptEvent[];
  readonly skipped: ParsedTranscript["skipped"];
  step(record: SourcedRecord, ts: number): KimiStep;
  finish(session: TranscriptSession, agents: ParsedTranscript["agents"]): ParsedTranscript;
  /** The subagent each `subagent.spawned` record names, pointing at its spawn event on this lane. */
  readonly spawns: ReadonlyMap<string, string>;
  generationError(): UnknownFormatGeneration | undefined;
}

export function createKimiTranslation(options: { readonly retain: true }): KimiRetainedTranslation;
export function createKimiTranslation(options: { readonly retain: false }): {
  step(record: SourcedRecord): KimiStep;
};
export function createKimiTranslation(options: {
  readonly retain: boolean;
}): KimiRetainedTranslation | { step(record: SourcedRecord): KimiStep } {
  const inner = createKimiTranslationInner(options);
  if (options.retain) {
    return inner;
  }
  return {
    step(record: SourcedRecord): KimiStep {
      return inner.step(record, 0);
    }
  };
}
