import type { ReaderError } from '../domain/errors';
import { displayMessage, messageRef, type MessageRef } from '../i18n/app';
import { catalogs, type MessageKey } from '../i18n/catalogs';

/** Short reads and routine disk checks should finish without flashing a status. */
export const LOAD_FEEDBACK_DELAY_MS = 250;

/** Keep the original diagnostic/code in the model; translate whenever it is displayed. */
export function errorMessage(error: ReaderError): string {
  return displayMessage(errorMessageRef(error));
}
export function errorMessageRef(error: ReaderError): MessageRef {
  const key = Object.hasOwn(catalogs.en, error.messageKey) ? error.messageKey : `error.${error.code.toLowerCase()}`;
  return messageRef(Object.hasOwn(catalogs.en, key) ? key as MessageKey : 'common.failed');
}
