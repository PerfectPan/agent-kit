import * as z from "zod/mini";

const I18nSearchExportSchema = z.object({
  type: z.literal("i18n"),
  data: z.custom<Record<string, unknown>>(z.util.isObject)
});
const ExportKindSchema = z.looseObject({ type: z.unknown() });

/** Narrow Fumadocs' `export()` result to the per-locale map from `localeMap`. */
export function i18nSearchData(value: unknown): Record<string, unknown> {
  const parsed = z.safeParse(I18nSearchExportSchema, value);
  if (!parsed.success) {
    const header = z.safeParse(ExportKindSchema, value);
    const kind = header.success ? String(header.data.type) : typeof value;
    throw new Error(`expected per-language search export, got ${kind}`);
  }
  return parsed.data.data;
}
