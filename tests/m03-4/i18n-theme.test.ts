import { describe, expect, it } from 'vitest';
import { SUPPORTED_LOCALES } from '../../src/contracts/v03';
import { loadAllCatalogs, messageParameters } from '../../src/i18n/catalogs';
import { canonicalLocale, LANGUAGE_OPTIONS, localeDirection, matchLocale, resolveLocale } from '../../src/i18n/locale';
import { I18nService } from '../../src/i18n/service';
import { ThemeService, resolveTheme, type SystemAppearance } from '../../src/settings/theme';
import localeCases from './locale-cases.json';
import numericVersions from './numeric-versions.json';
import { validateContract } from '../../src/contracts/v03';
import aliases from '../../src/i18n/locale-aliases.json';
// Validation opts into every local directory; this eager test path is not imported by the product.
const catalogs = await loadAllCatalogs();

describe('complete shared catalogs', () => {
  for (const locale of SUPPORTED_LOCALES) it(`${locale} has the English key and parameter sets, valid plural forms and no empty translations`, () => {
    expect(Object.keys(catalogs[locale]).sort()).toEqual(Object.keys(catalogs.en).sort());
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    for (const [key, message] of Object.entries(catalogs[locale])) {
      expect(messageParameters(message), key).toEqual(messageParameters(catalogs.en[key]));
      const forms = typeof message === 'string' ? [message] : Object.values(message);
      for (const form of forms) { expect(form.trim().length, key).toBeGreaterThan(0); expect(messageParameters(form), key).toEqual(messageParameters(message)); }
      if (typeof message !== 'string') { expect(Object.keys(message).sort(), key).toEqual([...categories].sort()); expect(message.other, key).toBeTruthy(); }
    }
    const i18n = new I18nService({ languages: [locale], diagnostic: d => { throw Error(JSON.stringify(d)); } });
    for (const [key, message] of Object.entries(catalogs.en)) {
      const params = Object.fromEntries(messageParameters(message).map(name => [name, name === 'count' ? 3 : 'DATA']));
      expect(i18n.message(key, params), key).not.toMatch(/\{[a-zA-Z]+\}|undefined/);
    }
  });
  it('keeps every language option in the prescribed autonym order', () => { expect(LANGUAGE_OPTIONS.map(o => o.value)).toEqual(SUPPORTED_LOCALES); expect(LANGUAGE_OPTIONS[11].label).toBe('العربية'); });
});
describe('BCP47 and language lifecycle', () => {
  it.each(localeCases)('agrees with the native ordered fixture: $preferences', ({ preferences, locale }) => expect(resolveLocale('auto', preferences)).toBe(locale));
  it('pinned aliases match Intl canonicalization for every supported-language alias', () => {
    for (const [alias, canonical] of Object.entries(aliases)) expect(Intl.getCanonicalLocales(alias)[0]).toBe(canonical);
  });
  it.each([
    ['ZH-hant-cn', 'zh-Hant'], ['zh-Hans-TW', 'zh-Hans'], ['zh-CN', 'zh-Hans'], ['zh-SG', 'zh-Hans'],
    ['zh-TW', 'zh-Hant'], ['zh-HK', 'zh-Hant'], ['zh-MO', 'zh-Hant'], ['zh', 'zh-Hans'],
    ['en-US', 'en'], ['en-GB', 'en'], ['pt', 'pt-BR'], ['pt-PT', 'pt-BR'], ['ar-EG', 'ar'], ['in-ID', 'id'],
  ])('matches %s → %s', (tag, expected) => expect(matchLocale(tag)).toBe(expected));
  it('does not skip supported later preferences and ignores invalid tags', () => {
    expect(resolveLocale('auto', ['xx-ZZ', 'en_US', 'ja-JP', 'de'])).toBe('ja');
    expect(resolveLocale('auto', ['xx-ZZ'])).toBe('en'); expect(resolveLocale('fr', ['de'])).toBe('fr'); expect(canonicalLocale('zh_hans')).toBeUndefined();
  });
  it('delays latest locale through IME composition without modifying document input', () => {
    const i18n = new I18nService({ languages: ['en'] }); let changes = 0; i18n.subscribe(() => changes++);
    i18n.setComposing(true); i18n.setPreference('ja'); i18n.setPreference('ar'); expect(i18n.snapshot().locale).toBe('en');
    i18n.setComposing(false); expect(i18n.snapshot()).toMatchObject({ locale: 'ar', direction: 'rtl' }); expect(changes).toBe(1);
    i18n.refreshSystemLanguages(['de']); expect(i18n.snapshot().locale).toBe('ar');
    i18n.setPreference('auto'); expect(i18n.snapshot().locale).toBe('de'); expect(localeDirection('ja')).toBe('ltr');
  });
  it('falls back to English with development diagnostics and does not expose missing keys or placeholders', () => {
    const diagnostics: unknown[] = []; const i18n = new I18nService({ languages: ['fr'], catalogs: { ...catalogs, fr: { 'common.failed': 'Échec' } }, diagnostic: d => diagnostics.push(d) });
    expect(i18n.message('settings.title')).toBe('Settings'); expect(i18n.message('missing.key')).toBe('Échec');
    expect(i18n.message('pdf.page', { page: 1 })).toBe('Échec'); expect(i18n.message('settings.title', { extra: 'x' })).toBe('Échec');
    expect(diagnostics).toHaveLength(5);
  });
  it('formats Arabic numbers/Russian plurals and treats paths as isolated plain data', () => {
    const ar = new I18nService({ languages: ['ar'] }); expect(ar.number(1234)).toBe(new Intl.NumberFormat('ar').format(1234));
    expect(ar.message('diagnostics.resourceCount', { count: 2 })).toContain('موردان');
    const ru = new I18nService({ languages: ['ru'] }); expect(ru.message('diagnostics.resourceCount', { count: 22 })).toContain('ресурса');
    expect(ru.message('sidebar.pin', { name: '<img src=x onerror=alert(1)>/{code}' })).toContain('\u2068<img src=x onerror=alert(1)>/{code}\u2069');
  });
});
it.each(numericVersions)('settings number spelling $version has the same JS boundary as native disk reads', ({ version, supported }) => {
  const value = JSON.parse(`{"schemaVersion":${version},"revision":0.0,"theme":"dark","locale":"auto","split":{"mode":"minimum"}}`);
  expect(validateContract('settings', value)).toBe(supported);
});
describe('theme resolution and stale engine work', () => {
  function media() { const listeners = new Set<() => void>(); const m: SystemAppearance & { change(v: boolean): void; count(): number } = {
    matches: false, addEventListener: (_, l) => { listeners.add(l); }, removeEventListener: (_, l) => { listeners.delete(l); },
    change(v) { Object.assign(m, { matches: v }); for (const l of listeners) l(); }, count: () => listeners.size,
  }; return m; }
  it('retains auto while resolving system changes and never writes settings', () => {
    const m = media(), theme = new ThemeService('auto', m); const initial = theme.snapshot();
    m.change(true); expect(theme.snapshot()).toEqual({ preference: 'auto', effective: 'dark', epoch: 1 }); expect(theme.isCurrent(initial)).toBe(false);
    theme.setPreference('light'); const fixed = theme.snapshot(); m.change(false); m.change(true); expect(theme.snapshot()).toEqual(fixed);
    theme.dispose(); expect(m.count()).toBe(0); expect(resolveTheme('dark', false)).toBe('dark');
  });
  it('rejects work from a previous light→dark→light epoch', () => {
    const m = media(), theme = new ThemeService('light', m), stamp = theme.snapshot(); theme.setPreference('dark'); theme.setPreference('light');
    expect(theme.snapshot().effective).toBe('light'); expect(theme.isCurrent(stamp)).toBe(false); theme.dispose();
  });
});
