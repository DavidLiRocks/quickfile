import { afterEach, expect, it, vi } from 'vitest';
import { AppController } from '../../src/app/controller';
import { DocumentStore } from '../../src/app/document-store';
import { defaultLayout } from '../../src/domain/document';
import { sessionContent } from '../../src/session/snapshot';
import { readerError, ReaderFailure } from '../../src/domain/errors';
import { register, registration } from './helpers';

afterEach(() => vi.unstubAllGlobals());

it.each([0, 12])('requests a centered screen-filling startup for fresh and saved sessions (revision %i)', async revision => {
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
  // The native host chooses the work area; prior sizes are fallback values only.
  expect(client.setWindowSize).toHaveBeenCalledExactlyOnceWith(1180, revision ? 704 : 800, true);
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

it('a window geometry timeout reports WINDOW_FAILED and still restores the active reader', async () => {
  vi.stubGlobal('window', { innerWidth: 1180, innerHeight: 768 });
  const store = new DocumentStore(register(['A']));
  const timeout = readerError('WINDOW_FAILED', 'restore-window');
  const client = {
    onDrop: vi.fn(async () => () => {}), onClose: vi.fn(async () => () => {}), onCommand: vi.fn(async () => () => {}),
    restoreSession: vi.fn(async () => ({ snapshot: { ...sessionContent(store.getSnapshot()), revision: 12 }, references: [registration('A')] })),
    setWindowSize: vi.fn(async () => { throw new ReaderFailure(timeout); }), saveSession: vi.fn(async () => {}),
  };
  const shell = { searchMembershipChanged: vi.fn(), setInitialized: vi.fn(), render: vi.fn(), showError: vi.fn(), resetReader: vi.fn(), showNotice: vi.fn() };
  const host = { activate: vi.fn(async () => {}) };
  const app: AppController = Object.assign(Object.create(AppController.prototype), {
    store, client, shell, host, options: {}, registry: { has: () => true }, hostGeneration: -1,
    cleanups: [], pendingDrops: [], initialized: false,
  });
  await app.initialize();
  expect(shell.showError).toHaveBeenCalledExactlyOnceWith(timeout);
  expect(host.activate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'A' }), expect.any(Number));
  expect(shell.showNotice).not.toHaveBeenCalled();
  expect(app.getSnapshot().activeDocumentId).toBe('A');
});
