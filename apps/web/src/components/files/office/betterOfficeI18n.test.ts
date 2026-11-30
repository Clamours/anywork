import xlsxEn from "@betteroffice/xlsx-i18n/en";
import xlsxZh from "@betteroffice/xlsx-i18n/zh-CN";
import { describe, expect, it } from "vite-plus/test";

import { mergeBetterOfficeLocale } from "./betterOfficeI18n";

describe("betterOfficeI18n", () => {
  it("replaces null and missing localized strings with English fallbacks recursively", () => {
    const merged = mergeBetterOfficeLocale(
      xlsxEn as unknown as Record<string, unknown>,
      xlsxZh as unknown as Record<string, unknown>,
    ) as unknown as typeof xlsxEn;

    // @betteroffice/xlsx-i18n/zh-CN ships `toolbar.save: null`; merged locale must never be null.
    expect((xlsxZh as unknown as { toolbar?: { save?: unknown } }).toolbar?.save).toBeNull();
    expect(merged.toolbar.save).toBe(xlsxEn.toolbar.save);
    expect(typeof merged.toolbar.save).toBe("string");
    expect(merged.toolbar.save.length).toBeGreaterThan(0);

    // Translated zh-CN strings are preserved.
    expect(merged.commands.reasons.permissionDenied).toBe(
      xlsxZh.commands?.reasons?.permissionDenied,
    );
    expect(merged.commands.reasons.permissionDenied).toContain("宿主应用");
  });
});
