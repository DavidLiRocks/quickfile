import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { nativeSettings } from './native-settings.mjs';
const settings = await nativeSettings();
async function foreground() {
  const outcome = await browser.executeAsync(done => window.__TAURI_INTERNALS__.invoke('native_test_focus').then(() => done({ focused: true }), cause => done({ unavailable: String(cause) })));
  if (outcome.unavailable) throw new Error(`Native focus precondition failed: ${outcome.unavailable}`);
  await browser.waitUntil(() => browser.execute(() => document.visibilityState === 'visible' && document.hasFocus()), { timeout: 10000, timeoutMsg: 'ENVIRONMENT: product WKWebView did not become visible/focused' });
}
export const config = {
  specs: [path.resolve(`tests/acceptance/${['session-create', 'session-restore'].includes(settings.phase) ? 'session' : settings.phase}.native.spec.mjs`)],
  maxInstances: 1, framework: 'mocha', reporters: ['spec'], logLevel: 'warn',
  mochaOpts: { timeout: ['diagrams', 'theme'].includes(settings.phase) ? 240000 : 90000, bail: true },
  services: [['@wdio/tauri-service', { driverProvider: 'embedded', embeddedPort: settings.port,
    captureBackendLogs: false, captureFrontendLogs: false }]],
  capabilities: [{ browserName: 'tauri', 'tauri:options': { application: settings.application } }],
  async before() {
    await mkdir(settings.results, { recursive: true });
    await browser.switchToWindow(await browser.getWindowHandle());
    await foreground();
    const identity = await browser.execute(() => ({ url: location.href, userAgent: navigator.userAgent,
      native: !!window.__TAURI_INTERNALS__, preflight: !!window.preflight, visibility: document.visibilityState, focused: document.hasFocus() }));
    if (!identity.native || identity.preflight || !/\/(?:index\.html)?$/.test(new URL(identity.url).pathname || '/')) throw new Error('Real product entry required; preflight cannot satisfy acceptance');
    await writeFile(path.join(settings.results, `webview-${settings.phase}.json`), JSON.stringify({ ...identity,
      runId: process.env.QUICKFILE_ACCEPTANCE_RUN_ID, executableSha256: settings.executableSha256,
      capabilities: browser.capabilities }, null, 2));
  },
  beforeTest: foreground,
  async afterTest(test, _context, result) {
    const name = test.title.replace(/[^a-zA-Z0-9-]+/g, '_').slice(0, 110);
    if (!result.passed) await browser.saveScreenshot(path.join(settings.results, `${settings.phase}-${name}.png`)).catch(() => {});
    await writeFile(path.join(settings.results, `${settings.phase}-${name}.json`), JSON.stringify({
      title: test.title, ac: test.title.match(/AC-\d{2}/g) ?? [], phase: settings.phase,
      runId: process.env.QUICKFILE_ACCEPTANCE_RUN_ID,
      layer: 'product WKWebView native-test', result: result.passed ? 'case-pass' : 'case-fail',
      // A case can cover part of an AC. Never promote it to a full AC pass.
      fullAcVerdict: 'pending-all-required-subcases', durationMs: result.duration,
      actual: result.error?.message ?? 'All assertions in this named subcase completed',
      visibilityAtEnd: await browser.execute(() => ({ state: document.visibilityState, focused: document.hasFocus() })).catch(() => null),
      executedAt: new Date().toISOString(), executableSha256: settings.executableSha256,
    }, null, 2) + '\n');
  },
};
