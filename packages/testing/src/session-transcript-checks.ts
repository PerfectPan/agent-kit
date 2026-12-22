import { type Result, definedFields } from "@rivus/agent-kit-catalog/public";
import {
  CAPABILITIES,
  type Capability,
  foldTranscript,
  laneOf,
  latestSnapshot,
  mainAgentId,
  readLines,
  readOriginal,
  type SessionAdapter,
  type SessionPlatform,
  type SessionPromptsOptions,
  type SessionRef,
  sessionPrompts,
  sessionRequestUsage,
  snapshotHasSystemPrompt,
  snapshotHasTools,
  summarizeSession,
  type Transcript
} from "@rivus/agent-kit-sessions/public";
import { isEqual, isPlainObject } from "es-toolkit";

import {
  check,
  type ConformanceCheck,
  type ConformanceSession,
  type SessionAdapterFixtures
} from "./session-adapter-conformance.js";
import { verifyIncrementalEquivalence } from "./session-incremental-checks.js";

/** Capabilities a transcript lists exactly when its own files hold that content. */
const PRESENCE_CAPABILITIES: readonly Capability[] = ["systemPrompt", "toolSchemas"];

export function okValue<T>(result: Result<T, { readonly _tag: string }>, what: string): T {
  if (!result.ok) {
    throw new Error(`${what} failed: ${result.error._tag}`);
  }
  return result.value;
}

function capabilitySeen(transcript: Transcript, capability: Capability): boolean {
  const { events } = transcript;
  const finite = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
  switch (capability) {
    case "requests":
      return events.some((event) => event.kind === "request");
    case "usage":
      return events.some((event) => event.kind === "request" && isPlainObject(event.payload.usage));
    case "durations":
      return events.some(
        (event) =>
          (event.kind === "request" || (event.kind === "system" && event.payload.type === "turn_duration")) &&
          finite(event.payload.durationMs)
      );
    case "reasoning":
      return events.some((event) => event.kind === "reasoning");
    case "compaction":
      return events.some((event) => event.kind === "compaction");
    case "compactionTokens":
      return events.some(
        (event) => event.kind === "compaction" && (finite(event.payload.preTokens) || finite(event.payload.postTokens))
      );
    case "subagents":
      return transcript.agents.some((lane) => lane.parentId !== undefined);
    case "systemPrompt":
      return (
        Boolean(transcript.session.systemPrompt) ||
        transcript.agents.some((lane) => Boolean(lane.systemPrompt)) ||
        latestSnapshot(events, snapshotHasSystemPrompt) !== undefined
      );
    case "toolSchemas":
      return transcript.session.tools !== undefined || latestSnapshot(events, snapshotHasTools) !== undefined;
    case "hooks":
      return events.some((event) => event.kind === "hook");
    default:
      return false;
  }
}

function verifyTranscriptReferences(transcript: Transcript, session: ConformanceSession): void {
  const events = new Map(transcript.events.map((event) => [event.id, event]));
  const lanes = new Map(transcript.agents.map((lane) => [lane.id, lane]));
  const rootId = mainAgentId(transcript);
  const requests = new Set(transcript.events.flatMap((event) => (event.kind === "request" ? [event.requestId] : [])));
  const roots = transcript.agents.filter((lane) => lane.parentId === undefined);
  check(roots.length === 1, `${session.path}: ${roots.length} root lanes`);
  for (const lane of transcript.agents) {
    const seen = new Set<string>();
    for (let at: string | undefined = lane.id; at !== undefined; at = lanes.get(at)?.parentId) {
      check(lanes.has(at), `lane ${lane.id}: parent ${at} is not a lane`);
      check(!seen.has(at), `lane ${lane.id}: parent cycle`);
      seen.add(at);
    }
    if (lane.spawnEventId !== undefined) {
      const spawn = events.get(lane.spawnEventId);
      const kind = spawn?.kind;
      check(
        spawn !== undefined &&
          lane.parentId !== undefined &&
          laneOf(spawn, rootId) === lane.parentId &&
          (kind === "tool_call" || kind === "system"),
        `lane ${lane.id}: spawn event is not a tool_call or system event on the parent lane`
      );
    }
  }
  for (const event of transcript.events) {
    check(event.agentId === undefined || lanes.has(event.agentId), `${event.id}: lane ${event.agentId} is missing`);
    check(
      event.parentId === undefined || events.has(event.parentId),
      `${event.id}: parent ${event.parentId} is missing`
    );
    check(
      event.requestId === undefined || requests.has(event.requestId),
      `${event.id}: request ${event.requestId} is missing`
    );
  }
}

