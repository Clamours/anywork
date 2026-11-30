import type { Translations as DocxTranslations } from "@betteroffice/docx-i18n";
import type { Translations as PptxTranslations } from "@betteroffice/pptx-i18n";
import type { Translations as XlsxTranslations } from "@betteroffice/xlsx-i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";

export type BetterOfficeLocale = "en" | "de" | "fr" | "pt-BR" | "zh-CN";

/** Maps AnyWork's active UI locale to the closest shipped BetterOffice editor locale. */
export function resolveBetterOfficeLocale(appLocale: string): BetterOfficeLocale {
  const normalized = appLocale.trim().toLowerCase();
  if (normalized.startsWith("zh")) return "zh-CN";
  if (normalized.startsWith("de")) return "de";
  if (normalized.startsWith("fr")) return "fr";
  if (normalized.startsWith("pt")) return "pt-BR";
  return "en";
}

const docxLocaleCache = new Map<BetterOfficeLocale, DocxTranslations>();
const pptxLocaleCache = new Map<BetterOfficeLocale, PptxTranslations>();
const xlsxLocaleCache = new Map<BetterOfficeLocale, XlsxTranslations>();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * BetterOffice non-English locale packs ship `null` for untranslated keys (e.g. `toolbar.save`
 * in `@betteroffice/xlsx-i18n/zh-CN`). Recursively fall back to the English bundle whenever a
 * localized entry is missing or `null` so buttons and tooltips never render blank.
 */
export function mergeBetterOfficeLocale<T extends Record<string, unknown>>(
  fallback: T,
  localized: T,
): T {
  const merged: Record<string, unknown> = { ...fallback };
  for (const key of Object.keys(localized)) {
    const localizedValue = localized[key];
    const fallbackValue = fallback[key];
    if (localizedValue === null || localizedValue === undefined || localizedValue === "") {
      continue;
    }
    if (isPlainRecord(localizedValue) && isPlainRecord(fallbackValue)) {
      merged[key] = mergeBetterOfficeLocale(fallbackValue, localizedValue);
    } else {
      merged[key] = localizedValue;
    }
  }
  return merged as T;
}

async function loadDocxLocale(locale: BetterOfficeLocale): Promise<DocxTranslations> {
  const cached = docxLocaleCache.get(locale);
  if (cached) return cached;
  const en = (await import("@betteroffice/docx-i18n/en")).default;
  if (locale === "en") {
    docxLocaleCache.set(locale, en);
    return en;
  }
  let raw: DocxTranslations;
  switch (locale) {
    case "zh-CN":
      raw = (await import("@betteroffice/docx-i18n/zh-CN")).default;
      break;
    case "de":
      raw = (await import("@betteroffice/docx-i18n/de")).default;
      break;
    case "fr":
      raw = (await import("@betteroffice/docx-i18n/fr")).default;
      break;
    case "pt-BR":
      raw = (await import("@betteroffice/docx-i18n/pt-BR")).default;
      break;
  }
  const loaded = mergeBetterOfficeLocale(
    en as unknown as Record<string, unknown>,
    raw as unknown as Record<string, unknown>,
  ) as unknown as DocxTranslations;
  docxLocaleCache.set(locale, loaded);
  return loaded;
}

async function loadPptxLocale(locale: BetterOfficeLocale): Promise<PptxTranslations> {
  const cached = pptxLocaleCache.get(locale);
  if (cached) return cached;
  const en = (await import("@betteroffice/pptx-i18n/en")).default;
  if (locale === "en") {
    pptxLocaleCache.set(locale, en);
    return en;
  }
  let raw: PptxTranslations;
  switch (locale) {
    case "zh-CN":
      raw = (await import("@betteroffice/pptx-i18n/zh-CN")).default;
      break;
    case "de":
      raw = (await import("@betteroffice/pptx-i18n/de")).default;
      break;
    case "fr":
      raw = (await import("@betteroffice/pptx-i18n/fr")).default;
      break;
    case "pt-BR":
      raw = (await import("@betteroffice/pptx-i18n/pt-BR")).default;
      break;
  }
  const loaded = mergeBetterOfficeLocale(
    en as unknown as Record<string, unknown>,
    raw as unknown as Record<string, unknown>,
  ) as unknown as PptxTranslations;
  pptxLocaleCache.set(locale, loaded);
  return loaded;
}

async function loadXlsxLocale(locale: BetterOfficeLocale): Promise<XlsxTranslations> {
  const cached = xlsxLocaleCache.get(locale);
  if (cached) return cached;
  const en = (await import("@betteroffice/xlsx-i18n/en")).default;
  if (locale === "en") {
    xlsxLocaleCache.set(locale, en);
    return en;
  }
  let raw: XlsxTranslations;
  switch (locale) {
    case "zh-CN":
      raw = (await import("@betteroffice/xlsx-i18n/zh-CN")).default;
      break;
    case "de":
      raw = (await import("@betteroffice/xlsx-i18n/de")).default;
      break;
    case "fr":
      raw = (await import("@betteroffice/xlsx-i18n/fr")).default;
      break;
    case "pt-BR":
      raw = (await import("@betteroffice/xlsx-i18n/pt-BR")).default;
      break;
  }
  const loaded = mergeBetterOfficeLocale(
    en as unknown as Record<string, unknown>,
    raw as unknown as Record<string, unknown>,
  ) as unknown as XlsxTranslations;
  xlsxLocaleCache.set(locale, loaded);
  return loaded;
}

function useActiveBetterOfficeLocale(): BetterOfficeLocale {
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  return resolveBetterOfficeLocale(locale);
}

export function useDocxI18n(): DocxTranslations | undefined {
  const locale = useActiveBetterOfficeLocale();
  const cached = docxLocaleCache.get(locale);
  const [loaded, setLoaded] = useState<{
    readonly locale: BetterOfficeLocale;
    readonly value: DocxTranslations;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lazily load the code-split BetterOffice locale bundle when the UI language changes.
  useEffect(() => {
    if (cached) return;
    let cancelled = false;
    void loadDocxLocale(locale)
      .then((value) => {
        if (!cancelled) setLoaded({ locale, value });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [locale, cached]);

  return cached ?? (loaded?.locale === locale ? loaded.value : undefined);
}

export function usePptxI18n(): PptxTranslations | undefined {
  const locale = useActiveBetterOfficeLocale();
  const cached = pptxLocaleCache.get(locale);
  const [loaded, setLoaded] = useState<{
    readonly locale: BetterOfficeLocale;
    readonly value: PptxTranslations;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lazily load the code-split BetterOffice locale bundle when the UI language changes.
  useEffect(() => {
    if (cached) return;
    let cancelled = false;
    void loadPptxLocale(locale)
      .then((value) => {
        if (!cancelled) setLoaded({ locale, value });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [locale, cached]);

  return cached ?? (loaded?.locale === locale ? loaded.value : undefined);
}

export function useXlsxI18n(): XlsxTranslations | undefined {
  const locale = useActiveBetterOfficeLocale();
  const cached = xlsxLocaleCache.get(locale);
  const [loaded, setLoaded] = useState<{
    readonly locale: BetterOfficeLocale;
    readonly value: XlsxTranslations;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lazily load the code-split BetterOffice locale bundle when the UI language changes.
  useEffect(() => {
    if (cached) return;
    let cancelled = false;
    void loadXlsxLocale(locale)
      .then((value) => {
        if (!cancelled) setLoaded({ locale, value });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [locale, cached]);

  return cached ?? (loaded?.locale === locale ? loaded.value : undefined);
}
