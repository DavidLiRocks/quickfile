import en from './messages/en.json';
import type { SupportedLocale } from '../contracts/v03';
export type MessageKey = keyof typeof en;
export type PluralCategory = Intl.LDMLPluralRule;
export type Message = string | (Partial<Record<PluralCategory, string>> & { other: string });
export type Catalog = Readonly<Record<string, Message>>;
export type CatalogSet = Readonly<Partial<Record<SupportedLocale, Catalog>> & { en: Catalog }>;
export function messageParameters(message: Message): string[] {
  const texts = typeof message === 'string' ? [message] : Object.values(message);
  return [...new Set(texts.flatMap(text => [...text.matchAll(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g)].map(match => match[1])))].sort();
}
const freeze = (catalog: Catalog): Catalog => Object.freeze(Object.fromEntries(Object.entries(catalog).map(([key, value]) => [key, typeof value === 'string' ? value : Object.freeze({ ...value })])));
const loaded: Partial<Record<SupportedLocale, Catalog>> & { en: Catalog } = { en: freeze(en) };
/** Loaded immutable dictionaries only. Non-English imports never enter the eager graph. */
export const catalogs: CatalogSet = loaded;
const loaders = {
  'zh-Hans': () => import('./messages/zh-Hans.json'), 'zh-Hant': () => import('./messages/zh-Hant.json'),
  ja: () => import('./messages/ja.json'), ko: () => import('./messages/ko.json'), de: () => import('./messages/de.json'),
  fr: () => import('./messages/fr.json'), es: () => import('./messages/es.json'), 'pt-BR': () => import('./messages/pt-BR.json'),
  it: () => import('./messages/it.json'), ru: () => import('./messages/ru.json'), ar: () => import('./messages/ar.json'),
  hi: () => import('./messages/hi.json'), id: () => import('./messages/id.json'),
};
const pending = new Map<SupportedLocale, Promise<Catalog>>();
export function validateCatalog(locale: SupportedLocale, value: Catalog): Catalog {
  const keys = Object.keys(loaded.en).sort();
  if (!value || typeof value !== 'object' || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(keys)) throw new Error(`I18N_CATALOG_INVALID:${locale}`);
  const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories.sort();
  for (const key of keys) {
    const message = value[key], english = loaded.en[key];
    if (typeof message !== typeof english || !message || Array.isArray(message)) throw new Error(`I18N_CATALOG_INVALID:${locale}`);
    if (typeof message !== 'string' && (typeof message.other !== 'string' || JSON.stringify(Object.keys(message).sort()) !== JSON.stringify(categories))) throw new Error(`I18N_CATALOG_INVALID:${locale}`);
    const params = JSON.stringify(messageParameters(english));
    for (const form of typeof message === 'string' ? [message] : Object.values(message)) {
      if (typeof form !== 'string' || !form.trim() || JSON.stringify(messageParameters(form)) !== params) throw new Error(`I18N_CATALOG_INVALID:${locale}`);
    }
  }
  return freeze(value);
}
export function loadedCatalog(locale: SupportedLocale): Catalog | undefined { return loaded[locale]; }
/** Vite emits these imports as bundled local assets; no remote URL or fetch fallback. */
export function loadCatalog(locale: SupportedLocale): Promise<Catalog> {
  if (loaded[locale]) return Promise.resolve(loaded[locale]);
  const existing = pending.get(locale); if (existing) return existing;
  const task = loaders[locale as Exclude<SupportedLocale, 'en'>]().then(module => {
    const catalog = validateCatalog(locale, module.default); loaded[locale] = catalog; return catalog;
  }).finally(() => { pending.delete(locale); });
  pending.set(locale, task); return task;
}
/** Build/test validation explicitly opts into all 14 local dictionaries. */
export async function loadAllCatalogs(): Promise<Readonly<Record<SupportedLocale, Catalog>>> {
  await Promise.all((['en', ...Object.keys(loaders)] as SupportedLocale[]).map(loadCatalog));
  return catalogs as Readonly<Record<SupportedLocale, Catalog>>;
}
