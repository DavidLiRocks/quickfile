import { afterEach, expect, it, vi } from 'vitest';
import { AppController } from '../../src/app/controller';
import { DocumentStore } from '../../src/app/document-store';
import { defaultLayout } from '../../src/domain/document';
import { sessionContent } from '../../src/session/snapshot';
import { readerError } from '../../src/domain/errors';
import { deferred, register, registration, ticks } from './helpers';

afterEach(() => vi.unstubAllGlobals());

it('awaits close listener registration before native restore replays a startup quit', async () => {
  const listening = deferred<() => void>();
  let receive: (id: string) => void;
  const requestClose = vi.fn(async () => {});
  const client = {
    onDrop: async () => () => {}, onCommand: async () => () => {},
    onClose: async (handler: typeof receive) => {
      const unlisten = await listening.promise;
      receive = handler;
      return unlisten;
    },
    restoreSession: vi.fn(async () => {
      receive('early-quit');
      throw new Error('Session unavailable');
    }),
  };
  const shell = { showError: vi.fn(), showNotice: vi.fn() };
  const app: AppController = Object.assign(Object.create(AppController.prototype), {
    client, shell, options: {}, cleanups: [], requestClose,
  });
  const startup = app.initialize();
  await ticks();
  expect(client.restoreSession).not.toHaveBeenCalled();
  listening.resolve(() => {});
  await startup;
  expect(requestClose).toHaveBeenCalledExactlyOnceWith('early-quit');
  expect(shell.showError).toHaveBeenCalledOnce();
});

it.each([0, 12])('leaves the native placement intact for fresh and saved sessions (revision %i)', async revision => {
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 768 });
  const layout = { ...defaultLayout(), windowHeight: 704 };
  const store = new DocumentStore();
  const client = {
    onDrop: vi.fn(async () => () => {}), onClose: vi.fn(async () => () => {}), onCommand: vi.fn(async () => () => {}),
    restoreSession: vi.fn(async () => ({ snapshot: { ...sessionContent(store.getSnapshot()), revision, layout }, references: [] })),
    setWindowSize: vi.fn(async () => {}), saveSession: vi.fn(async () => {}),
  };
  const shell = { searchMembershipChanged: vi.fn(), setInitialized: vi.fn(), render: vi.fn(), showError: vi.fn(), showNotice: vi.fn() };
  const app: AppController = Object.assign(Object.create(AppController.prototype), {
    store, client, shell, options: {}, cleanups: [], pendingDrops: [], initialized: false,
  });
  await app.initialize();
  expect(client.setWindowSize).not.toHaveBeenCalled();
  expect(shell.showError).not.toHaveBeenCalled();
});

it('flush saves the actual CSS viewport rather than an outer frame size', async () => {
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 704, outerWidth: 1180, outerHeight: 736 });
  const store = new DocumentStore(), flush = vi.fn(async () => {});
  const app: AppController = Object.assign(Object.create(AppController.prototype), {
    store, initialized: true, host: { capture: () => null }, coordinator: { flush },
  });
  await app.flush();
  expect(store.getSnapshot().layout).toMatchObject({ windowWidth: 1180, windowHeight: 704 });
  expect(flush).toHaveBeenCalledOnce();
});

it('shows a session restoration warning and still restores the active reader', async () => {
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 768 });
  const store = new DocumentStore(register(['A']));
  const warning = readerError('SESSION_CORRUPT', 'restore-session');
  const client = {
    onDrop: vi.fn(async () => () => {}), onClose: vi.fn(async () => () => {}), onCommand: vi.fn(async () => () => {}),
    restoreSession: vi.fn(async () => ({ snapshot: { ...sessionContent(store.getSnapshot()), revision: 12 }, references: [registration('A')], warning })),
    saveSession: vi.fn(async () => {}),
  };
  const shell = { searchMembershipChanged: vi.fn(), setInitialized: vi.fn(), render: vi.fn(), showError: vi.fn(), resetReader: vi.fn(), showNotice: vi.fn() };
  const host = { activate: vi.fn(async () => {}) };
  const app: AppController = Object.assign(Object.create(AppController.prototype), {
    store, client, shell, host, options: {}, registry: { has: () => true }, hostGeneration: -1,
    cleanups: [], pendingDrops: [], initialized: false,
  });
  await app.initialize();
  expect(shell.showError).toHaveBeenCalledExactlyOnceWith(warning);
  expect(host.activate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'A' }), expect.any(Number));
  expect(shell.showNotice).not.toHaveBeenCalled();
  expect(app.getSnapshot().activeDocumentId).toBe('A');
});
