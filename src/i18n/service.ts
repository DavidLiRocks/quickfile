import type { AppSettingsV1, SupportedLocale } from '../contracts/v03';
import { catalogs, loadCatalog, loadedCatalog, validateCatalog, messageParameters, type CatalogSet, type Catalog, type Message, type MessageKey } from './catalogs';
import { localeDirection, resolveLocale } from './locale';

export type MessageParams = Readonly<Record<string, string | number>>;
export interface I18nDiagnostic { code: 'I18N_MISSING' | 'I18N_PARAMETERS' | 'I18N_LOAD_FAILED'; locale: SupportedLocale; key: string }
export interface LocaleSnapshot { readonly preference: AppSettingsV1['locale']; readonly locale: SupportedLocale; readonly direction: 'ltr' | 'rtl' }
export interface LocaleLoadState {
  readonly status: 'ready' | 'loading' | 'failed' | 'deferred' | 'disposed';
  readonly locale: SupportedLocale; readonly targetLocale: SupportedLocale;
  readonly error?: I18nDiagnostic;
}
export interface I18nOptions {
  preference?: AppSettingsV1['locale']; languages: readonly string[]; root?: HTMLElement;
  diagnostic?: (diagnostic: I18nDiagnostic) => void; catalogs?: CatalogSet;
  /** Deterministic test/host seam; production uses only bundled imports. */
  loader?: (locale: SupportedLocale) => Promise<Catalog>;
}

