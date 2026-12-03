import type { Translations as DocxTranslations } from "@betteroffice/docx-i18n";
import type { Translations as PptxTranslations } from "@betteroffice/pptx-i18n";
import type { Translations as XlsxTranslations } from "@betteroffice/xlsx-i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";

export type BetterOfficeLocale = "en" | "de" | "fr" | "pt-BR" | "zh-CN";

type LocaleModuleLoader<T> = () => Promise<{ readonly default: T }>;
type LocaleLoaders<T> = Readonly<Record<BetterOfficeLocale, LocaleModuleLoader<T>>>;

/** Maps AnyWork's active UI locale to the closest shipped BetterOffice editor locale. */
function resolveBetterOfficeLocale(appLocale: string): BetterOfficeLocale {
  const normalized = appLocale.trim().toLowerCase();
  if (normalized.startsWith("zh")) return "zh-CN";
  if (normalized.startsWith("de")) return "de";
  if (normalized.startsWith("fr")) return "fr";
  if (normalized.startsWith("pt")) return "pt-BR";
  return "en";
}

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

function useActiveBetterOfficeLocale(): BetterOfficeLocale {
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  return resolveBetterOfficeLocale(locale);
}

function createBetterOfficeLocaleHook<T>(loaders: LocaleLoaders<T>): () => T | undefined {
  const cache = new Map<BetterOfficeLocale, T>();

  async function loadLocale(locale: BetterOfficeLocale): Promise<T> {
    const cached = cache.get(locale);
    if (cached) return cached;
    const en = (await loaders.en()).default;
    if (locale === "en") {
      cache.set(locale, en);
      return en;
    }
    const raw = (await loaders[locale]()).default;
    const loaded = mergeBetterOfficeLocale(
      en as unknown as Record<string, unknown>,
      raw as unknown as Record<string, unknown>,
    ) as unknown as T;
    cache.set(locale, loaded);
    return loaded;
  }

  return function useBetterOfficeI18n(): T | undefined {
    const locale = useActiveBetterOfficeLocale();
    const cached = cache.get(locale);
    const [loaded, setLoaded] = useState<{
      readonly locale: BetterOfficeLocale;
      readonly value: T;
    } | null>(null);

    // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lazily load the code-split BetterOffice locale bundle when the UI language changes.
    useEffect(() => {
      if (cached) return;
      let cancelled = false;
      void loadLocale(locale)
        .then((value) => {
          if (!cancelled) setLoaded({ locale, value });
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }, [locale, cached]);

    return cached ?? (loaded?.locale === locale ? loaded.value : undefined);
  };
}

export const useDocxI18n = createBetterOfficeLocaleHook<DocxTranslations>({
  en: () => import("@betteroffice/docx-i18n/en"),
  de: () => import("@betteroffice/docx-i18n/de"),
  fr: () => import("@betteroffice/docx-i18n/fr"),
  "pt-BR": () => import("@betteroffice/docx-i18n/pt-BR"),
  "zh-CN": () => import("@betteroffice/docx-i18n/zh-CN"),
});

export const usePptxI18n = createBetterOfficeLocaleHook<PptxTranslations>({
  en: () => import("@betteroffice/pptx-i18n/en"),
  de: () => import("@betteroffice/pptx-i18n/de"),
  fr: () => import("@betteroffice/pptx-i18n/fr"),
  "pt-BR": () => import("@betteroffice/pptx-i18n/pt-BR"),
  "zh-CN": () => import("@betteroffice/pptx-i18n/zh-CN"),
});

export const useXlsxI18n = createBetterOfficeLocaleHook<XlsxTranslations>({
  en: () => import("@betteroffice/xlsx-i18n/en"),
  de: () => import("@betteroffice/xlsx-i18n/de"),
  fr: () => import("@betteroffice/xlsx-i18n/fr"),
  "pt-BR": () => import("@betteroffice/xlsx-i18n/pt-BR"),
  "zh-CN": () => import("@betteroffice/xlsx-i18n/zh-CN"),
});
