import { SUPPORTED_LOCALES, type AppSettingsV1, type SupportedLocale } from '../contracts/v03';
import aliases from './locale-aliases.json';
export const LANGUAGE_OPTIONS: readonly { readonly value: SupportedLocale; readonly label: string }[] = Object.freeze([
  { value: 'en', label: 'English' }, { value: 'zh-Hans', label: '简体中文' }, { value: 'zh-Hant', label: '繁體中文' },
  { value: 'ja', label: '日本語' }, { value: 'ko', label: '한국어' }, { value: 'de', label: 'Deutsch' },
  { value: 'fr', label: 'Français' }, { value: 'es', label: 'Español' }, { value: 'pt-BR', label: 'Português (Brasil)' },
  { value: 'it', label: 'Italiano' }, { value: 'ru', label: 'Русский' }, { value: 'ar', label: 'العربية' },
  { value: 'hi', label: 'हिन्दी' }, { value: 'id', label: 'Bahasa Indonesia' },
] satisfies { value: SupportedLocale; label: string }[]).map(row => Object.freeze(row));
export function canonicalLocale(tag: string): string | undefined {
  try {
    // Use the same pinned supported-language alias set as native startup, then
    // Intl validates/canonicalizes the complete BCP47 tag (including extensions).
    const parts = tag.split('-'), language = parts[0].toLowerCase();
    if (Object.hasOwn(aliases, language)) parts[0] = aliases[language as keyof typeof aliases];
    return Intl.getCanonicalLocales(parts.join('-'))[0];
  } catch { return undefined; }
}
export function matchLocale(tag: string): SupportedLocale | undefined {
  const canonical = canonicalLocale(tag); if (!canonical) return;
  if ((SUPPORTED_LOCALES as readonly string[]).includes(canonical)) return canonical as SupportedLocale;
  const locale = new Intl.Locale(canonical);
  if (locale.language === 'zh') {
    if (locale.script === 'Hant') return 'zh-Hant';
    if (locale.script === 'Hans') return 'zh-Hans';
    return ['TW', 'HK', 'MO'].includes(locale.region ?? '') ? 'zh-Hant' : 'zh-Hans';
  }
  if (locale.language === 'pt') return 'pt-BR';
  return (SUPPORTED_LOCALES as readonly string[]).includes(locale.language) ? locale.language as SupportedLocale : undefined;
}
export function resolveLocale(preference: AppSettingsV1['locale'], systemLanguages: readonly string[]): SupportedLocale {
  if (preference !== 'auto') return preference;
  for (const tag of systemLanguages) { const match = matchLocale(tag); if (match) return match; }
  return 'en';
}
export function localeDirection(locale: SupportedLocale): 'ltr' | 'rtl' { return locale === 'ar' ? 'rtl' : 'ltr'; }
