import type { AuthorizedDocument } from '../contracts';
import { assertReadRange } from '../../domain/limits';
import type { RangeSource } from './range-transport';

/** A borrowed read channel. Host owns AuthorizedRead/resources and releases the native lease. */
export function authorizedRangeSource(input: AuthorizedDocument, parent: AbortSignal): RangeSource {
  const lifetime = new AbortController();
  const onParentAbort = () => lifetime.abort();
  parent.addEventListener('abort', onParentAbort, { once: true });
  if (parent.aborted) lifetime.abort();
  return {
    size: input.sizeBytes,
    async read(offset, length, signal) {
      assertReadRange(offset, length, input.sizeBytes); lifetime.signal.throwIfAborted(); signal.throwIfAborted();
      const request = new AbortController(); const abort = () => request.abort();
      lifetime.signal.addEventListener('abort', abort, { once: true }); signal.addEventListener('abort', abort, { once: true });
      try {
        const bytes = await input.readRange(offset, length, request.signal);
        request.signal.throwIfAborted();
        if (bytes.byteLength !== length) throw new Error('PDF_RANGE_SHORT_READ');
        return bytes;
      } finally { lifetime.signal.removeEventListener('abort', abort); signal.removeEventListener('abort', abort); }
    },
    async close() { lifetime.abort(); parent.removeEventListener('abort', onParentAbort); },
  };
}