function verifyTranscriptCapabilities(
  adapter: SessionAdapter,
  eachTranscript: (test: (transcript: Transcript, session: ConformanceSession) => void | Promise<void>) => Promise<void>
): Promise<void> {
  const declared = new Set(adapter.capabilities);
  const claimed = new Set<Capability>();
  return eachTranscript((transcript, session) => {
    const listed = new Set(transcript.capabilities);
    for (const capability of listed) {
      check(declared.has(capability), `${session.path} lists undeclared ${capability}`);
    }
    for (const capability of session.capabilities) {
      claimed.add(capability);
      check(listed.has(capability), `${session.path} does not list ${capability}`);
      check(capabilitySeen(transcript, capability), `${session.path} lists ${capability} but shows none`);
    }
    for (const capability of CAPABILITIES) {
      if (!listed.has(capability)) {
        check(!capabilitySeen(transcript, capability), `${session.path} shows unlisted ${capability}`);
      }
    }
    for (const capability of PRESENCE_CAPABILITIES) {
      check(
        listed.has(capability) === capabilitySeen(transcript, capability),
        `${session.path} lists ${capability} without its content, or the reverse`
      );
    }
  }).then(() => {
    for (const capability of adapter.capabilities) {
      check(claimed.has(capability), `no fixture session demonstrates ${capability}`);
    }
  });
}

async function verifyRecordAccounting(
  platform: SessionPlatform,
  transcript: Transcript,
  session: ConformanceSession
): Promise<void> {
  const covered = new Set<string>();
  for (const event of transcript.events) {
    covered.add(`${event.source.file}\0${event.source.line}`);
  }
  for (const skip of transcript.skipped) {
    check(skip.reason.length > 0, `${skip.source.file}:${skip.source.line}: skipped without a reason`);
    covered.add(`${skip.source.file}\0${skip.source.line}`);
  }
  if (session.recordKeys !== undefined) {
    for (const key of session.recordKeys) {
      check(covered.has(key), `${key.replace("\0", ":")} is neither an event nor skipped`);
    }
    return;
  }
  let records = 0;
  for (const file of session.files ?? [session.path]) {
    for await (const line of readLines(platform, file)) {
      if (line.text.trim()) {
        records += 1;
        check(covered.has(`${file}\0${line.lineNumber}`), `${file}:${line.lineNumber} is neither an event nor skipped`);
      }
    }
  }
  check(records === session.records, `${session.path}: ${records} records, expected ${session.records}`);
}

