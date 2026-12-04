import type { ProbeResult } from '../contracts/v03';
import type { DocumentEntry } from '../domain/document';
import type { NativeClient } from '../native/client';
import type { TextNativeClient } from '../native/text-client';
import type { AuthorizedRead } from '../renderers/contracts';
import { NativeResourceScope } from '../resources/scope';
import type { ReaderError } from '../domain/errors';
/** readToken provides immutable bytes; resources use a separately authorized
 * directory scope and are never obtained by interpreting a frontend path. */
export async function probeDocumentRead(candidate: Extract<ProbeResult, { status: 'candidate' }>, entry: DocumentEntry,
  client: NativeClient, textClient: TextNativeClient, signal: AbortSignal, diagnose: (error: ReaderError) => void): Promise<AuthorizedRead> {
  if (!entry.registrationId) throw new Error('REGISTRATION_REQUIRED');
  const scope = await textClient.openResources({ documentId: entry.id, registrationId: entry.registrationId }, candidate.lease.generation);
  const resources = new NativeResourceScope(client, scope.resourceScopeToken, signal, diagnose);
  let disposal: Promise<void> | undefined;
  return { resources, document: { documentId: entry.id, kind: entry.kind, readToken: candidate.lease.readToken,
    sizeBytes: candidate.lease.byteLength, modifiedMs: 0, resourceRootLabel: '', diskRevision: candidate.diskRevision,
    async readRange(offset, length, readSignal) {
      signal.throwIfAborted(); readSignal.throwIfAborted();
      const bytes = await client.readRange(candidate.lease.readToken, offset, length, readSignal);
      signal.throwIfAborted(); readSignal.throwIfAborted(); return bytes;
    } }, dispose: () => disposal ??= (async () => {
      try { await resources.dispose(); }
      finally { await Promise.all([textClient.closeResources(scope.resourceScopeToken), client.endRead(candidate.lease.readToken)]); }
    })() };
}
