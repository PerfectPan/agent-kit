import { definedFields, ok } from "@rivus/agent-kit-catalog/spi";
import {
  assignSeq,
  catchIoFailure,
  createTranscript,
  discoverSessions,
  edgeRecords,
  readEdgesResult,
  readSessionJsonl,
  type SessionAdapter
} from "@rivus/agent-kit-sessions/spi";
import { QWEN_CODE_DISPLAY_NAME, QWEN_CODE_HOME, QWEN_CODE_ID } from "./facts.js";
import { isQwenChat, qwenRoots, qwenSessionId, qwenSubagentDirectory, QWEN_CHAT_FILES } from "./layout.js";
import { qwenRecordOf } from "./records.js";
import { QWEN_CAPABILITIES, qwenCapabilities, translateQwenRecords } from "./sessions/events.js";
import { readQwenSubagentMetadata, type QwenSubagentMetadata } from "./sessions/subagents.js";
import { previewQwenRecords } from "./sessions/preview.js";

export const qwenCodeSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: QWEN_CODE_ID,
  displayName: QWEN_CODE_DISPLAY_NAME,
  home: QWEN_CODE_HOME,
  capabilities: QWEN_CAPABILITIES,
  roots: qwenRoots,
  async *discover(platform, root, options = {}) {
    for await (const head of discoverSessions(platform, QWEN_CODE_ID, root, {
      ...options,
      files: QWEN_CHAT_FILES,
      preview: previewQwenRecords
    })) {
      if (!("error" in head) && !isQwenChat(head.ref.path)) {
        continue;
      }
      yield head;
    }
  },
  async detect(platform, ref) {
    if (!isQwenChat(ref.path)) {
      return false;
    }
    const edges = await readEdgesResult(platform, ref.path, undefined);
    return (
      edges.ok &&
      edges.value !== undefined &&
      edgeRecords(edges.value).some((raw) => {
        const record = qwenRecordOf(raw);
        return (
          record !== undefined &&
          (record.message?.parts !== undefined ||
            (record.type === "system" &&
              (["ui_telemetry", "chat_compression", "custom_title"].includes(record.subtype ?? "") ||
                record.subtype?.startsWith("managed_session_") === true)))
        );
      })
    );
  },
  async load(platform, ref, options = {}) {
    const fallbackId = ref.sessionId ?? qwenSessionId(ref.path);
    const file = await readSessionJsonl(platform, ref.path, options);
    if (!file.ok) {
      return file;
    }
    const translated = translateQwenRecords(file.value.records, fallbackId);
    if (!translated.ok) {
      return translated;
    }
    const parsed = translated.value;
    parsed.skipped.push(...file.value.skipped);
    const accounted = new Set(
      parsed.events.filter((event) => event.kind === "request").map((event) => event.agentId ?? QWEN_CODE_ID)
    );
    const metadata = new Map<string, QwenSubagentMetadata>();
    const directory = qwenSubagentDirectory(ref.path);
    if (directory !== undefined) {
      const paths = await catchIoFailure(platform, directory, options.signal, async (guarded) => {
        if ((await guarded.fs.stat(directory, { followSymlinks: true }))?.kind !== "dir") {
          return [];
        }
        return (await guarded.fs.list(directory))
          .filter((entry) => entry.kind === "file" && /^agent-.+\.jsonl$/.test(entry.name))
          .map((entry) => `${directory}/${entry.name}`)
          .toSorted();
      });
      if (!paths.ok) {
        return paths;
      }
      for (const path of paths.value) {
        const read = await readSessionJsonl(platform, path, options);
        if (!read.ok) {
          return read;
        }
        const meta = await catchIoFailure(platform, path, options.signal, (guarded) =>
          readQwenSubagentMetadata(guarded, path, options.signal)
        );
        if (!meta.ok) {
          return meta;
        }
        const laneId =
          meta.value?.agentId ??
          read.value.records.map((record) => qwenRecordOf(record.value)?.agentId).find((id) => id !== undefined) ??
          qwenSessionId(path).slice("agent-".length);
        if (meta.value !== undefined) {
          metadata.set(laneId, meta.value);
        }
        const sub = translateQwenRecords(read.value.records, parsed.session.id, laneId, accounted);
        if (!sub.ok) {
          return sub;
        }
        for (const lane of sub.value.agents) {
          if (!parsed.agents.some((existing) => existing.id === lane.id)) {
            parsed.agents.push(definedFields({ ...lane, parentId: lane.parentId ?? QWEN_CODE_ID }));
          }
        }
        parsed.events.push(...sub.value.events);
        parsed.skipped.push(...read.value.skipped, ...sub.value.skipped);
      }
    }
    for (const lane of parsed.agents) {
      const meta = metadata.get(lane.id);
      if (meta === undefined) {
        continue;
      }
      lane.title = meta.description ?? lane.title;
      const parent = meta.parentAgentId;
      if (parent && parent !== lane.id && parsed.agents.some((candidate) => candidate.id === parent)) {
        const visited = new Set([lane.id]);
        let ancestor: string | null | undefined = parent;
        while (ancestor && !visited.has(ancestor)) {
          visited.add(ancestor);
          ancestor = metadata.get(ancestor)?.parentAgentId;
        }
        if (!ancestor) {
          lane.parentId = parent;
        }
      }
      const spawn = parsed.events.find(
        (event) => event.kind === "tool_call" && event.payload.callId === meta.toolUseId
      );
      if (spawn !== undefined) {
        lane.spawnEventId = spawn.id;
      }
    }
    assignSeq(parsed.events);
    options.signal?.throwIfAborted();
    return ok(createTranscript(QWEN_CODE_ID, qwenCapabilities(parsed.events, parsed.agents), parsed));
  }
};
