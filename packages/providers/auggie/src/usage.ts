import { definedFields, err, ok } from "@rivus/agent-kit-catalog/spi";
import {
  belowRoot,
  decodeJsonlUsage,
  edgeRecords,
  fileSources,
  readEdgesResult,
  sourceOf,
  timeOf,
  unknownFormatGeneration,
  type UsageDecoder,
  type UsageLineDecoder
} from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";
import { AUGGIE_HOME, AUGGIE_ID } from "./facts.js";
import { AUGGIE_SESSION_FILES, auggieRoots } from "./layout.js";
import { readAuggieSession } from "./records/read.js";
import { entryOf, headerOf, usageOf } from "./records.js";

const State = z.object({ sessionId: z.string(), lastTime: z.number() });

function usageLines(inherited: ReadonlySet<string>, saved: unknown): UsageLineDecoder {
  let state = z.safeParse(State, saved).data;
  return {
    push(record) {
      const header = headerOf(record.value);
      if (header !== undefined) {
        if (header.version !== 3) {
          return err(unknownFormatGeneration(AUGGIE_ID, record));
        }
        state = { sessionId: header.id, lastTime: timeOf(header.timestamp) ?? 1 };
        return ok([]);
      }
      if (state === undefined) {
        return err(unknownFormatGeneration(AUGGIE_ID, record));
      }
      const entry = entryOf(record.value);
      if (entry === undefined) {
        return ok([]);
      }
      const timestamp = timeOf(entry.timestamp) ?? timeOf(entry.message?.timestamp) ?? state.lastTime;
      state.lastTime = timestamp;
      if (inherited.has(entry.id)) {
        return ok([]);
      }
      const usage = usageOf(entry);
      if (usage === undefined) {
        return ok([]);
      }
      const message = entry.message;
      const cost = message?.usage?.cost?.total;
      return ok([
        definedFields({
          agent: AUGGIE_ID,
          sessionId: state.sessionId,
          granularity: entry.type === "custom" ? ("session" as const) : ("request" as const),
          requestId: message?.requestId ?? `${state.sessionId}:${entry.id}`,
          timestamp,
          model: message?.model,
          provider: message?.provider,
          usage,
          costUsd: cost,
          costSource: cost === undefined ? undefined : ("agent" as const),
          source: sourceOf(record)
        })
      ]);
    },
    end: () => [],
    save: () => (state === undefined ? undefined : { ...state })
  };
}

export const auggieUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: AUGGIE_ID,
  home: AUGGIE_HOME,
  usageKey: (record) => record.requestId,
  sources: (platform, home, options = {}) =>
    fileSources(platform, AUGGIE_ID, auggieRoots(home), AUGGIE_SESSION_FILES, { ...options, identify: belowRoot }),
  decode(platform, target, options) {
    const inherited = new Set<string>();
    return decodeJsonlUsage(
      platform,
      target,
      {
        agent: AUGGIE_ID,
        async file(io, file, signal) {
          const edges = await readEdgesResult(io, file.path, signal);
          if (!edges.ok) {
            return edges;
          }
          if (edges.value === undefined) {
            return err({ _tag: "SessionNotFound", path: file.path });
          }
          const header = headerOf(edgeRecords(edges.value)[0]);
          if (header?.version !== 3) {
            return err(unknownFormatGeneration(AUGGIE_ID, { file: file.path, offset: 0, length: 0, line: 1 }));
          }
          if (header.parentSession !== undefined) {
            const parentPath = io.os === "win32" ? header.parentSession.replaceAll("\\", "/") : header.parentSession;
            // Why: fork history keeps entry IDs. Comparing the parent avoids clock-based suppression of new work.
            const parent = await readAuggieSession(io, parentPath, definedFields({ signal }));
            if (!parent.ok) {
              return parent;
            }
            for (const record of parent.value.records) {
              const entry = entryOf(record.value);
              if (entry !== undefined) {
                inherited.add(entry.id);
              }
            }
          }
          return ok({ path: file.path, sessionId: header.id });
        },
        decoder: (_file, saved) => usageLines(inherited, saved)
      },
      options
    );
  }
};
