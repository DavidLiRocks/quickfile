/** Probe only. A hidden WebView can suspend animation callbacks indefinitely.
 * Keep the original elapsed-time budget and require two fresh visible frames
 * of the same committed canvas after every visibility interruption. */
export function waitForPdfFrames(canvas: HTMLCanvasElement, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let frame: number | undefined;
    let remaining = 2;
    const timeout = () => finish(document.hidden ? 'PDF_PROBE_HIDDEN' : 'PDF_PROBE_FRAME_TIMEOUT');
    const timer = setTimeout(timeout, timeoutMs);
    const cancel = () => finish('PDF_PROBE_CANCELLED');
    function finish(reason?: string) {
      clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      document.removeEventListener('visibilitychange', restart);
      window.removeEventListener('pagehide', cancel);
      signal?.removeEventListener('abort', cancel);
      if (reason) reject(new Error(reason));
      else resolve();
    }
    function schedule() {
      if (performance.now() >= deadline) return timeout();
      if (!canvas.isConnected || canvas.closest('[inert]')) return finish('PDF_PROBE_STALE');
      if (document.visibilityState !== 'visible') return;
      if (remaining === 0) return finish();
      const id = requestAnimationFrame(() => {
        if (frame !== id) return;
        frame = undefined;
        if (document.visibilityState === 'visible') remaining--;
        else remaining = 2;
        schedule();
      });
      frame = id;
    }
    function restart() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      remaining = 2;
      schedule();
    }
    document.addEventListener('visibilitychange', restart);
    window.addEventListener('pagehide', cancel);
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) cancel();
    else schedule();
  });
}
