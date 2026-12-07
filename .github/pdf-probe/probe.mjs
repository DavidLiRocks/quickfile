const describe = error => ({ name: error?.name, message: error?.message ?? String(error) });
const cspViolations = [];
addEventListener('securitypolicyviolation', e => cspViolations.push({ directive: e.violatedDirective, blocked: e.blockedURI }));
const abilities = () => ({
  iterator: typeof globalThis.Iterator,
  mapUpsert: typeof Map.prototype.getOrInsertComputed,
  promiseTry: typeof Promise.try,
  promiseWithResolvers: typeof Promise.withResolvers,
  mathSum: typeof Math.sumPrecise,
  base64: typeof Uint8Array.fromBase64,
  toHex: typeof Uint8Array.prototype.toHex,
  regexpEscape: typeof RegExp.escape,
});
const usingTimeout = (operation, label, milliseconds = 5000) => {
  let timer;
  return Promise.race([operation, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' timed out')), milliseconds);
  })]).finally(() => clearTimeout(timer));
};
function makeWorker(source) {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(url, { type: 'module' });
  return { worker, close() { worker.terminate(); URL.revokeObjectURL(url); } };
}
async function control() {
  const font = new URL('/pdf/standard_fonts/FoxitSans.pfb', location.href).href;
  const test = makeWorker(`let result = { abilities: (${abilities.toString()})() };
    try { const resultFont = await fetch(${JSON.stringify(font)});
      result.font = { ok: resultFont.ok, bytes: (await resultFont.arrayBuffer()).byteLength };
    } catch (error) { result.font = { name: error.name, message: error.message }; }
    postMessage(result);`);
  try {
    return await usingTimeout(new Promise((resolve, reject) => {
      test.worker.onmessage = event => resolve(event.data);
      test.worker.onerror = event => reject(new Error(event.message || 'Blob worker error'));
    }), 'Blob worker control');
  } catch (error) { return describe(error); }
  finally { test.close(); }
}

async function run(kind, workerFetch, sample = 'sample.pdf') {
  let stage = 'import';
  let owned, loading, pdfWorker;
  const messages = [];
  const fetched = await fetch('/' + sample).then(response => response.arrayBuffer());
  const result = { kind, workerFetch, sample };
  try {
    const api = await import(`/${kind}-pdf.mjs`);
    stage = 'worker';
    const stock = await fetch(`/${kind}-pdf.worker.mjs`).then(response => response.text());
    const marker = 'const actionName = actionType.name;';
    if (stock.split(marker).length !== 2) throw new Error('PDF_WORKER_POLICY_VERSION');
    const source = stock.replace(marker, `${marker}\n      if (actionName !== "URI" && actionName !== "GoTo") { return; }\n      resultObj.qfActionType = actionName;`);
    owned = makeWorker(`self.addEventListener('unhandledrejection', e => self.postMessage({qfProbe: e.reason?.stack || String(e.reason)}));\n${source}`);
    owned.worker.addEventListener('message', event => { if (event.data?.qfProbe) messages.push(event.data.qfProbe); });
    const fatal = new Promise((_, reject) => owned.worker.addEventListener('error', e => {
      reject(new Error(`${e.message || 'PDF worker error'} @ ${e.lineno}:${e.colno}`));
    }, { once: true }));
    stage = 'transport';
    pdfWorker = api.PDFWorker.create({ port: owned.worker, verbosity: 0 });
    const initial = new Uint8Array(fetched.slice(0, 262144));
    const transport = new api.PDFDataRangeTransport(fetched.byteLength, initial, false);
    let ranges = 1;
    transport.requestDataRange = (start, end) => {
      ranges++;
      void Promise.resolve().then(() => transport.onDataRange(start, new Uint8Array(fetched.slice(start, end))));
    };
    stage = 'getDocument';
    const resources = new URL('/pdf/', location.href).href;
    loading = api.getDocument({
      range: transport, worker: pdfWorker, rangeChunkSize: 262144, disableAutoFetch: true, disableStream: true,
      cMapUrl: resources + 'cmaps/', cMapPacked: true, standardFontDataUrl: resources + 'standard_fonts/',
      wasmUrl: resources + 'wasm/', useSystemFonts: false, useWorkerFetch: workerFetch, enableXfa: false,
      disableWorkerRendering: true, stopAtErrors: true, disableFontFace: true, verbosity: 0,
    });
    const wait = operation => usingTimeout(Promise.race([operation, fatal]), stage);
    const doc = await wait(loading.promise);
    stage = 'getPage';
    const page = await wait(doc.getPage(sample === 'sample.pdf' ? 2 : 1));
    stage = 'streamTextContent';
    const reader = page.streamTextContent().getReader();
    let contents = '';
    for (;;) {
      const chunk = await wait(reader.read());
      if (chunk.done) break;
      contents += chunk.value.items.map(item => item.str || '').join(' ');
    }
    if (sample === 'bug_jpx.pdf') {
      stage = 'render JPX';
      const viewport = page.getViewport({ scale: 1 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      await wait(page.render({ canvas, canvasContext: context, viewport }).promise);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      for(let i = 0; i < pixels.length; i += 4) dark += pixels[i] < 180 ? 1 : 0;
      return { ...result, pageCount: doc.numPages, darkPixels: dark, messages };
    }
    return { ...result, pageCount: doc.numPages, matched: contents.includes(sample === 'cjk.pdf' ? '日本語' : 'Selectable offline text 2'), ranges, messages };
  } catch (error) { return { ...result, stage, error: describe(error), messages }; }
  finally {
    if (loading) await usingTimeout(loading.destroy(), 'release', 250).catch(() => {});
    pdfWorker?.destroy();
    owned?.close();
  }
}

const features = abilities();
const result = { platform: navigator.userAgent, features, control: await control(), trials: [] };
for (const kind of ['modern', 'legacy']) {
  for (const workerFetch of [true, false]) result.trials.push(await run(kind, workerFetch));
}
for (const sample of ['cjk.pdf', 'bug_jpx.pdf']) {
  for (const workerFetch of [true, false]) result.trials.push(await run('legacy', workerFetch, sample));
}
webkit.messageHandlers.quickfileProbe.postMessage(JSON.stringify({ ...result, cspViolations }, null, 2));
