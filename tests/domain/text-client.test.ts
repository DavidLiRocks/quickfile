import { describe, expect, it, vi } from 'vitest';
import type { InvokeArgs, InvokeOptions } from '@tauri-apps/api/core';
import { createTextNativeClient, type SaveBeginRequest, type TextInvoke, type TextReadLease } from '../../src/native/text-client';
import { deferred } from './helpers';

const binding = { documentId: 'A', registrationId: 'owner' };
const lease: TextReadLease = { documentId: 'A', readToken: 'read', generation: 7, sizeBytes: 0,
  writable: true, baseVersion: 'base', disk: { size: 0, modifiedNs: '1', sha256: '0'.repeat(64) } };
type Handler = (name: string, args?: InvokeArgs, options?: InvokeOptions) => Promise<unknown>;
function setup(handler: Handler) {
  const call = vi.fn(handler);
  return { call, client: createTextNativeClient(call as TextInvoke) };
}

describe('0.2 text native client', () => {
  it('reads raw UTF-8 bytes without losing BOM or mixed EOL and retains the baseline before ending the read', async () => {
    const bytes = new Uint8Array([239, 187, 191, 65, 13, 10, 66, 10]);
    const { call, client } = setup(async name => name === 'begin_text_read' ? { ...lease, sizeBytes: bytes.length }
      : name === 'read_document_bytes' ? bytes.slice().buffer : undefined);
    const snapshot = await client.readTextSnapshot(binding, 7);
    expect(snapshot.bytes).toEqual(bytes);
    expect(snapshot.lease.baseVersion).toBe('base');
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'begin_text_read', 'read_document_bytes', 'retain_text_baseline', 'end_document_read',
    ]);
    await client.releaseBaseline(binding, snapshot.lease.baseVersion);
    expect(call.mock.calls.at(-1)).toEqual(['release_text_baseline', { ...binding, baseVersion: 'base' }, undefined]);
  });

  it('reads consecutive binary ranges of at most one MiB', async () => {
    const sizeBytes = 1024 * 1024 + 3;
    const { call, client } = setup(async (name, args) => {
      if (name === 'begin_text_read') return { ...lease, sizeBytes };
      if (name === 'read_document_bytes') {
        const { offset, length } = args as { offset: number; length: number };
        return new Uint8Array(length).fill(offset === 0 ? 65 : 66).buffer;
      }
    });
    const snapshot = await client.readTextSnapshot(binding, 7);
    expect(snapshot.bytes.length).toBe(sizeBytes);
    expect([...snapshot.bytes.slice(-3)]).toEqual([66, 66, 66]);
    expect(call.mock.calls.filter(([name]) => name === 'read_document_bytes').map(([, args]) => args)).toEqual([
      { readToken: 'read', offset: 0, length: 1024 * 1024 },
      { readToken: 'read', offset: 1024 * 1024, length: 3 },
    ]);
  });

  it.each([true, false])('permits HTML above the general text cap with writable=%s', async writable => {
    const sizeBytes = 5 * 1024 * 1024 + 1;
    const { call, client } = setup(async (name, args) => {
      if (name === 'begin_text_read') return { ...lease, sizeBytes, writable };
      if (name === 'read_document_bytes') return new ArrayBuffer((args as { length: number }).length);
    });
    await expect(client.readTextSnapshot(binding, 7, undefined, 'markdown')).rejects.toThrow('TEXT_READ_INVALID');
    expect(call.mock.calls.map(([name]) => name)).toEqual(['begin_text_read', 'end_document_read']);
    const result = await client.readTextSnapshot(binding, 7, undefined, 'html');
    expect(result.bytes.length).toBe(sizeBytes);
    expect(result.lease.writable).toBe(writable);
  });

  it('requires explicit opt-in and a read-only lease above the HTML editing cap', async () => {
    const over = 50 * 1024 * 1024 + 1;
    const guarded = setup(async () => ({ ...lease, sizeBytes: over, writable: false }));
    await expect(guarded.client.readTextSnapshot(binding, 7, undefined, 'html')).rejects.toThrow('TEXT_READ_INVALID');
    expect(guarded.call.mock.calls.map(([name]) => name)).toEqual(['begin_text_read', 'end_document_read']);
    for (const invalid of [{ sizeBytes: over, writable: true }, { sizeBytes: 200 * 1024 * 1024 + 1, writable: false }]) {
      const invalidClient = setup(async () => ({ ...lease, ...invalid })).client;
      await expect(invalidClient.readTextSnapshot(binding, 7, undefined, 'html', true)).rejects.toThrow('TEXT_READ_INVALID');
    }
  });

  it('releases a late read lease after cancellation without retaining its baseline', async () => {
    const begin = deferred<TextReadLease>();
    const { call, client } = setup(async name => name === 'begin_text_read' ? begin.promise : undefined);
    const abort = new AbortController();
    const reading = client.readTextSnapshot(binding, 7, abort.signal);
    abort.abort(); begin.resolve(lease);
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(call.mock.calls.map(([name]) => name)).toEqual(['begin_text_read', 'end_document_read']);
  });

  it('cleans up a retained baseline when cancellation arrives with the retain acknowledgement', async () => {
    const abort = new AbortController();
    const { call, client } = setup(async name => {
      if (name === 'begin_text_read') return lease;
      if (name === 'retain_text_baseline') abort.abort();
    });
    await expect(client.readTextSnapshot(binding, 7, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'begin_text_read', 'retain_text_baseline', 'release_text_baseline', 'end_document_read',
    ]);
  });

  it('attempts baseline release if the retain acknowledgement is lost', async () => {
    const { call, client } = setup(async name => {
      if (name === 'begin_text_read') return lease;
      if (name === 'retain_text_baseline') throw new Error('lost IPC reply');
    });
    await expect(client.readTextSnapshot(binding, 7)).rejects.toMatchObject({ error: { code: 'NATIVE_FAILED' } });
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'begin_text_read', 'retain_text_baseline', 'release_text_baseline', 'end_document_read',
    ]);
  });

  it('accepts valid JSON bytes for a text snapshot and retains the same baseline', async () => {
    const bytes = new TextEncoder().encode('中文 😀');
    const { call, client } = setup(async name => name === 'begin_text_read' ? { ...lease, sizeBytes: bytes.length }
      : name === 'read_document_bytes' ? Array.from(bytes) : undefined);
    await expect(client.readTextSnapshot(binding, 7)).resolves.toMatchObject({ bytes });
    expect(call.mock.calls.map(([name]) => name)).toEqual([
      'begin_text_read', 'read_document_bytes', 'retain_text_baseline', 'end_document_read',
    ]);
  });

  it('rejects truncated or invalid byte reads and ends the lease without keeping an invalid buffer', async () => {
    for (const reply of [new ArrayBuffer(1), [65], [65, 256]]) {
      const { call, client } = setup(async name => name === 'begin_text_read' ? { ...lease, sizeBytes: 2 }
        : name === 'read_document_bytes' ? reply : undefined);
      await expect(client.readTextSnapshot(binding, 7)).rejects.toThrow();
      expect(call.mock.calls.map(([name]) => name)).toEqual(['begin_text_read', 'read_document_bytes', 'end_document_read']);
    }
  });

  it('rejects another document/generation or an invalid capacity reply before reading', async () => {
    for (const invalid of [{ documentId: 'B' }, { generation: 8 }, { sizeBytes: -1 }, { sizeBytes: 5 * 1024 * 1024 + 1 }]) {
      const { call, client } = setup(async name => name === 'begin_text_read' ? { ...lease, ...invalid } : undefined);
      await expect(client.readTextSnapshot(binding, 7)).rejects.toThrow('TEXT_READ_INVALID');
      expect(call.mock.calls.map(([name]) => name)).toEqual(['begin_text_read', 'end_document_read']);
    }
  });

  it('uploads an isolated raw binary copy with the exact native headers', async () => {
    const pending = { status: 'pending', documentId: 'A', saveOperationId: 'op', saveToken: 'save', receivedBytes: 3 };
    const { call, client } = setup(async () => pending);
    const bytes = new Uint8Array([65, 66, 67]);
    const saving = client.writeSaveChunk('save', 1024, bytes);
    bytes.fill(0);
    expect(await saving).toEqual(pending);
    expect(call.mock.calls[0]).toEqual(['write_document_save_chunk', new Uint8Array([65, 66, 67]), {
      headers: { 'x-save-token': 'save', 'x-save-offset': '1024' },
    }]);
  });

  it('rejects invalid chunks before invoking native code', async () => {
    const { call, client } = setup(async () => undefined);
    for (const [offset, bytes] of [[-1, new Uint8Array(1)], [0.5, new Uint8Array(1)], [0, new Uint8Array(0)],
      [0, new Uint8Array(1024 * 1024 + 1)]] as const) await expect(client.writeSaveChunk('save', offset, bytes)).rejects.toThrow('SAVE_CHUNK_INVALID');
    expect(call).not.toHaveBeenCalled();
  });

  it('preserves conflict/failed/unknown results without confusing them with successful saves', async () => {
    const request: SaveBeginRequest = { ...binding, saveOperationId: 'op', bufferRevision: 3, baseVersion: 'base',
      byteLength: 0, sha256: '0'.repeat(64), overwriteConflictToken: null };
    for (const result of [
      { status: 'conflict', documentId: 'A', saveOperationId: 'op', conflictToken: 'grant', disk: lease.disk },
      { status: 'failed', documentId: 'A', saveOperationId: 'op', error: { code: 'DISK_FULL' } },
      { status: 'unknown', documentId: 'A', saveOperationId: 'op' },
    ]) {
      const { client } = setup(async () => result);
      expect(await client.beginSave(request)).toEqual(result);
      expect(await client.querySave(binding, 'op')).toEqual(result);
    }
  });

  it('owns resources independently from content reads and transfers the original baseline explicitly', async () => {
    const transferBinding = { documentId: 'a'.repeat(64), registrationId: crypto.randomUUID() };
    const previous = crypto.randomUUID(), base = crypto.randomUUID(), operationId = crypto.randomUUID();
    const { call, client } = setup(async name => name === 'open_document_resources'
      ? { documentId: 'A', resourceScopeToken: 'resources', generation: 7 } : name === 'transfer_text_baseline'
        ? { ...transferBinding, operationId, previousRegistrationId: previous, baseVersion: base, status: 'transferred' } : undefined);
    const resources = await client.openResources(binding, 7);
    await client.endRead('read');
    await client.transferBaseline(transferBinding, previous, base, operationId);
    await client.closeResources(resources.resourceScopeToken);
    expect(call.mock.calls).toEqual([
      ['open_document_resources', { ...binding, generation: 7 }, undefined],
      ['end_document_read', { readToken: 'read' }, undefined],
      ['transfer_text_baseline', { request: { ...transferBinding, previousRegistrationId: previous, baseVersion: base, operationId } }],
      ['close_document_resources', { resourceScopeToken: 'resources' }, undefined],
    ]);
  });
});
