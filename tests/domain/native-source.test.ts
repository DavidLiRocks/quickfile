import { describe, expect, it, vi } from 'vitest';
import { nativeDocumentSource } from '../../src/app/native-document-source';
import { createNativeClient, type Invoke, type ReadLease } from '../../src/native/client';
import { NativeResourceScope } from '../../src/resources/scope';
import * as dataImages from '../../src/resources/data-image';
import { LIMITS } from '../../src/domain/limits';
import { deferred, register, ticks } from './helpers';

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const dataPng = 'data:image/png;base64,' + Buffer.from(png).toString('base64');
const { parseDataImage } = dataImages;
const lease: ReadLease = { readToken: 'read', documentId: 'A', generation: 1, kind: 'markdown', sizeBytes: 12, modifiedMs: 0, resourceRootLabel: 'sample' };

describe('native client and authorized source lifecycle', () => {
  it('does not request a PDF lease when a version switch is cancelled while the source loads', async () => {
    const invoke = vi.fn();
    const source = nativeDocumentSource(createNativeClient(invoke as Invoke), vi.fn());
    const entry = { ...register(['A']).documents[0], kind: 'pdf' as const, registrationId: 'owner' };
    const abort = new AbortController();
    const opening = source.open(entry, { generation: 1, signal: abort.signal, historyVersion: 2 });
    abort.abort();
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects a history read without a registration before requesting native bytes', async () => {
    const invoke = vi.fn();
    const source = nativeDocumentSource(createNativeClient(invoke as Invoke), vi.fn());
    const entry = { ...register(['A']).documents[0], kind: 'pdf' as const, registrationId: undefined };
    await expect(source.open(entry, { generation: 1, signal: new AbortController().signal, historyVersion: 2 }))
      .rejects.toThrow('REGISTRATION_REQUIRED');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('binds an archived PDF to its registration and uses the original range and release commands', async () => {
    const invoke = vi.fn().mockResolvedValueOnce({ ...lease, kind: 'pdf' }).mockResolvedValueOnce([255, 0]);
    const source = nativeDocumentSource(createNativeClient(invoke as Invoke), vi.fn());
    const entry = { ...register(['A']).documents[0], kind: 'pdf' as const, registrationId: 'owner' };
    const signal = new AbortController().signal;
    const read = await source.open(entry, { generation: 1, signal, historyVersion: 2 });
    expect(new Uint8Array(await read.document.readRange(0, 2, signal))).toEqual(new Uint8Array([255, 0]));
    await read.dispose();
    expect(invoke.mock.calls).toEqual([
      ['begin_document_read', { documentId: entry.id, generation: 1, history: { registrationId: 'owner', version: 2 } }],
      ['read_document_bytes', { readToken: 'read', offset: 0, length: 2 }],
      ['end_document_read', { readToken: 'read' }],
    ]);
  });

  it('keeps raw document reads and accepts JSON bytes for a resource read', async () => {
    const raw = new Uint8Array([1, 2, 3]).buffer;
    const invoke = vi.fn().mockResolvedValueOnce(raw).mockResolvedValueOnce([0, 128, 255]);
    const client = createNativeClient(invoke as Invoke);
    await expect(client.readRange('read', 0, 3)).resolves.toBe(raw);
    expect(new Uint8Array(await client.readResource('resource', 5, 3))).toEqual(new Uint8Array([0, 128, 255]));
    expect(invoke.mock.calls).toEqual([
      ['read_document_bytes', { readToken: 'read', offset: 0, length: 3 }],
      ['read_resource_bytes', { resourceToken: 'resource', offset: 5, length: 3 }],
    ]);
  });

  it('rejects malformed replies and oversized ranges before producing a buffer', async () => {
    const invoke = vi.fn();
    const client = createNativeClient(invoke as Invoke);
    for (const invalid of ['0', -1, 256, 1.5, null]) {
      invoke.mockResolvedValueOnce([invalid]);
      await expect(client.readRange('read', 0, 1)).rejects.toThrow('IPC_BINARY_REQUIRED');
    }
    invoke.mockResolvedValueOnce(Array(1)).mockResolvedValueOnce(new Uint8Array([1]));
    await expect(client.readRange('read', 0, 1)).rejects.toThrow('IPC_BINARY_REQUIRED');
    await expect(client.readRange('read', 0, 1)).rejects.toThrow('IPC_BINARY_REQUIRED');
    invoke.mockResolvedValueOnce([1, 2]).mockResolvedValueOnce(new ArrayBuffer(0)).mockResolvedValueOnce([]);
    await expect(client.readResource('resource', 0, 1)).rejects.toThrow('FILE_CHANGED');
    await expect(client.readRange('read', 0, 1)).rejects.toThrow('FILE_CHANGED');
    await expect(client.readRange('read', 0, 0)).resolves.toEqual(new ArrayBuffer(0));
    invoke.mockResolvedValueOnce(new ArrayBuffer(LIMITS.readRangeBytes + 1));
    await expect(client.readRange('read', 0, LIMITS.readRangeBytes + 1)).rejects.toThrow('FILE_CHANGED');
  });

  it('releases a lease returned after its open was cancelled', async () => {
    const begin = deferred<ReadLease>();
    const calls: string[] = [];
    const invoke = vi.fn(async (command: string) => { calls.push(command); return command === 'begin_document_read' ? begin.promise : undefined; });
    const source = nativeDocumentSource(createNativeClient(invoke as Invoke), vi.fn());
    const abort = new AbortController();
    const opening = source.open(register(['A']).documents[0], { generation: 1, signal: abort.signal });
    await vi.waitFor(() => expect(calls).toEqual(['begin_document_read']));
    abort.abort(); begin.resolve(lease);
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toEqual(['begin_document_read', 'end_document_read']);
    expect(source.scopeFor('read')).toBeUndefined();
  });

  it('cancels in-flight bytes, removes resource scope and ends a lease exactly once', async () => {
    const read = deferred<ArrayBuffer>();
    const invoke = vi.fn(async (command: string) => command === 'begin_document_read' ? lease
      : command === 'read_document_bytes' ? read.promise : undefined);
    const source = nativeDocumentSource(createNativeClient(invoke as Invoke), vi.fn());
    const abort = new AbortController();
    const authorized = await source.open(register(['A']).documents[0], { generation: 1, signal: abort.signal });
    const pending = authorized.document.readRange(0, 3, new AbortController().signal);
    abort.abort(); read.resolve(new ArrayBuffer(3));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await authorized.dispose(); await ticks();
    expect(invoke.mock.calls.filter(([command]) => command === 'end_document_read')).toHaveLength(1);
    expect(source.scopeFor('read')).toBeUndefined();
  });
});

describe('passive image decoding and resource ownership', () => {
  function pendingScope() {
    const first = deferred<ArrayBuffer>();
    let reads = 0;
    const invoke = vi.fn(async (command: string) => {
      if (command === 'resolve_resource') return { resourceId: 'shared', resourceToken: 'token', mime: 'image/png', role: 'image', sizeBytes: png.length };
      if (command === 'read_resource_bytes') { reads += 1; return reads === 1 ? first.promise : png.slice().buffer; }
      throw new Error('Unexpected command');
    });
    const scope = new NativeResourceScope(createNativeClient(invoke as Invoke), 'read', new AbortController().signal, vi.fn());
    return { scope, first, invoke };
  }

  it('cancels only the pending key, retries it, and ignores the earlier late bytes', async () => {
    const { scope, first, invoke } = pendingScope();
    const abort = new AbortController();
    const cancelled = scope.resolve('shared.png', null, abort.signal); await ticks();
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const retry = await scope.resolve('shared.png');
    expect(retry.url).toMatch(/^blob:/);
    first.resolve(png.slice().buffer); await ticks();
    expect((await scope.resolve('shared.png')).url).toBe(retry.url);
    expect(invoke.mock.calls.filter(([command]) => command === 'read_resource_bytes')).toHaveLength(2);
    await scope.dispose();
  });

  it('does not let one concurrent consumer cancel the other or poison a successful cache', async () => {
    const { scope, first, invoke } = pendingScope();
    const abort = new AbortController();
    const cancelled = scope.resolve('shared.png', null, abort.signal);
    const retained = scope.resolve('./shared.png'); await ticks();
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    first.resolve(png.slice().buffer);
    const result = await retained;
    expect((await scope.resolve('shared.png')).url).toBe(result.url);
    expect(invoke.mock.calls.filter(([command]) => command === 'read_resource_bytes')).toHaveLength(1);
    await scope.dispose();
  });

  it('evicts failed reads so retrying the same resource can succeed', async () => {
    const { scope, first, invoke } = pendingScope();
    const failed = scope.resolve('shared.png'); await ticks();
    first.reject(new Error('FILE_CHANGED'));
    await expect(failed).rejects.toThrow();
    expect((await scope.resolve('shared.png')).url).toMatch(/^blob:/);
    expect(invoke.mock.calls.filter(([command]) => command === 'read_resource_bytes')).toHaveLength(2);
    await scope.dispose();
  });
  it('accepts sniffed base64 raster and percent-encoded UTF-8 SVG, rejecting active MIME and false declarations', () => {
    expect(parseDataImage(dataPng).bytes).toEqual(png);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>中文</text></svg>';
    expect(new TextDecoder().decode(parseDataImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)).bytes)).toBe(svg);
    for (const data of ['data:text/html;base64,PHNjcmlwdD4=', 'data:image/png;base64,PHNjcmlwdD4=',
      'data:image/jpeg;base64,' + Buffer.from(png).toString('base64'), 'data:image/png;base64,%%%%',
      'data:image/svg+xml,%zz', 'https://example.org/a.png']) expect(() => parseDataImage(data)).toThrow();
  });

  it('rejects decoded image bytes above 20 MiB before minting a URL', () => {
    const bytes = new Uint8Array(LIMITS.resourceBytes + 1); bytes.set(png);
    expect(() => parseDataImage('data:image/png;base64,' + Buffer.from(bytes).toString('base64')))
      .toThrow(expect.objectContaining({ error: expect.objectContaining({ code: 'RESOURCE_BUDGET' }) }));
  });

  it('deduplicates image reads and retains a shared Blob until the final consumer releases it', async () => {
    const invoke = vi.fn(async (command: string) => {
      if (command === 'resolve_resource') return { resourceId: 'image', resourceToken: 'resource', mime: 'image/png', role: 'image', sizeBytes: png.byteLength };
      if (command === 'read_resource_bytes') return png.slice().buffer;
      throw new Error('Unexpected command');
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const scope = new NativeResourceScope(createNativeClient(invoke as Invoke), 'read', new AbortController().signal, vi.fn());
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([scope.acquireImage('image.png', signal), scope.acquireImage('./image.png', signal)]);
    expect(a.url).toBe(b.url); expect(a.url.startsWith('blob:')).toBe(true);
    expect(invoke.mock.calls.filter(([command]) => command === 'read_resource_bytes')).toHaveLength(1);
    a.dispose(); expect(revoke).not.toHaveBeenCalled();
    b.dispose(); b.dispose(); expect(revoke).toHaveBeenCalledTimes(1);
    await scope.dispose(); expect(revoke).toHaveBeenCalledTimes(1); revoke.mockRestore();
  });

  it('mints data images locally, releases cached URLs and continues cleanup after failures', async () => {
    const invoke = vi.fn(async () => { throw new Error('Data must not invoke native IO'); });
    const errors = vi.fn(), order: number[] = [];
    const scope = new NativeResourceScope(createNativeClient(invoke as Invoke), 'read', new AbortController().signal, errors);
    const image = await scope.acquireImage(dataPng, new AbortController().signal);
    expect(image.url).toMatch(/^blob:/); expect(image.decodedNodes).toBe(1);
    image.dispose();
    scope.own(() => { order.push(1); });
    scope.own(() => { order.push(2); throw new Error('cleanup'); });
    scope.own(() => { order.push(3); });
    await scope.dispose(); await scope.dispose();
    expect(order).toEqual([3, 2, 1]); expect(errors).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('skips a cancelled inline decode and shares a single decode on retry', async () => {
    const parse = vi.spyOn(dataImages, 'parseDataImage');
    const invoke = vi.fn(async () => { throw new Error('Data must not invoke native IO'); });
    const scope = new NativeResourceScope(createNativeClient(invoke as Invoke), 'read', new AbortController().signal, vi.fn());
    const abort = new AbortController();
    try {
      const cancelled = scope.resolve(dataPng, null, abort.signal);
      await Promise.resolve();
      abort.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });

      const [first, second] = await Promise.all([scope.resolve(dataPng), scope.resolve(dataPng)]);
      expect(first.url).toMatch(/^blob:/);
      expect(second.url).toBe(first.url);
      expect(parse).toHaveBeenCalledOnce();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
      await scope.dispose();
    }
  });
});
