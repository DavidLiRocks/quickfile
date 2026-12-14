import type { TextSession } from '../app/text-session';
import { languageExtensions } from '../editor/languages';
import type { DocumentBinding } from '../native/text-client';
import type { ShareFile } from './flow';

export type AgentSource = { binding: DocumentBinding; baseVersion: string; readonly diskRevision: string }
  | Readonly<{ binding: DocumentBinding; baseVersion?: never; diskRevision?: never }>;

export function createAgentSource(session: TextSession, generation: () => number) {
  const { client, entryFor, serialize, release, blocked } = session.agentAccess();
  const { buffers, saves } = session;
  return {
    capture({ documentId, registrationId }: ShareFile, signal: AbortSignal): Promise<AgentSource> {
      const binding = { documentId, registrationId };
      return serialize(documentId, async () => {
        signal.throwIfAborted();
        if (entryFor(documentId)?.kind === 'pdf') return { binding };
        const currentGeneration = generation();
        const lease = await client.beginRead(binding, currentGeneration);
        const source = { binding, baseVersion: lease.baseVersion, diskRevision: lease.diskRevision ?? '' };
        try {
          try {
            signal.throwIfAborted();
            if (lease.documentId !== documentId || lease.generation !== currentGeneration || !source.diskRevision) throw new Error('TEXT_READ_INVALID');
            await client.retainBaseline(binding, lease.baseVersion);
          } finally { await client.endRead(lease.readToken); }
          signal.throwIfAborted();
          return source;
        } catch (cause) {
          release(source);
          throw cause;
        }
      });
    },
    release(source: AgentSource): void {
      if (source.baseVersion !== undefined) release(source);
    },
    async apply(source: AgentSource, bytes: Uint8Array, signal: AbortSignal) {
      const { binding, baseVersion } = source, id = binding.documentId;
      if (baseVersion === undefined) return 'agentTextRequired' as const;
      const entry = entryFor(id);
      if (!entry || entry.registrationId !== binding.registrationId || entry.registrationPending || entry.fileMissing) return 'sourceChanged' as const;
      const currentGeneration = generation();
      if (!buffers.has(id)) {
        try { await session.ensure(entry, currentGeneration, signal); }
        catch { return 'sourceChanged' as const; }
      }
      return serialize(id, async () => {
        if (buffers.has(id) && buffers.get(id).dirty) return 'localDraft' as const;
        if (blocked(id)) return 'resultBlocked' as const;
        const extensions = await languageExtensions(entry.kind === 'html' ? 'html' : entry.language ?? 'text');
        try {
          const current = await client.beginRead(binding, currentGeneration);
          await client.endRead(current.readToken);
          if (current.diskRevision !== source.diskRevision) return 'sourceChanged' as const;
          if (!current.writable) return 'resultBlocked' as const;
        } catch { return 'sourceChanged' as const; }
        if (entryFor(id)?.registrationId !== binding.registrationId) return 'sourceChanged' as const;
        signal.throwIfAborted();
        if (buffers.has(id) && buffers.get(id).dirty) return 'localDraft' as const;
        if (blocked(id) || entry.kind === 'pdf') return 'resultBlocked' as const;
        try {
          return saves.saveReplacement(binding, { documentId: id, baseVersion,
            bytes, writable: true, kind: entry.kind, language: entry.language, extensions });
        } catch (cause) {
          return cause instanceof Error && ['SAVE_BUSY', 'REPLACEMENT_BLOCKED'].includes(cause.message) ? 'resultBlocked' as const : 'resultInvalid' as const;
        }
      });
    },
  };
}
