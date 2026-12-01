import { ok } from "@rivus/agent-kit-catalog/spi";
import {
  createTranscript,
  detectEventCapabilities,
  discoverSessions,
  edgeRecords,
  readEdges,
  type SessionAdapter
} from "@rivus/agent-kit-sessions/spi";
import { AUGGIE_DISPLAY_NAME, AUGGIE_HOME, AUGGIE_ID } from "./facts.js";
import { AUGGIE_SESSION_FILES, auggieRoots, isAuggieSession } from "./layout.js";
import { readAuggieSession } from "./records/read.js";
import { headerOf } from "./records.js";
import { AUGGIE_CAPABILITIES, translateAuggie } from "./sessions/events.js";
import { previewAuggie } from "./sessions/preview.js";

export const auggieSessionAdapter: SessionAdapter = {
  specificationVersion: "sessions-v1",
  agent: AUGGIE_ID,
  displayName: AUGGIE_DISPLAY_NAME,
  home: AUGGIE_HOME,
  capabilities: AUGGIE_CAPABILITIES,
  roots: auggieRoots,
  discover: (platform, root, options = {}) =>
    discoverSessions(platform, AUGGIE_ID, root, { ...options, files: AUGGIE_SESSION_FILES, preview: previewAuggie }),
  async detect(platform, ref) {
    if (!isAuggieSession(ref.path)) {
      return false;
    }
    const edges = await readEdges(platform, ref.path);
    return edges !== undefined && headerOf(edgeRecords(edges)[0])?.version === 3;
  },
  async load(platform, ref, options = {}) {
    const read = await readAuggieSession(platform, ref.path, options);
    if (!read.ok) {
      return read;
    }
    const parsed = translateAuggie(read.value.records, read.value.header);
    parsed.skipped.push(...read.value.skipped);
    options.signal?.throwIfAborted();
    const capabilities = detectEventCapabilities(parsed.events);
    if (parsed.agents.length > 1) {
      capabilities.push("subagents");
    }
    return ok(createTranscript(AUGGIE_ID, capabilities, parsed));
  }
};
