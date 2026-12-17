---
"@rivus/agent-kit": minor
---

Support OpenCode v2 SQLite tables (`session_v2`, `session_message`, `session_part`) in OpenCode usage decoding and session/transcript reading, while keeping fallback compatibility with v1 (`session`, `message`, `part`) and legacy JSON message files.

- Usage decoding prefers `session_message` when present, reads row-level `type` (`assistant` and terminal `compaction` rows with tokens) and nested `model.id` / `model.providerID`, resumes cleanly from completed v1 timestamp cursors without replaying migrated rows, and emits `SourceChanged` if a table upgrade occurs mid-initial-pass.
- Session discovery, loading and bounded summarization read `session_v2`, `session_message` and `session_part`, handling inline v2 user text, v1-migrated assistant `data.content` blocks, v2 tool `state.content` / `state.error.message` payloads, and `compaction` rows.