export function transcriptConformanceChecks(
  adapter: SessionAdapter,
  fixtures: SessionAdapterFixtures,
  refOf: (session: ConformanceSession) => SessionRef
): ConformanceCheck[] {
  const { platform } = fixtures;
  const load = async (session: ConformanceSession): Promise<Transcript> =>
    okValue(await adapter.load(platform, refOf(session)), `load ${session.path}`);
  const eachTranscript = async (
    test: (transcript: Transcript, session: ConformanceSession) => void | Promise<void>
  ) => {
    for (const session of fixtures.sessions) {
      await test(await load(session), session);
    }
  };
  const summarizeOne = async (
    session: ConformanceSession,
    prompts?: SessionPromptsOptions,
    requestUsage?: boolean
  ): Promise<unknown> =>
    okValue(
      await summarizeSession(
        platform,
        refOf(session),
        definedFields({
          providers: { sessions: { [adapter.agent]: adapter }, identity: {} },
          prompts,
          requestUsage
        })
      ),
      `summarize ${session.path}`
    );

  return [
    {
      name: "loads the same event ids in the same order",
      run: () =>
        eachTranscript(async (first, session) => {
          const second = await load(session);
          check(
            isEqual(
              second.events.map((event) => event.id),
              first.events.map((event) => event.id)
            ),
            `${session.path}: event ids differ between loads`
          );
          check(first.agent === adapter.agent, `${session.path}: transcript names agent ${first.agent}`);
        })
    },
    {
      name: "accounts for every input record",
      run: () => eachTranscript((transcript, session) => verifyRecordAccounting(platform, transcript, session))
    },
    {
      name: "event ids are unique",
      run: () =>
        eachTranscript((transcript, session) => {
          const ids = transcript.events.map((event) => event.id);
          check(new Set(ids).size === ids.length, `${session.path}: duplicate event ids`);
        })
    },
    {
      name: "seq matches the event index",
      run: () =>
        eachTranscript((transcript) => {
          transcript.events.forEach((event, index) => {
            check(event.seq === index, `${event.id}: seq ${event.seq} at index ${index}`);
          });
        })
    },
    {
      name: "keeps file order for the events of each source file",
      run: () =>
        // A request event is exempt: an agent that logs usage after the call places it before the call's first
        // output, ahead of its own record.
        eachTranscript((transcript) => {
          const last = new Map<string, number>();
          for (const event of transcript.events) {
            if (event.kind === "request") {
              continue;
            }
            const previous = last.get(event.source.file) ?? -1;
            check(event.source.offset >= previous, `${event.id} at offset ${event.source.offset} after ${previous}`);
            last.set(event.source.file, event.source.offset);
          }
        })
    },
    {
      name: "pairs tool results or flags them orphan",
      run: () =>
        eachTranscript((transcript) => {
          const seen = new Set<string>();
          for (const event of transcript.events) {
            const callId = typeof event.payload.callId === "string" ? event.payload.callId : undefined;
            const key = `${event.agentId ?? ""}\0${callId ?? ""}`;
            if (event.kind === "tool_call" && callId) {
              seen.add(key);
            } else if (event.kind === "tool_result") {
              const matched = callId !== undefined && seen.has(key);
              check(
                matched !== (event.payload.orphan === true),
                `${event.id}: orphan flag is ${!matched ? "missing" : "wrong"}`
              );
            }
          }
        })
    },
    {
      name: "points shadowedBy at a later compaction on the same lane",
      run: () =>
        eachTranscript((transcript, session) => {
          if (session.capabilities.includes("compaction") && session.compactionShadowing !== false) {
            check(
              transcript.events.some((event) => event.shadowedBy !== undefined),
              `${session.path} demonstrates compaction, but no event is shadowed`
            );
          }
          const byId = new Map(transcript.events.map((event) => [event.id, event]));
          for (const event of transcript.events) {
            if (event.shadowedBy === undefined) {
              continue;
            }
            const compaction = byId.get(event.shadowedBy);
            check(compaction?.kind === "compaction", `${event.id}: shadowedBy ${event.shadowedBy} is not a compaction`);
            check(compaction.seq > event.seq, `${event.id}: shadowed by an earlier compaction`);
            check((compaction.agentId ?? "") === (event.agentId ?? ""), `${event.id}: shadowed from another lane`);
          }
        })
    },
    {
      name: "resolves every reference between events and lanes",
      run: () => eachTranscript((transcript, session) => verifyTranscriptReferences(transcript, session))
    },
    {
      name: "reads each source pointer back to original",
      run: () =>
        eachTranscript(async (transcript) => {
          for (const event of transcript.events) {
            const original = okValue(await readOriginal(platform, event.source), `readOriginal ${event.id}`);
            check(isEqual(original, event.original), `${event.id}: the record at its source pointer differs`);
          }
        })
    },
    {
      name: "shows each claimed capability and no undeclared one",
      run: () => verifyTranscriptCapabilities(adapter, eachTranscript)
    },
    {
      name: "summarizes like foldTranscript(load())",
      run: () =>
        eachTranscript(async (transcript, session) => {
          const summary = await summarizeOne(session);
          check(
            isEqual(summary, foldTranscript(transcript)),
            `${session.path}: summary differs from the folded transcript`
          );
        })
    },
    {
      name: "collects the main lane's prompts like the kit's prompt rule",
      run: () => {
        const generous: SessionPromptsOptions = { limit: Number.MAX_SAFE_INTEGER, maxChars: Number.MAX_SAFE_INTEGER };
        const capped: SessionPromptsOptions = { limit: 1, maxChars: 8 };
        return eachTranscript(async (transcript, session) => {
          for (const prompts of [generous, capped]) {
            check(
              isEqual(await summarizeOne(session, prompts), {
                ...foldTranscript(transcript),
                prompts: sessionPrompts(transcript, prompts)
              }),
              `${session.path}: prompts under ${JSON.stringify(prompts)} differ from the kit's prompt rule`
            );
          }
          const plain = await summarizeOne(session);
          check(!("prompts" in (plain as object)), `${session.path}: prompts are present without the option`);
        });
      }
    },
    {
      name: "returns each request's billed fields like the loaded transcript",
      run: () =>
        eachTranscript(async (transcript, session) => {
          check(
            isEqual(await summarizeOne(session, undefined, true), {
              ...foldTranscript(transcript),
              requestUsage: sessionRequestUsage(transcript)
            }),
            `${session.path}: requestUsage differs from the requests of the loaded transcript`
          );
          const plain = await summarizeOne(session);
          check(!("requestUsage" in (plain as object)), `${session.path}: requestUsage is present without the option`);
        })
    },
    {
      name: "loads incrementally like load() across initial read, steady refresh, and growing prefixes",
      run: () =>
        eachTranscript((transcript, session) =>
          verifyIncrementalEquivalence(adapter, platform, transcript, session, refOf(session))
        )
    }
  ];
}
