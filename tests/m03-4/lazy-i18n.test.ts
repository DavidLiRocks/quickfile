import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { I18nService, type I18nDiagnostic } from '../../src/i18n/service';
import { loadCatalog, catalogs, validateCatalog, type Catalog } from '../../src/i18n/catalogs';
import { resolveDiagram } from '../../src/renderers/diagrams/registry';
import type { SupportedLocale } from '../../src/contracts/v03';
const fixture = (locale: SupportedLocale): Catalog => JSON.parse(readFileSync(new URL(`../../src/i18n/messages/${locale}.json`, import.meta.url), 'utf8'));
function gate() {
  const calls: SupportedLocale[] = [], pending = new Map<SupportedLocale, { resolve(catalog: Catalog): void; reject(error: Error): void }>();
  return { calls, pending, loader(locale: SupportedLocale) { calls.push(locale); return new Promise<Catalog>((resolve, reject) => pending.set(locale, { resolve, reject })); } };
}
const tick = () => new Promise<void>(resolve => queueMicrotask(resolve));
const root = () => ({ lang: '', dir: '' }) as HTMLElement;
describe('offline lazy locale intent and readable state', () => {
  it('starts with synchronous English; only requested local modules are loaded and shared', async () => {
    expect(Object.keys(catalogs)).toEqual(['en']);
    const first = loadCatalog('de'), second = loadCatalog('de'); expect(second).toBe(first);
    await first; expect(Object.keys(catalogs).sort()).toEqual(['de', 'en']);
    expect(catalogs.en['settings.title']).toBe('Settings');
  });
  it('bootstraps the selected locale before ready, with readable English until then', async () => {
    const g = gate(), element = root(), service = new I18nService({ preference: 'de', languages: ['ja'], root: element, loader: g.loader });
    expect(service.message('settings.title')).toBe('Settings'); expect(element).toMatchObject({ lang: 'en', dir: 'ltr' });
    expect(service.loadState()).toMatchObject({ status: 'loading', targetLocale: 'de', locale: 'en' });
    await tick(); expect(g.calls).toEqual(['de']); g.pending.get('de')!.resolve(fixture('de'));
    expect(await service.ready()).toMatchObject({ status: 'ready', locale: 'de' }); expect(service.message('settings.title')).toBe('Einstellungen');
    expect(element).toMatchObject({ lang: 'de', dir: 'ltr' });
  });
  it('latest intent wakes an earlier ready waiter; unresolved/failed old work cannot roll it back', async () => {
    const g = gate(), diagnostics: I18nDiagnostic[] = [], element = root();
    const service = new I18nService({ languages: ['en'], root: element, loader: g.loader, diagnostic: d => diagnostics.push(d) });
    const old = service.setPreference('ar'); await tick(); const latest = service.setPreference('de'); await tick();
    g.pending.get('de')!.resolve(fixture('de')); await latest;
    expect(await old).toMatchObject({ status: 'ready', locale: 'de' });
    g.pending.get('ar')!.reject(Error('old load failed')); await tick(); await tick();
    expect(element).toMatchObject({ lang: 'de', dir: 'ltr' }); expect(diagnostics).toEqual([]);
    const next = service.setPreference('fr'); await tick(); g.pending.get('fr')!.reject(Error('unavailable local asset'));
    expect(await next).toMatchObject({ status: 'failed', targetLocale: 'fr', locale: 'de', error: { code: 'I18N_LOAD_FAILED', locale: 'fr' } });
    expect(service.snapshot().preference).toBe('fr'); expect(element.lang).toBe('de');
    const retried = service.retry(); await tick(); g.pending.get('fr')!.resolve(fixture('fr'));
    expect(await retried).toMatchObject({ status: 'ready', locale: 'fr' }); expect(diagnostics).toHaveLength(1);
  });
  it('a cold failure leaves English available and retries without altering the preference', async () => {
    const g = gate(), diagnostics: I18nDiagnostic[] = [], service = new I18nService({ preference: 'ar', languages: ['ar'], loader: g.loader, diagnostic: d => diagnostics.push(d) });
    await tick(); g.pending.get('ar')!.reject(Error('missing asset'));
    expect(await service.ready()).toMatchObject({ status: 'failed', locale: 'en', targetLocale: 'ar' }); expect(service.message('common.close')).toBe('Close');
    const retry = service.retry(); await tick(); g.pending.get('ar')!.resolve(fixture('ar')); await retry;
    expect(service.snapshot()).toMatchObject({ preference: 'ar', locale: 'ar', direction: 'rtl' }); expect(diagnostics[0].code).toBe('I18N_LOAD_FAILED');
  });
  it('a reentrant load observer cannot replace the latest readiness task with the older task', async () => {
    const g = gate(), service = new I18nService({ languages: ['en'], loader: g.loader });
    service.subscribeLoad(() => { if (service.loadState().status === 'loading' && service.loadState().targetLocale === 'ar') void service.setPreference('de'); });
    const ready = service.setPreference('ar'); await tick();
    g.pending.get('de')!.resolve(fixture('de'));
    expect(await ready).toMatchObject({ status: 'ready', locale: 'de' });
    service.dispose(); g.pending.get('ar')!.resolve(fixture('ar'));
  });
  it('loads during composition but commits only the latest readable locale after composition ends', async () => {
    const g = gate(), element = root(), service = new I18nService({ languages: ['en'], root: element, loader: g.loader }); let changes = 0;
    service.subscribe(() => changes++); service.setComposing(true); const ready = service.setPreference('ar'); await tick();
    g.pending.get('ar')!.resolve(fixture('ar')); expect((await ready).status).toBe('deferred');
    expect(service.snapshot().locale).toBe('en'); expect(element.dir).toBe('ltr'); expect(changes).toBe(0);
    service.setComposing(false); expect(service.snapshot().locale).toBe('ar'); expect(element.dir).toBe('rtl'); expect(changes).toBe(1);
  });
  it('abort and disposal unblock readiness; a late load cannot mutate root or publish listeners', async () => {
    const g = gate(), element = root(), service = new I18nService({ languages: ['de'], root: element, loader: g.loader });
    const abort = new AbortController(), ready = service.ready(abort.signal); abort.abort(); await expect(ready).rejects.toMatchObject({ name: 'AbortError' });
    const waiting = service.ready(); service.dispose(); expect((await waiting).status).toBe('disposed');
    await tick(); g.pending.get('de')!.resolve(fixture('de')); await tick(); await tick(); expect(element.lang).toBe('en');
  });
  it('rejects malformed local key/parameter payloads rather than applying mismatched text', async () => {
    const g = gate(), service = new I18nService({ languages: ['en'], loader: g.loader, diagnostic() {} });
    const ready = service.setPreference('de'); await tick(); g.pending.get('de')!.resolve({ ...fixture('de'), 'settings.title': 'Bad {extra}' });
    expect((await ready).status).toBe('failed'); expect(service.message('settings.title')).toBe('Settings');
    expect(() => validateCatalog('de', { ...fixture('de'), 'settings.title': '' })).toThrow('I18N_CATALOG_INVALID');
  });
  it('diagram routing has synchronous same-source English fallback without loading another locale', () => {
    for (const [language, key] of [['plantuml', 'diagram.engineUnavailable'], ['flowchart', 'diagram.ambiguous'], ['', 'diagram.unmarked'], ['d2', 'diagram.engineUnavailable']]) {
      const route = resolveDiagram(language, 'author content'); expect(route.engine).toBeNull();
      if (!route.engine) { expect(route.reasonKey).toBe(key); expect(route.reason).toBe(catalogs.en[key]); }
    }
    expect(Object.keys(catalogs).sort()).toEqual(['de', 'en']);
  });
});
