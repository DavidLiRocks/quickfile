import workerSource from 'pdfjs-dist/legacy/build/pdf.worker.mjs?raw';

/**
 * PDF.js 6 flattens URI, Launch, GoToR and recovered JavaScript URLs into the same
 * annotation.url field. Apply the allowlist before that information is lost.
 * The source is the locally bundled, locked Apache-2.0 dependency (license kept).
 * Keep this build paired with the legacy PDF.js API. The modern worker uses
 * built-ins such as Map.getOrInsertComputed that macOS 15 WebKit lacks.
 * No document bytes enter this code or become executable worker source.
 */
export function passiveWorkerSource(source = workerSource): string {
  const marker = 'const actionName = actionType.name;';
  if (source.split(marker).length !== 2) throw new Error('PDF_WORKER_POLICY_VERSION');
  return source.replace(marker, `${marker}\n      if (actionName !== "URI" && actionName !== "GoTo") { return; }\n      resultObj.qfActionType = actionName;`);
}
export function createPassivePdfWorker(): { worker: Worker; dispose(): void } {
  const url = URL.createObjectURL(new Blob([passiveWorkerSource()], { type: 'text/javascript' }));
  let worker: Worker;
  try { worker = new Worker(url, { type: 'module', name: 'quickfile-pdf' }); }
  catch (error) { URL.revokeObjectURL(url); throw error; }
  let disposed = false;
  return { worker, dispose() { if (disposed) return; disposed = true; worker.terminate(); URL.revokeObjectURL(url); } };
}
