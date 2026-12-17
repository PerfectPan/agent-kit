# OpenCode provider

Private implementation of OpenCode identity, discovery, hooks, installation, sessions, usage and ACP, bundled into
`@rivus/agent-kit`. Each service has its own export; there is no aggregate entry.

`facts.ts` owns agent facts and `layout.ts` shares data paths between discovery, sessions and usage. `usage.ts` reads
the SQLite database through the injected Platform port — preferring OpenCode v2's `session_message` table when present
and falling back to v1's `message` table or legacy message files when no database exists; `sessions.ts` reads
`session_v2`/`session_message`/`session_part` (with v1-migrated assistant parts inline in `data.content`) or v1's
`session`/`message`/`part` rows through the same port, with each event pointing at the row it came from. Tests run the
discovery, hook and usage conformance suites with synthetic fixtures, and the session conformance suite against temporary
v1 and v2 SQLite databases.

Sessions expose request durations from valid `time.created`/`time.completed` pairs, including zero durations.
Compaction records (`part.type = "compaction"` in v1 and `session_message.type = "compaction"` in v2) record automatic
or manual triggers; token counts on compaction boundaries are exposed when present, and v2 compaction rows carrying LLM
usage also emit their request usage. Transcripts declare only capabilities actually observed in their records.

OpenCode persists no system prompt, tool schemas or hook runs, so `systemPrompt`, `toolSchemas` and `hooks` stay out
of every transcript. Stored v1 message rows carry `user` and `assistant` roles, and v2 `session_message` rows add
`compaction`, `idle`, `synthetic` and `system` types (`system` is a model-facing update text frozen at emit time, not
the conversation's opening prompt; instruction files live beside the sessions, not inside them). A tool part stores its
call's `input` and output (`state.output` in v1, `state.content` / `state.error.message` in v2), never the tool's
schema. Hook runs are configuration-driven lifecycle events that upstream fires while a session runs; neither the
persisted schema nor the local databases record them — their event table stays empty.

When `session.parent_id` is present, live descendants become nested lanes with the session title as the lane's
`title`. Discovery hides a child only when its parent exists; orphaned sessions remain discoverable. A rootless
parent cycle remains discoverable through its lexicographically smallest member, and traversal visits each session
once. Lane merging preserves each lane's stored order and compares running maximum timestamps, breaking ties by
lane order without rewriting event timestamps. Summaries include every lane's requests, tokens, durations,
compactions and failed tools, but count turns and collect prompt previews only on the main lane. The summary reader
fetches one message at a time and copies at most the requested number of prompt previews, each capped immediately.