/** Synchronous plain-text messages from the last readable locale; async intent is separate. */
export class I18nService {
  private preference: AppSettingsV1['locale'];
  private locale: SupportedLocale = 'en';
  private target: SupportedLocale = 'en';
  private languages: readonly string[];
  private composing = false;
  private disposed = false;
  private sequence = 0;
  private wake: () => void = () => {};
  private changed: Promise<void> = new Promise(resolve => { this.wake = resolve; });
  private state: LocaleLoadState = { status: 'ready', locale: 'en', targetLocale: 'en' };
  private pending: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly loadListeners = new Set<() => void>();
  private readonly reported = new Set<string>();
  private readonly dictionaries: Partial<Record<SupportedLocale, Catalog>> & { en: Catalog };
  constructor(private readonly options: I18nOptions) {
    this.preference = options.preference ?? 'auto'; this.languages = [...options.languages];
    this.dictionaries = { ...options.catalogs, en: options.catalogs?.en ?? catalogs.en };
    this.applyRoot(); this.update(true);
  }
  snapshot(): LocaleSnapshot { return Object.freeze({ preference: this.preference, locale: this.locale, direction: localeDirection(this.locale) }); }
  loadState(): LocaleLoadState { return this.state; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  subscribeLoad(listener: () => void): () => void { this.loadListeners.add(listener); return () => { this.loadListeners.delete(listener); }; }
  setPreference(preference: AppSettingsV1['locale']): Promise<LocaleLoadState> { this.preference = preference; this.update(); return this.ready(); }
  /** Native bootstrap applies preference and OS order together, avoiding a superseded auto load. */
  configure(preference: AppSettingsV1['locale'], languages: readonly string[]): Promise<LocaleLoadState> {
    this.preference = preference; this.languages = [...languages]; this.update(); return this.ready();
  }
  refreshSystemLanguages(languages: readonly string[]): Promise<LocaleLoadState> { this.languages = [...languages]; this.update(); return this.ready(); }
  setComposing(composing: boolean): void { this.composing = composing; if (!composing && this.state.status === 'deferred') this.update(true); }
  retry(): Promise<LocaleLoadState> { this.update(this.state.status === 'failed'); return this.ready(); }
  async ready(signal?: AbortSignal): Promise<LocaleLoadState> {
    for (;;) {
      signal?.throwIfAborted();
      if (this.disposed) return this.state;
      const pending = this.pending, sequence = this.sequence;
      const settled = Promise.race([pending, this.changed]);
      if (signal) await new Promise<void>((resolve, reject) => {
        const abort = () => { signal.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')); };
        signal.addEventListener('abort', abort, { once: true });
        settled.then(() => { signal.removeEventListener('abort', abort); resolve(); }, error => { signal.removeEventListener('abort', abort); reject(error); });
        if (signal.aborted) abort();
      }); else await settled;
      if (sequence === this.sequence && pending === this.pending) return this.state;
    }
  }
  private catalog(locale: SupportedLocale): Catalog | undefined {
    return this.dictionaries[locale] ?? (!this.options.loader && !this.options.catalogs ? loadedCatalog(locale) : undefined);
  }
  private status(status: LocaleLoadState['status'], error?: I18nDiagnostic): void {
    this.state = Object.freeze({ status, locale: this.locale, targetLocale: this.target, ...(error ? { error: Object.freeze(error) } : {}) });
    for (const listener of this.loadListeners) listener();
  }
  private commit(locale: SupportedLocale): void {
    const changed = locale !== this.locale; this.locale = locale; this.applyRoot(); this.status('ready');
    if (changed) for (const listener of this.listeners) listener();
  }
  private update(force = false): void {
    if (this.disposed) return;
    const next = resolveLocale(this.preference, this.languages);
    if (!force && next === this.target) return;
    this.target = next; this.invalidate(); const sequence = this.sequence;
    const available = this.catalog(next);
    if (available) {
      this.dictionaries[next] = available; this.pending = Promise.resolve();
      if (this.composing && next !== this.locale) this.status('deferred'); else this.commit(next);
      return;
    }
    this.pending = Promise.resolve().then(() => (this.options.loader ?? loadCatalog)(next)).then(value => {
      if (this.disposed || sequence !== this.sequence) return;
      this.dictionaries[next] = this.options.loader ? validateCatalog(next, value) : value;
      if (this.composing) this.status('deferred'); else this.commit(next);
    }).catch(() => {
      if (this.disposed || sequence !== this.sequence) return;
      const error: I18nDiagnostic = { code: 'I18N_LOAD_FAILED', locale: next, key: 'catalog' };
      this.status('failed', error); this.report('I18N_LOAD_FAILED', 'catalog', next);
    });
    // Publish only after installing this task: a load observer may synchronously
    // select another locale, whose newer task must remain authoritative.
    this.status('loading');
  }
  private invalidate(): void {
    ++this.sequence; const wake = this.wake;
    this.changed = new Promise(resolve => { this.wake = resolve; }); wake();
  }
  private applyRoot(): void { if (this.options.root) { this.options.root.lang = this.locale; this.options.root.dir = localeDirection(this.locale); } }
  number(value: number, options?: Intl.NumberFormatOptions): string {
    if (!Number.isFinite(value)) throw new TypeError('Finite number required');
    return new Intl.NumberFormat(this.locale, options).format(value);
  }
  list(values: readonly string[]): string { return new Intl.ListFormat(this.locale, { style: 'long', type: 'conjunction' }).format(values); }
  message(key: MessageKey | string, params: MessageParams = {}): string {
    const english = Object.hasOwn(this.dictionaries.en, key) ? this.dictionaries.en[key] : undefined;
    if (!english) { this.report('I18N_MISSING', key); return this.generic(); }
    const current = this.catalog(this.locale) ?? this.dictionaries.en;
    let message: Message = Object.hasOwn(current, key) ? current[key] : '';
    let grammarLocale = this.locale;
    if (!message || !this.compatible(english, message)) { this.report('I18N_MISSING', key); message = english; grammarLocale = 'en'; }
    const names = messageParameters(english), actual = Object.keys(params).sort();
    if (names.length !== actual.length || names.some((key, i) => key !== actual[i])
      || Object.values(params).some(v => typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v)))
      || (typeof message !== 'string' && (typeof params.count !== 'number' || !Number.isFinite(params.count)))) {
      this.report('I18N_PARAMETERS', key); return this.generic();
    }
    const template = typeof message === 'string' ? message : message[new Intl.PluralRules(grammarLocale).select(params.count as number)] ?? message.other;
    return template.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_, name: string) => {
      const value = params[name]; return typeof value === 'number' ? this.number(value) : `\u2068${value}\u2069`;
    });
  }
  private compatible(english: Message, message: Message): boolean {
    const parameters = JSON.stringify(messageParameters(english));
    return (typeof english === 'string') === (typeof message === 'string')
      && (typeof message === 'string' ? [message] : Object.values(message)).every(form => JSON.stringify(messageParameters(form)) === parameters);
  }
  private generic(): string { const entry = this.catalog(this.locale)?.['common.failed']; return typeof entry === 'string' ? entry : String(this.dictionaries.en['common.failed']); }
  private report(code: I18nDiagnostic['code'], key: string, locale = this.locale): void {
    const identity = `${code}:${locale}:${key}`; if (this.reported.has(identity)) return; this.reported.add(identity);
    const diagnostic = { code, locale, key };
    if (this.options.diagnostic) this.options.diagnostic(diagnostic); else console.warn('QuickFile i18n', diagnostic);
  }
  dispose(): void { this.disposed = true; this.invalidate(); this.listeners.clear(); this.loadListeners.clear(); this.reported.clear(); this.state = Object.freeze({ status: 'disposed', locale: this.locale, targetLocale: this.target }); }
}
