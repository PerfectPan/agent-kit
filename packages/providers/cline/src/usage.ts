import { definedFields } from "@rivus/agent-kit-catalog/spi";
import {
  belowRoot,
  drain,
  fileSources,
  guardedUsageStream,
  sourceOf,
  type UsageDecoder,
  type UsageRecord
} from "@rivus/agent-kit-sessions/spi";
import * as z from "zod/mini";
import { CLINE_ID } from "./facts.js";
import { CLINE_MESSAGE_FILES, CLINE_SESSION_HOME, clineManifestPath, clineRoots } from "./layout.js";
import { clineMessageOf, clineUsage } from "./records.js";
import { importedClineHistory, inheritedClineIds } from "./records/accounting.js";
import { readClineManifest, readClineSnapshot } from "./records/read.js";

const State = z.object({
  version: z.literal(1),
  sessionId: z.string(),
  seen: z.array(z.tuple([z.string(), z.string()]))
});

export const clineUsageDecoder: UsageDecoder = {
  specificationVersion: "usage-v1",
  agent: CLINE_ID,
  home: CLINE_SESSION_HOME,
  // Why: forks retain message IDs, and copied history must not become another charge in a scan window.
  usageKey: (record) => record.requestId,
  sources: (platform, home, options = {}) =>
    fileSources(platform, CLINE_ID, clineRoots(home), CLINE_MESSAGE_FILES, { ...options, identify: belowRoot }),
  decode(platform, target, options = {}) {
    const { from, signal } = options;
    const path = target.path;
    return guardedUsageStream(platform, CLINE_ID, path, options, async function* (io, position) {
      const read = await readClineSnapshot(io.platform, path, signal);
      if (!read.ok) {
        yield { agent: CLINE_ID, path, error: read.error };
        return;
      }
      const { snapshot, record: source } = read.value;
      const manifest = await readClineManifest(io.platform, clineManifestPath(path), signal);
      if (!manifest.ok) {
        yield { agent: CLINE_ID, path, error: manifest.error };
        return;
      }
      // Why: imports retain foreign token conventions but persist no reliable boundary before native continuation.
      if (importedClineHistory(snapshot, manifest.value)) {
        yield {
          agent: CLINE_ID,
          path,
          error: { _tag: "UnknownFormatGeneration", agent: CLINE_ID, file: path, line: 1 }
        };
        return;
      }
      const inherited = await inheritedClineIds(io.platform, path, manifest.value, signal);
      if (!inherited.ok) {
        yield { agent: CLINE_ID, path, error: inherited.error };
        return;
      }
      const saved = z.safeParse(State, from?.state).data;
      const changed = (): void => {
        position.cursor = () => undefined;
      };
      if (from !== undefined && (saved === undefined || saved.sessionId !== snapshot.sessionId)) {
        changed();
        yield { agent: CLINE_ID, path, error: { _tag: "SourceChanged", source: sourceOf(source) } };
        return;
      }
      const seen = new Map(saved?.seen);
      const queue = [...(from?.queue ?? [])];
      const candidates = new Map<string, { record: UsageRecord; fingerprint: string }>();
      for (const raw of snapshot.messages) {
        signal?.throwIfAborted();
        const message = clineMessageOf(raw);
        const id = message?.id;
        const timestamp = message?.ts;
        if (message === undefined || !id || timestamp === undefined || inherited.value.has(id)) {
          continue;
        }
        const usage = clineUsage(message);
        const cost = message.role === "assistant" && !message.metadata?.displayOnly ? message.metrics?.cost : undefined;
        if (usage === undefined && cost === undefined) {
          continue;
        }
        const record: UsageRecord = definedFields({
          agent: CLINE_ID,
          sessionId:
            snapshot.agent === "lead" ? snapshot.sessionId : (snapshot.origin?.parentThreadId ?? snapshot.sessionId),
          agentLaneId: snapshot.agent === "lead" ? undefined : snapshot.sessionId,
          granularity: "turn" as const,
          requestId: id,
          timestamp,
          model: message.modelInfo?.id,
          provider: message.modelInfo?.provider,
          usage: usage ?? {},
          costUsd: cost,
          costSource: cost === undefined ? undefined : ("agent" as const),
          source: sourceOf(source)
        });
        const fingerprint = JSON.stringify([timestamp, record.model, record.provider, record.usage, cost]);
        const previous = candidates.get(id)?.fingerprint ?? seen.get(id);
        if (previous !== undefined && previous !== fingerprint) {
          changed();
          yield { agent: CLINE_ID, path, error: { _tag: "SourceChanged", source: sourceOf(source) } };
          return;
        }
        candidates.set(id, { record, fingerprint });
      }
      // Why: snapshots are rewritten, not appended. Retaining billed IDs also covers equal-size rewrites,
      // truncation, and late metrics; a byte cursor alone would replay history or miss new usage.
      position.cursor = () => ({
        agent: CLINE_ID,
        offset: source.length,
        line: 1,
        state: { version: 1, sessionId: snapshot.sessionId, seen: [...seen] },
        ...(queue.length > 0 ? { queue: [...queue] } : {})
      });
      for (const record of drain(queue)) {
        signal?.throwIfAborted();
        if (options.since === undefined || record.timestamp >= options.since) {
          yield record;
        }
      }
      for (const [id, candidate] of candidates) {
        signal?.throwIfAborted();
        if (seen.has(id)) {
          continue;
        }
        seen.set(id, candidate.fingerprint);
        if (options.since === undefined || candidate.record.timestamp >= options.since) {
          yield candidate.record;
        }
      }
    });
  }
};
