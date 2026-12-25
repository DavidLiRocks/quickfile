import type { DocumentEntry } from '../domain/document';
import { assertReadRange } from '../domain/limits';
import type { ReaderError } from '../domain/errors';
import type { NativeClient } from '../native/client';
import type { AuthorizedRead, DocumentReadContext } from '../renderers/contracts';
import { NativeResourceScope } from '../resources/scope';

export async function openNativeDocument(
  client: NativeClient, diagnose: (error: ReaderError) => void, scopes: Map<string, NativeResourceScope>,
  entry: DocumentEntry, { generation, signal, historyVersion }: DocumentReadContext,
): Promise<AuthorizedRead> {
  signal.throwIfAborted();
  let history;
  if (historyVersion !== undefined) {
    if (!entry.registrationId) throw new Error('REGISTRATION_REQUIRED');
    history = { registrationId: entry.registrationId, version: historyVersion };
  }
  const lease = await client.beginRead(entry.id, generation, history);
  if (signal.aborted) { await client.endRead(lease.readToken); signal.throwIfAborted(); }
  const resources = new NativeResourceScope(client, lease.readToken, signal, error => { if (!signal.aborted) diagnose(error); });
  scopes.set(lease.readToken, resources);
  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> => disposal ??= Promise.resolve().then(async () => {
    signal.removeEventListener('abort', onAbort);
    scopes.delete(lease.readToken);
    try { await resources.dispose(); } finally { await client.endRead(lease.readToken); }
  });
  const onAbort = () => { void dispose().catch(() => {}); };
  signal.addEventListener('abort', onAbort, { once: true });
  return {
    document: {
      ...lease,
      async readRange(offset, length, readSignal) {
        signal.throwIfAborted(); readSignal.throwIfAborted();
        assertReadRange(offset, length, lease.sizeBytes);
        const bytes = await client.readRange(lease.readToken, offset, length, readSignal);
        signal.throwIfAborted(); readSignal.throwIfAborted();
        return bytes;
      },
    },
    resources, dispose,
  };
}
