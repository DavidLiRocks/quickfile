import type { ReaderError } from '../domain/errors';
import type { OutlineLabels } from '../ui/outline-tree-view';
import { I18nService } from '../i18n/service';
import { catalogs } from '../i18n/catalogs';
import type { QuickLookEnvironment } from './protocol';

/** App-owned strings. T037 supplies the shared locale resolver/catalog here.
 * Finder's title bar and Open button are system-owned and absent from this catalog. */
export interface QuickLookLabels {
  preview: string; toggleOutline: string; details: string; externalLink: string;
  empty: string; failure: string; needsHost: string;
  chooseImageFolder: string;
  outline: OutlineLabels; diagnostic(error: ReaderError): string;
}
export interface QuickLookPresentation { language: string; direction: 'ltr' | 'rtl'; labels: QuickLookLabels }
export type QuickLookPresentationResolver = (environment: QuickLookEnvironment, i18n?: I18nService) => QuickLookPresentation;
/** System-only auto resolver: no main app settings, globals or native filesystem access. */
export const resolveQuickLookPresentation: QuickLookPresentationResolver = (_environment, service) => {
  const i18n = service ?? new I18nService({ languages: ['en'] });
  return { language: i18n.snapshot().locale, direction: i18n.snapshot().direction, labels: {
    preview: i18n.message('quicklook.preview'), toggleOutline: i18n.message('quicklook.outline'), details: i18n.message('common.details'),
    externalLink: i18n.message('quicklook.externalLink'), empty: i18n.message('quicklook.empty'),
    failure: i18n.message('quicklook.failure'), needsHost: i18n.message('quicklook.needsHost'),
    chooseImageFolder: i18n.message('quicklook.chooseImageFolder'),
    outline: { tree: i18n.message('outline.title'), empty: i18n.message('outline.empty'), untitled: i18n.message('outline.untitled'),
      expand: title => i18n.message('outline.expand', { title }), collapse: title => i18n.message('outline.collapse', { title }), unavailable: title => i18n.message('outline.unavailable', { title }) },
    diagnostic: error => i18n.message(Object.hasOwn(catalogs.en, error.messageKey) ? error.messageKey : Object.hasOwn(catalogs.en, `error.${error.code.toLowerCase()}`) ? `error.${error.code.toLowerCase()}` : 'common.failed'),
  } };
};
export const defaultQuickLookPresentation = resolveQuickLookPresentation({ systemAppearance: 'light', preferredLanguages: ['en'] });
