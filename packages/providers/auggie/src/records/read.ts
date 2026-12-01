import { err, ok, type Result } from "@rivus/agent-kit-catalog/spi";
import {
  readSessionJsonl,
  unknownFormatGeneration,
  type JsonlRecords,
  type LoadOptions,
  type SessionPlatform,
  type SessionReadError
} from "@rivus/agent-kit-sessions/spi";
import { AUGGIE_ID } from "../facts.js";
import { headerOf, type AuggieHeader } from "../records.js";

/** Reads a current session, also used to identify the history copied into a fork. */
export async function readAuggieSession(
  platform: SessionPlatform,
  path: string,
  options: LoadOptions
): Promise<Result<JsonlRecords & { header: AuggieHeader }, SessionReadError>> {
  const loaded = await readSessionJsonl(platform, path, options);
  if (!loaded.ok) {
    return loaded;
  }
  const first = loaded.value.records[0];
  const header = headerOf(first?.value);
  if (header?.version !== 3) {
    return err(unknownFormatGeneration(AUGGIE_ID, first ?? { file: path, offset: 0, length: 0, line: 1 }));
  }
  return ok({ ...loaded.value, header });
}
