// Use the existing Share client as the port. A menu owns its AbortSignal and
// discards results when it closes or starts a new scan.
type ScanPort<Result extends { scanId: string }> = (
  request: { scanId: string },
  signal: AbortSignal,
) => Promise<Result>;

export async function discoverForMenu<Result extends { scanId: string }>(
  scan: ScanPort<Result>,
  signal: AbortSignal,
  newId: () => string = () => crypto.randomUUID(),
): Promise<Result> {
  signal.throwIfAborted();
  const scanId = newId();
  // Tauri invocations can outlive a menu. Drop the waiter immediately and
  // let the native worker finish within its existing deadline.
  return new Promise<Result>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return scan({ scanId }, signal);
      })
      .then(result => {
        signal.throwIfAborted();
        if (result.scanId !== scanId) throw new Error('Share discovery returned a different scan ID');
        resolve(result);
      })
      .catch(reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}
