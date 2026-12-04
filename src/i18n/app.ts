import { I18nService, type MessageParams } from './service';
import type { MessageKey } from './catalogs';
export interface MessageRef { readonly key: string; readonly params?: MessageParams }
// Native bootstrap supplies preference + system languages atomically before the first shell.
export const appI18n = new I18nService({ languages: ['en'],
  root: typeof document === 'undefined' ? undefined : document.documentElement });
export const uiText = (key: MessageKey, params?: MessageParams): string => appI18n.message(key, params);
export const messageRef = (key: MessageKey, params?: MessageParams): MessageRef => Object.freeze({ key, ...(params ? { params: Object.freeze({ ...params }) } : {}) });
export const displayMessage = (value: string | MessageRef): string => typeof value === 'string' ? value : appI18n.message(value.key, value.params);
