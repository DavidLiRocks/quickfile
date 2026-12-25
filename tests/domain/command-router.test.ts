import { describe, it, expect, vi } from 'vitest';
import { CommandRouter } from '../../src/app/command-router';
import type { NativeClient } from '../../src/native/client';
import { deferred, registration } from './helpers';

describe('product command routing', () => {
  it('coalesces native/keyboard echoes without closing the next document', () => {
    const calls: string[] = []; let time = 0;
    const router = new CommandRouter({ open: () => calls.push('open'), close: () => calls.push('close'), pin: () => calls.push('pin') }, () => time);
    router.dispatch({ command: 'close', operationId: 'key' }, 'keyboard');
    time = 10; expect(router.dispatch({ command: 'close', operationId: 'menu' }, 'native')).toBe(true);
    expect(router.dispatch({ command: 'bold', operationId: 'editor' }, 'native')).toBe(false);
    time = 20; router.dispatch({ command: 'close', operationId: 'key2' }, 'keyboard');
    time = 30; router.dispatch({ command: 'close', operationId: 'key2' }, 'keyboard');
    time = 500; router.dispatch({ command: 'close', operationId: 'menu2' }, 'native');
    expect(calls).toEqual(['close', 'close', 'close']);
  });

  it('reveals only the latest line after bulk publication disposes the source renderer', async () => {
    const router = new CommandRouter({ open() {}, close() {}, pin() {} });
    const source = new AbortController(), first = deferred(), target = registration('B', 'code');
    const revealLine = vi.fn(async () => {});
    router.configureLinks({
      begin() {}, resolve: operation => operation(), revealLine,
      async resolveIntent(_token, linkId) {
        if (linkId === 'first') await first.promise;
        source.abort();
        return target;
      },
    });
    const links = router.links({
      registerLink: async (_token: string, linkId: string) => ({ kind: 'local', linkId, lineNumber: linkId === 'first' ? 10 : 20 }),
      issueLinkGesture: async () => crypto.randomUUID(),
    } as unknown as NativeClient, {
      documentId: 'A', generation: 1, signal: source.signal, publish() {}, resources: { own() {}, async dispose() {} },
    }, () => !source.signal.aborted);
    const a = await links.registerLink('read', 'first'), b = await links.registerLink('read', 'second');
    router.beginLinkIntent();
    const pending = links.resolveDocumentLink('read', a.linkId, await links.issueLinkGesture('read', a.linkId));
    router.beginLinkIntent();
    await links.resolveDocumentLink('read', b.linkId, await links.issueLinkGesture('read', b.linkId));
    first.resolve(); await pending;
    expect(revealLine).toHaveBeenCalledExactlyOnceWith(target, 20);
  });
});
