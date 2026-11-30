/** Abort waiting immediately; late RPC results are consumed and cannot publish. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException('PDF operation cancelled', 'AbortError'));
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); if (!signal.aborted) resolve(value); }, error => {
      signal.removeEventListener('abort', abort); reject(error);
    });
  });
}
/** A dead worker may never acknowledge PDF.js Terminate. The caller then terminates it. */
export async function settleWithin(promise: Promise<unknown>, milliseconds: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([promise.catch(() => undefined), new Promise<void>(resolve => { timer = setTimeout(resolve, milliseconds); })]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}
