import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Opaque, server-owned identifier for one host system font face. */
export const OfficeSystemFontId = TrimmedNonEmptyString.check(Schema.isPattern(/^[0-9a-f]{24}$/));
export type OfficeSystemFontId = typeof OfficeSystemFontId.Type;

export const OfficeSystemFontFormat = Schema.Literals(["ttf", "otf"]);
export type OfficeSystemFontFormat = typeof OfficeSystemFontFormat.Type;

export const OfficeSystemFontFace = Schema.Struct({
  fontId: OfficeSystemFontId,
  family: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  /** All family/full/localized aliases indexed from the font's SFNT `name` table. */
  names: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  weight: Schema.Int.check(Schema.isGreaterThanOrEqualTo(100), Schema.isLessThanOrEqualTo(1000)),
  italic: Schema.Boolean,
  format: OfficeSystemFontFormat,
});
export type OfficeSystemFontFace = typeof OfficeSystemFontFace.Type;

export const OfficeSystemFontsListInput = Schema.Struct({});
export type OfficeSystemFontsListInput = typeof OfficeSystemFontsListInput.Type;

export const OfficeSystemFontsListResult = Schema.Struct({
  faces: Schema.Array(OfficeSystemFontFace),
});
export type OfficeSystemFontsListResult = typeof OfficeSystemFontsListResult.Type;

export class OfficeSystemFontsListError extends Schema.TaggedError<OfficeSystemFontsListError>()(
  "OfficeSystemFontsListError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to inspect host system fonts.";
  }
}
