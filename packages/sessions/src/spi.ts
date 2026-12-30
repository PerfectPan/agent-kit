/** Interfaces and shared helpers for provider implementations. */
export { discoverSessions } from "./application/services/discover-sessions.js";
export { mergeLanes } from "./application/services/session-adapters/lane-merge.js";
export {
  type FileEdges,
  EDGE_BYTES,
  edgeRecords,
  headRecords,
  readEdges,
  readEdgesResult
} from "./application/services/files/edges.js";
export { sessionHead } from "./domain/session/factories/session-head.js";
export {
  catchIoFailure,
  catchSessionRead,
  guardIo,
  readFailed,
  thrown
} from "./application/services/files/io-failure.js";
export {
  type FileCheckpoint,
  type FileCheckpointVerification,
  type IncrementalStateStore,
  type JsonlDeltaResult,
  type JsonlReadPosition,
  advanceFileCheckpoint,
  checkpointFromBytes,
  createIncrementalStateStore,
  readJsonlDelta,
  sameFileIdentity,
  verifyFileCheckpoint
} from "./application/services/files/checkpoint.js";
export {
  type JsonlRecords,
  readJsonlRecords,
  readJsonlStream,
  readSessionJsonl
} from "./application/services/files/jsonl.js";
export {
  type ReadProgress,
  readBytes,
  readLines,
  readProgress,
  readText
} from "./application/services/files/read-file.js";
export { type RecordSummary, summarizeRecords } from "./application/services/summarize-records.js";
export {
  type WalkSpec,
  discoverDirectories,
  listSubdirectory,
  rootFailure,
  statBelowRoot,
  walkFiles
} from "./application/services/files/walk.js";
export {
  type SqliteSessionLayout,
  createSqliteSessionAdapter,
  sqliteSource
} from "./application/services/session-adapters/sqlite.js";
export { type SqliteDatabase, openDatabase } from "./application/services/session-adapters/sqlite-queries.js";
export {
  type JsonlUsageLayout,
  decodeJsonlUsage,
  drain,
  fileSources,
  guardedUsageStream,
  sameFile,
  statUsageFile,
  usageStreamOf
} from "./application/services/usage-decoders/files.js";
export { parseSavedUsage } from "./application/services/usage-decoders/saved-usage.js";
export {
  type SqliteMessageRow,
  type SqliteMessageTokens,
  type SqliteSessionMessage,
  applyUsageRecordMeta,
  sqliteMessageTokensOf,
  sqliteSessionMessageOf,
  sqliteStoredMessageUsage
} from "./application/services/usage-decoders/sqlite-messages.js";
export {
  type SqliteAppendColumns,
  type SqliteAppendDecode,
  type SqliteAppendLogRequest,
  type SqliteAppendRow,
  decodeSqliteAppendLog,
  sqliteHomeSources,
  sqliteMessageSource,
  sqliteUsageStream,
  yieldUsageSources
} from "./application/services/usage-decoders/sqlite-stream.js";
export {
  type SqliteMessageDecode,
  type SqliteMessagesRequest,
  type SqliteSettlement,
  type SqliteSettlementState,
  type SqliteTableRow,
  SQLITE_LONGEST_MESSAGE_MS,
  SQLITE_RUNNING_IDS,
  createSqliteSettlement,
  decodeSqliteMessages,
  sqliteQueryFloor
} from "./application/services/usage-decoders/sqlite.js";
export {
  type AdapterTranscriptAppend,
  type AdapterTranscriptReset,
  type AdapterTranscriptUpdate,
  type DecodeUsageOptions,
  type DiscoverOptions,
  type IncrementalLoadOptions,
  type LoadOptions,
  type SessionAdapter,
  type SessionPlatform,
  type SessionReadError,
  type SqliteUnavailable,
  type UsageDecodeError,
  type UsageDecodeFailure,
  type UsageDecoder,
  type UsagePlatform,
  type UsageSource,
  type UsageSourceFailure,
  type UsageSourceOptions,
  type UsageStream,
  type UsageTarget
} from "./application/spi.js";
export { type ReadFailed, type SessionNotFound } from "./domain/session/errors/session-read-error.js";
export { SESSION_TITLE_MAX } from "./domain/session/factories/session-head.js";
export { parseJson } from "./lib/json.js";
export { basenamePath, belowRoot, dirnamePath, joinPath } from "./lib/paths.js";
export {
  type SessionHead,
  type SessionListError,
  type SessionListFailure
} from "./domain/session/value-objects/session-head.js";
export { type SessionPreview } from "./domain/session/value-objects/session-preview.js";
export { type SessionRef } from "./domain/session/value-objects/session-ref.js";
export {
  type SessionPromptsOptions,
  type SessionRequestUsage,
  type SessionSummaryWithPrompts
} from "./domain/session/value-objects/session-summary.js";
export {
  type AcpToolState,
  type AcpUpdateField,
  type AcpUpdateValue,
  acpChunkText,
  acpMessageKind,
  acpRecordedUpdate,
  acpToolCallPayload,
  acpToolResultPayload,
  isAcpToolDone,
  isAcpToolError,
  mergeAcpToolStatus,
  mergeAcpToolUpdate
} from "./domain/transcript/adapters/acp-updates.js";
export { lenient } from "./lib/lenient.js";
export { recordTime, timedRecord } from "./domain/transcript/adapters/record-time.js";
export { logTimestamp, timeOfValue } from "./lib/timestamp.js";
export { type SourceChanged } from "./domain/transcript/errors/source-changed.js";
export {
  type UnknownFormatGeneration,
  unknownFormatGeneration
} from "./domain/transcript/errors/unknown-format-generation.js";
export {
  type ParsedTranscript,
  baseEvent,
  createTranscript,
  lineId,
  skipRecord
} from "./domain/transcript/factories/transcript-event.js";
export { shadowBefore } from "./domain/transcript/services/compaction-shadowing.js";
export {
  type StampedRecord,
  type TimedRecord,
  assignSeq,
  inheritTimes,
  mergeByTime,
  mergeByTimeStream
} from "./domain/transcript/services/event-ordering.js";
export { noteEventsTimeRange, noteTimeRange, timeOf } from "./lib/time.js";
export {
  latestSnapshot,
  promptSnapshot,
  snapshotHasSystemPrompt,
  snapshotHasTools
} from "./domain/transcript/services/prompt-snapshot.js";
export { OUTPUT_KINDS, placeRequest } from "./domain/transcript/services/request-placement.js";
export { markOrphanToolResults } from "./domain/transcript/services/tool-result-pairing.js";
export {
  MAIN_LANE_ID,
  isPrompt,
  requestUsage,
  sessionPrompts,
  sessionRequestUsage
} from "./domain/transcript/services/turns.js";
export {
  addRequest,
  addRequestDuration,
  addTurnDuration,
  detectEventCapabilities,
  emptyPrompts,
  emptyTotals,
  finishPass,
  foldTranscript,
  tallyTranscriptPart
} from "./domain/transcript/services/fold-transcript.js";
export {
  type RecordTranslation,
  type TranslationBuffer,
  createTranslationBuffer,
  finalizeTranscriptEvents,
  joinedPartText,
  nextFreeId,
  pushRetainedEvent
} from "./domain/transcript/services/translation-buffer.js";
export {
  type SkippedRecord,
  type SourcePointer,
  type SourcedRecord,
  sourceOf
} from "./domain/transcript/value-objects/source-pointer.js";
export { type TranscriptStreamPart } from "./domain/transcript/value-objects/stream-part.js";
export {
  type CompactionPayload,
  type HookPayload,
  type MessagePayload,
  type PromptSnapshotPayload,
  type RequestPayload,
  type SystemPayload,
  type ToolCallPayload,
  type ToolResultPayload,
  type TranscriptEvent,
  type TranscriptEventBody,
  type TranscriptEventKind,
  type TranscriptEventOf
} from "./domain/transcript/value-objects/transcript-event.js";
export {
  type Capability,
  type Lane,
  type Transcript,
  type TranscriptSession
} from "./domain/transcript/value-objects/transcript.js";
export { type UsageFile, type UsageLineDecoder } from "./domain/usage/adapters/usage-lines.js";
export { rememberKey } from "./lib/remember-key.js";
export { decodeIsFinal } from "./domain/usage/services/quiet.js";
export { usageWindowKey } from "./domain/usage/services/usage-window.js";
export { shortHash } from "./lib/short-hash.js";
export { type UsageCursor } from "./domain/usage/value-objects/usage-cursor.js";
export { type ModelUsage, type UsageRecord } from "./domain/usage/value-objects/usage-record.js";
export { type Usage, compactUsage } from "./domain/usage/value-objects/usage.js";
