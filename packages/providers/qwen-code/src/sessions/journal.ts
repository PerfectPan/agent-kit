import { err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  skipRecord,
  type SkippedRecord,
  type SourcedRecord,
  type UnknownFormatGeneration
} from "@rivus/agent-kit-sessions/spi";
import { QWEN_CODE_ID } from "../facts.js";
import { qwenRecordOf, type QwenRecord } from "../records.js";

interface Fragment {
  source: SourcedRecord;
  record: QwenRecord;
  fragmentIndex: number;
  lastFragment: boolean;
}

const SIDECAR_EVENTS = new Set([
  "session_artifact_event",
  "session_artifact_snapshot",
  "session_sources_snapshot",
  "generated_ui_state"
]);

/** The last physical conversation record selects the active branch; timestamps do not select its head. */
export function selectQwenJournal(
  records: readonly SourcedRecord[]
): Result<{ records: Fragment[]; skipped: SkippedRecord[] }, UnknownFormatGeneration> {
  const groups = new Map<string, Fragment[]>();
  const skipped: SkippedRecord[] = [];
  let leaf: string | undefined;
  let sessionId: string | undefined;
  for (const source of records) {
    const record = qwenRecordOf(source.value);
    if (record === undefined) {
      skipRecord(skipped, source, "invalid-shape");
      continue;
    }
    if (record.subtype?.startsWith("managed_session_") === true) {
      return err({ _tag: "UnknownFormatGeneration", agent: QWEN_CODE_ID, file: source.file, line: source.line });
    }
    if (sessionId !== undefined && record.sessionId !== sessionId) {
      return err({ _tag: "UnknownFormatGeneration", agent: QWEN_CODE_ID, file: source.file, line: source.line });
    }
    sessionId = record.sessionId;
    const group = groups.get(record.uuid) ?? [];
    group.push({ source, record, fragmentIndex: group.length, lastFragment: false });
    groups.set(record.uuid, group);
    if (record.type !== "system" || !SIDECAR_EVENTS.has(record.subtype ?? "")) {
      leaf = record.uuid;
    }
  }
  const chain: string[] = [];
  const selected = new Set<string>();
  while (leaf !== undefined && !selected.has(leaf)) {
    const first = groups.get(leaf)?.[0];
    if (first === undefined) {
      break;
    }
    chain.push(leaf);
    selected.add(leaf);
    leaf = first.record.parentUuid ?? undefined;
  }
  for (const [id, fragments] of groups) {
    if (!selected.has(id)) {
      for (const fragment of fragments) {
        skipRecord(skipped, fragment.source, "inactive-branch");
      }
    }
  }
  const active = chain.reverse().flatMap((id) => {
    const fragments = groups.get(id)!;
    const model = fragments.find((fragment) => fragment.record.model !== undefined)?.record.model;
    const toolCallResult = fragments.find((fragment) => fragment.record.toolCallResult !== undefined)?.record
      .toolCallResult;
    const usageMetadata = fragments.findLast((fragment) => fragment.record.usageMetadata !== undefined)?.record
      .usageMetadata;
    return fragments.map((fragment, index) => ({
      ...fragment,
      lastFragment: index === fragments.length - 1,
      record: { ...fragment.record, model, toolCallResult, usageMetadata }
    }));
  });
  return ok({ records: active, skipped });
}
