import { describe, expect, it, vi } from 'vitest';
import type { FullscreenState } from '../../src/native/desktop-client';
import type { FullscreenTarget } from '../../src/app/fullscreen-coordinator';
import { deferred, fullscreenFixture, nativeState, ticks } from './helpers';

const A: FullscreenTarget = { documentId: 'A', generation: 1, bufferRevision: 1 };
describe('reader fullscreen state machine', () => {
  it('waits for the exact complete preview and confirmed native window before marking active', async () => {
    const f = fullscreenFixture(), preview = deferred<FullscreenTarget>(), native = deferred<FullscreenState>();
    f.workspace.ensurePreview.mockReturnValueOnce(preview.promise); f.client.setReaderFullscreen.mockReturnValueOnce(native.promise);
    const entering = f.coordinator.enter(); await ticks();
    expect(f.coordinator.state.phase).toBe('preparing'); expect(f.workspace.showPreviewOnly).toHaveBeenCalledTimes(1);
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled(); expect(f.workspace.activate).not.toHaveBeenCalled();
    preview.resolve(A); await ticks();
    expect(f.coordinator.state.phase).toBe('entering'); expect(f.coordinator.state.active).toBe(false);
    native.resolve(nativeState(true, 'native-1')); expect(await entering).toBe(true);
    expect(f.workspace.activate).toHaveBeenCalledTimes(1); expect(f.coordinator.state.phase).toBe('active');
  });
  it('cancels a preview that ignores AbortSignal, restores source layout, and ignores its late result', async () => {
    const f = fullscreenFixture(), preview = deferred<FullscreenTarget>(); f.workspace.ensurePreview.mockReturnValueOnce(preview.promise);
    const entering = f.coordinator.enter(); await ticks();
    const signal = f.workspace.ensurePreview.mock.calls[0][1];
    expect(f.coordinator.handleEscape()).toBe(true); expect(signal.aborted).toBe(true);
    await f.coordinator.whenSettled(); expect(await entering).toBe(false);
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled(); expect(f.workspace.restore).toHaveBeenCalledTimes(1);
    expect(f.workspace.restore.mock.calls[0][0]).toMatchObject({ mode: 'source', selection: [2, 5], focus: 'editor', ratio: 0.42 });
    preview.resolve(A); await ticks(); expect(f.workspace.activate).not.toHaveBeenCalled(); expect(f.coordinator.state.phase).toBe('normal');
  });
  it('serializes rapid enter/exit through a pending native transition and never activates cancelled enter', async () => {
    const f = fullscreenFixture(), native = deferred<FullscreenState>(); f.client.setReaderFullscreen.mockReturnValueOnce(native.promise);
    const entering = f.coordinator.enter(); await ticks();
    const exiting = f.coordinator.exit('external-open'); await ticks();
    expect(f.client.setReaderFullscreen).toHaveBeenCalledTimes(1);
    f.emit(nativeState(true)); native.resolve(nativeState(true, 'native-1'));
    expect(await exiting).toBe(true); expect(await entering).toBe(false);
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false]);
    expect(f.workspace.activate).not.toHaveBeenCalled(); expect(f.workspace.restore).toHaveBeenCalledTimes(1);
  });
  it('coalesces duplicate enter, handles a double toggle, and deduplicates operation ids', async () => {
    const f = fullscreenFixture(), preview = deferred<FullscreenTarget>(); f.workspace.ensurePreview.mockReturnValueOnce(preview.promise);
    const one = f.coordinator.enter('menu-1'), two = f.coordinator.enter('menu-1'), three = f.coordinator.enter();
    await ticks(); expect(f.workspace.ensurePreview).toHaveBeenCalledTimes(1);
    preview.resolve(A); expect(await one).toBe(true); expect(await two).toBe(true); expect(await three).toBe(true);
    await f.coordinator.toggle('same'); await f.coordinator.toggle('same'); expect(f.coordinator.state.phase).toBe('normal');
    expect(f.client.setReaderFullscreen).toHaveBeenCalledTimes(2);
    const g = fullscreenFixture(), pending = deferred<FullscreenTarget>(); g.workspace.ensurePreview.mockReturnValueOnce(pending.promise);
    const enter = g.coordinator.toggle(); await ticks(); const exit = g.coordinator.toggle();
    expect(await exit).toBe(true); expect(await enter).toBe(false); expect(g.client.setReaderFullscreen).not.toHaveBeenCalled();
  });
  it('rechecks the latest buffer revision and does not treat a stale receipt as ready', async () => {
    const f = fullscreenFixture(), preview = deferred<FullscreenTarget>(); f.workspace.ensurePreview.mockReturnValueOnce(preview.promise);
    const entering = f.coordinator.enter(); await ticks();
    const latest = { ...A, bufferRevision: 2 }; f.current(latest); preview.resolve(A);
    expect(await entering).toBe(true);
    expect(f.workspace.ensurePreview.mock.calls.map(([target]) => target.bufferRevision)).toEqual([1, 2]);
    expect(f.workspace.activate.mock.calls[0][1]).toEqual(latest);
    const bad = fullscreenFixture(); bad.workspace.ensurePreview.mockResolvedValueOnce({ ...A, bufferRevision: 0 });
    expect(await bad.coordinator.enter()).toBe(false); expect(bad.client.setReaderFullscreen).not.toHaveBeenCalled();
    expect(bad.onError.mock.calls[0][0]).toMatchObject({ error: { code: 'PREVIEW_NOT_CURRENT' } });
  });
  it('cannot show an old document if selection changes during preparation or native enter', async () => {
    for (const boundary of ['preview', 'native']) {
      const f = fullscreenFixture(), preview = deferred<FullscreenTarget>(), native = deferred<FullscreenState>();
      if (boundary === 'preview') f.workspace.ensurePreview.mockReturnValueOnce(preview.promise);
      else f.client.setReaderFullscreen.mockReturnValueOnce(native.promise);
      const entering = f.coordinator.enter(); await ticks();
      f.current({ documentId: 'B', generation: 2, bufferRevision: 8 });
      if (boundary === 'preview') preview.resolve(A); else native.resolve(nativeState(true, 'native-1'));
      expect(await entering).toBe(false); expect(f.workspace.activate).not.toHaveBeenCalled();
      expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ sameDocument: false });
      expect(f.coordinator.state.phase).toBe('normal');
    }
  });
  it('exits on an explicit workspace change and before an external open/close/quit action', async () => {
    for (const reason of ['external-open', 'close-document', 'quit', 'workspace-change']) {
      const f = fullscreenFixture(); await f.coordinator.enter();
      const exited = reason === 'workspace-change' ? f.coordinator.workspaceChanged() : f.coordinator.exit(reason);
      expect(await exited).toBe(true); expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ reason, anchor: 'latest-anchor', sameDocument: true });
    }
  });
  it('gives one Escape priority over overlays and restores the newest reading anchor and original selection', async () => {
    const f = fullscreenFixture(); await f.coordinator.enter(); f.workspace.captureAnchor.mockReturnValue('scrolled-in-fullscreen');
    expect(f.coordinator.handleEscape()).toBe(true); expect(f.workspace.closeOverlays).toHaveBeenCalledTimes(1);
    await f.coordinator.whenSettled();
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false]);
    expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ anchor: 'scrolled-in-fullscreen', reason: 'escape' });
    expect(f.coordinator.handleEscape()).toBe(false);
  });
  it('converges opaque-iframe native Escape/system exit from the absolute state without a second toggle', async () => {
    const f = fullscreenFixture(); await f.coordinator.enter();
    f.emit(nativeState(false)); await f.coordinator.whenSettled();
    expect(f.workspace.closeOverlays).toHaveBeenCalledTimes(1);
    expect(f.client.setReaderFullscreen).toHaveBeenCalledTimes(1);
    expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ anchor: 'latest-anchor', reason: 'system-exit' });
    expect(f.coordinator.state.phase).toBe('normal');
  });
  it('leaves ordinary green-button/menu transitions alone, including workspace changes and Escape', async () => {
    const f = fullscreenFixture(); await f.coordinator.start(); await f.coordinator.whenSettled();
    f.emit(nativeState(true)); await f.coordinator.whenSettled();
    expect(f.coordinator.state).toMatchObject({ phase: 'normal', actual: true, active: false, desired: false, target: null });
    expect(f.coordinator.handleEscape()).toBe(false);
    expect(await f.coordinator.workspaceChanged()).toBe(true);
    expect(f.coordinator.state.actual).toBe(true);
    f.emit(nativeState(false)); await f.coordinator.whenSettled();
    expect(f.workspace.capture).not.toHaveBeenCalled();
    expect(f.workspace.closeOverlays).not.toHaveBeenCalled();
    expect(f.workspace.restore).not.toHaveBeenCalled();
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled();
  });
  it('borrows an existing fullscreen space and restores the workspace without leaving that space', async () => {
    const f = fullscreenFixture(); f.actual(true);
    await f.coordinator.start(); await f.coordinator.whenSettled();
    expect(f.workspace.showPreviewOnly).not.toHaveBeenCalled();
    expect(await f.coordinator.toggle()).toBe(true);
    expect(f.workspace.activate).toHaveBeenCalledTimes(1);
    f.emit(nativeState(true)); await f.coordinator.whenSettled();
    expect(f.coordinator.handleEscape()).toBe(true); await f.coordinator.whenSettled();
    expect(f.coordinator.state).toMatchObject({ phase: 'normal', actual: true, active: false });
    expect(f.workspace.restore).toHaveBeenCalledTimes(1);
    f.workspace.ensurePreview.mockRejectedValueOnce('PREVIEW_FAILED');
    expect(await f.coordinator.enter()).toBe(false);
    expect(f.workspace.restore).toHaveBeenCalledTimes(2);
    expect(await f.coordinator.dispose()).toBe(true);
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled();
  });
  it('does not immediately exit a native fullscreen window with no open document', async () => {
    const f = fullscreenFixture(null); f.actual(true);
    await f.coordinator.start(); await f.coordinator.whenSettled();
    expect(await f.coordinator.enter()).toBe(false);
    expect(f.coordinator.state.actual).toBe(true);
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled();
  });
  it('honors a native exit during borrowed Focus Mode and does not re-enter it', async () => {
    const f = fullscreenFixture(); f.actual(true);
    expect(await f.coordinator.enter()).toBe(true);
    f.emit(nativeState(false)); await f.coordinator.whenSettled();
    expect(f.coordinator.state).toMatchObject({ phase: 'normal', actual: false, active: false });
    expect(f.workspace.restore).toHaveBeenCalledTimes(1);
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled();
  });
  it('routes the window shortcut through native fullscreen, even when Focus Mode borrowed the space', async () => {
    const f = fullscreenFixture();
    f.coordinator.toggleWindow(); await f.coordinator.whenSettled();
    expect(f.coordinator.state).toMatchObject({ phase: 'normal', actual: true, active: false });
    expect(await f.coordinator.enter()).toBe(true);
    f.coordinator.toggleWindow(); await f.coordinator.whenSettled();
    expect(f.coordinator.state).toMatchObject({ phase: 'normal', actual: false, active: false });
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false]);
  });
  it('uses observations newer than initial query or setter replies and rejects obsolete operation completions', async () => {
    const f = fullscreenFixture(), initial = deferred<FullscreenState>(); f.client.getReaderFullscreenState.mockReturnValueOnce(initial.promise);
    const starting = f.coordinator.start(); await ticks(); f.emit(nativeState(true)); initial.resolve(nativeState(false));
    await starting; await f.coordinator.whenSettled();
    expect(f.coordinator.state).toMatchObject({ actual: true, active: false });
    const g = fullscreenFixture(), native = deferred<FullscreenState>(); g.client.setReaderFullscreen.mockReturnValueOnce(native.promise);
    const entering = g.coordinator.enter(); await ticks();
    g.emit(nativeState(true)); g.emit(nativeState(false)); native.resolve(nativeState(true, 'native-1'));
    expect(await entering).toBe(false); expect(g.workspace.activate).not.toHaveBeenCalled();
    const h = fullscreenFixture(); await h.coordinator.enter(); await h.coordinator.exit();
    h.emit(nativeState(true, 'native-1')); await h.coordinator.whenSettled();
    expect(h.coordinator.state.actual).toBe(false); expect(h.client.setReaderFullscreen).toHaveBeenCalledTimes(2);
  });
  it('does not claim fullscreen when native returns an unconfirmed response', async () => {
    const f = fullscreenFixture(); f.client.setReaderFullscreen.mockResolvedValueOnce(nativeState(true, 'native-1', false));
    expect(await f.coordinator.enter()).toBe(false);
    expect(f.coordinator.state.active).toBe(false); expect(f.workspace.activate).not.toHaveBeenCalled();
    expect(f.onError).toHaveBeenCalled();
    expect(await f.coordinator.exit()).toBe(true);
  });
  it('restores temporary layout after first preview/native enter failure and can retry', async () => {
    for (const boundary of ['preview', 'native']) {
      const f = fullscreenFixture();
      if (boundary === 'preview') f.workspace.ensurePreview.mockRejectedValueOnce('PREVIEW_FAILED');
      else f.client.setReaderFullscreen.mockRejectedValueOnce('WINDOW_NATIVE_TRANSITION_FAILED');
      expect(await f.coordinator.enter()).toBe(false); expect(f.workspace.restore).toHaveBeenCalledTimes(1);
      expect(f.coordinator.state.active).toBe(false); expect(f.onError).toHaveBeenCalled();
      expect(await f.coordinator.enter()).toBe(true);
    }
  });
  it('keeps the confirmed fullscreen exit reachable when exit fails and captures a fresh anchor on retry', async () => {
    const f = fullscreenFixture(); await f.coordinator.enter();
    f.client.setReaderFullscreen.mockRejectedValueOnce('WINDOW_NATIVE_TRANSITION_FAILED');
    expect(await f.coordinator.exit()).toBe(false);
    expect(f.coordinator.state).toMatchObject({ phase: 'failed', actual: true, confirmed: true, active: true });
    expect(f.workspace.restore).not.toHaveBeenCalled();
    f.workspace.captureAnchor.mockReturnValue('after-failed-exit');
    expect(await f.coordinator.exit()).toBe(true);
    expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ anchor: 'after-failed-exit' });
  });
  it('retains a busy exit intent until a system transition completes', async () => {
    const f = fullscreenFixture(); await f.coordinator.enter();
    f.client.setReaderFullscreen.mockRejectedValueOnce('WINDOW_BUSY'); expect(await f.coordinator.exit()).toBe(false);
    f.emit(nativeState(true)); await f.coordinator.whenSettled();
    expect(f.coordinator.state.phase).toBe('normal');
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false, false]);
  });
  it('serializes a new enter behind asynchronous layout restoration', async () => {
    const f = fullscreenFixture(), restore = deferred(); await f.coordinator.enter();
    f.workspace.restore.mockReturnValueOnce(restore.promise);
    const exiting = f.coordinator.exit(); await ticks(); const entering = f.coordinator.enter(); await ticks();
    expect(f.client.setReaderFullscreen).toHaveBeenCalledTimes(2);
    restore.resolve(); expect(await entering).toBe(true); expect(await exiting).toBe(false);
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false, true]);
  });
  it('does not report success after a restore/activate hook failure and permits recovery', async () => {
    const f = fullscreenFixture(); await f.coordinator.enter(); f.workspace.restore.mockRejectedValueOnce('RESTORE_FAILED');
    expect(await f.coordinator.exit()).toBe(false); expect(f.coordinator.state.phase).toBe('failed');
    expect(await f.coordinator.exit()).toBe(true);
    const g = fullscreenFixture(); g.workspace.activate.mockImplementationOnce(() => { throw 'ACTIVATE_FAILED'; });
    expect(await g.coordinator.enter()).toBe(false); expect(g.coordinator.state.active).toBe(false);
    expect(g.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false]);
  });
  it('handles no document, native uncertainty, failed disposal, and observer exceptions without false normal', async () => {
    const empty = fullscreenFixture(null); expect(await empty.coordinator.enter()).toBe(false); expect(empty.client.setReaderFullscreen).not.toHaveBeenCalled();
    const f = fullscreenFixture(); await f.coordinator.enter();
    f.client.setReaderFullscreen.mockRejectedValueOnce('WINDOW_FAILED'); f.client.getReaderFullscreenState.mockRejectedValueOnce('WINDOW_QUERY_TIMEOUT');
    expect(await f.coordinator.dispose()).toBe(false); expect(f.unlisten).not.toHaveBeenCalled();
    expect(f.coordinator.state).toMatchObject({ phase: 'failed', actual: null, active: false, confirmed: false });
    expect(await f.coordinator.dispose()).toBe(true); expect(f.unlisten).toHaveBeenCalledTimes(1);
    const g = fullscreenFixture(); g.onState.mockImplementation(() => { throw new Error('observer'); });
    expect(await g.coordinator.enter()).toBe(true); expect(await g.coordinator.dispose()).toBe(true);
  });
  it('can retry failed listener/query setup and does not leak the old listener', async () => {
    const f = fullscreenFixture(); f.client.onFullscreen.mockRejectedValueOnce('LISTEN_FAILED');
    expect(await f.coordinator.enter()).toBe(false); expect(await f.coordinator.enter()).toBe(true);
    const g = fullscreenFixture(); g.client.getReaderFullscreenState.mockRejectedValueOnce('WINDOW_QUERY_TIMEOUT');
    expect(await g.coordinator.enter()).toBe(false); expect(g.unlisten).toHaveBeenCalledTimes(1);
    expect(await g.coordinator.enter()).toBe(true); expect(g.client.onFullscreen).toHaveBeenCalledTimes(2);
  });
  it('uses the same state machine for PDF without a text revision and keeps a current enter after cancelled preparation', async () => {
    const pdf = { documentId: 'PDF', generation: 4, bufferRevision: null }, f = fullscreenFixture(pdf);
    expect(await f.coordinator.enter()).toBe(true); expect(f.workspace.activate.mock.calls[0][1]).toEqual(pdf);
    expect(await f.coordinator.exit()).toBe(true);
    const g = fullscreenFixture(), preview = deferred<FullscreenTarget>(); g.workspace.ensurePreview.mockReturnValueOnce(preview.promise);
    const first = g.coordinator.enter(); await ticks(); const exit = g.coordinator.exit(); const last = g.coordinator.enter();
    expect(await last).toBe(true); expect(await first).toBe(true); expect(await exit).toBe(false);
    preview.resolve(A); await ticks(); expect(g.workspace.activate).toHaveBeenCalledTimes(1);
    expect(g.client.setReaderFullscreen).toHaveBeenCalledTimes(1);
  });
  it('does not let a timed-out enter complete later after its compensating exit was busy', async () => {
    const f = fullscreenFixture();
    f.client.setReaderFullscreen.mockRejectedValueOnce('WINDOW_CONFIRM_TIMEOUT').mockRejectedValueOnce('WINDOW_BUSY');
    expect(await f.coordinator.enter()).toBe(false); expect(f.coordinator.state.phase).toBe('failed');
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false]);
    f.emit(nativeState(true)); await f.coordinator.whenSettled();
    expect(f.workspace.activate).not.toHaveBeenCalled(); expect(f.coordinator.state.phase).toBe('normal');
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false, false]);
  });
  it('finishes both enter and one Escape from confirmed events even when both IPC replies hang forever', async () => {
    const f = fullscreenFixture(), enterReply = deferred<FullscreenState>(), exitReply = deferred<FullscreenState>();
    f.client.setReaderFullscreen.mockReturnValueOnce(enterReply.promise).mockReturnValueOnce(exitReply.promise);
    const entering = f.coordinator.enter(); await ticks(); f.emit(nativeState(true));
    expect(await entering).toBe(true); expect(f.coordinator.state.active).toBe(true);
    expect(f.coordinator.handleEscape()).toBe(true); await ticks(); f.emit(nativeState(false));
    await f.coordinator.whenSettled(); expect(f.coordinator.state.phase).toBe('normal');
    expect(f.workspace.restore).toHaveBeenCalledTimes(1); expect(f.client.setReaderFullscreen).toHaveBeenCalledTimes(2);
    enterReply.reject('LATE_REPLY_FAILED'); exitReply.resolve(nativeState(false, 'native-2')); await ticks();
    expect(f.coordinator.state.phase).toBe('normal');
  });
  it('releases a cancelled hanging enter on the matching event and lets workspaceChanged restore without old activation', async () => {
    const f = fullscreenFixture(), enterReply = deferred<FullscreenState>(), exitReply = deferred<FullscreenState>();
    f.client.setReaderFullscreen.mockReturnValueOnce(enterReply.promise).mockReturnValueOnce(exitReply.promise);
    const entering = f.coordinator.enter(); await ticks(); const changed = f.coordinator.workspaceChanged();
    f.current({ documentId: 'B', generation: 2, bufferRevision: 3 });
    f.emit(nativeState(true, 'native-1')); await ticks();
    expect(f.client.setReaderFullscreen.mock.calls.map(([, full]) => full)).toEqual([true, false]);
    f.emit(nativeState(false, 'native-2')); expect(await changed).toBe(true); expect(await entering).toBe(false);
    expect(f.workspace.activate).not.toHaveBeenCalled(); expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ sameDocument: false });
    enterReply.resolve(nativeState(true, 'native-1')); exitReply.reject('LATE_REPLY_FAILED'); await ticks();
    expect(f.coordinator.state.phase).toBe('normal');
  });
  it('bounds missing replies and missing queries without pretending unknown state is normal', async () => {
    vi.useFakeTimers();
    try {
      const f = fullscreenFixture(A, { transitionTimeoutMs: 20, queryTimeoutMs: 10 });
      const hanging = deferred<FullscreenState>();
      f.client.setReaderFullscreen.mockReturnValue(hanging.promise);
      const entering = f.coordinator.enter(); await ticks();
      f.client.getReaderFullscreenState.mockReturnValue(hanging.promise);
      await vi.advanceTimersByTimeAsync(65); await ticks();
      expect(await entering).toBe(false);
      expect(f.coordinator.state).toMatchObject({ phase: 'failed', actual: null, confirmed: false, active: false });
      expect(f.onError.mock.calls[0][0]).toMatchObject({ error: { code: 'WINDOW_IPC_TIMEOUT' } });
      expect(f.workspace.restore).not.toHaveBeenCalled();
      hanging.reject('LATE_TIMEOUT_REPLY'); await ticks();
    } finally { vi.useRealTimers(); }
  });
  it('observes an already-started rejecting preview when a synchronous hook aborted its signal', async () => {
    const f = fullscreenFixture();
    f.workspace.ensurePreview.mockImplementationOnce(() => {
      void f.coordinator.exit('sync-cancel');
      return Promise.reject('PREVIEW_REJECTED_AFTER_ABORT');
    });
    expect(await f.coordinator.enter()).toBe(false); await ticks();
    expect(f.coordinator.state.phase).toBe('normal'); expect(f.workspace.restore).toHaveBeenCalledTimes(1);
    expect(f.client.setReaderFullscreen).not.toHaveBeenCalled();
  });
  it('does not claim successful restoration if capturing the latest anchor failed', async () => {
    const f = fullscreenFixture(); await f.coordinator.enter();
    f.workspace.captureAnchor.mockImplementationOnce(() => { throw 'ANCHOR_FAILED'; });
    expect(await f.coordinator.exit()).toBe(false); expect(f.workspace.restore).not.toHaveBeenCalled();
    expect(f.coordinator.state).toMatchObject({ phase: 'failed', actual: true, active: true });
    expect(await f.coordinator.exit()).toBe(true);
    expect(f.workspace.restore.mock.calls[0][1]).toMatchObject({ anchor: 'latest-anchor' });
  });
});
