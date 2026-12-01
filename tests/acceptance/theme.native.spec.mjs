import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { emptySession, invoke, mdReady, register, results } from './native-helpers.mjs';

function snapshot() {
  const block = document.querySelector('.ff-md-diagram'), image = block?.querySelector('img');
  const probe = window.__acceptanceNativeTheme;
  return { dark: matchMedia('(prefers-color-scheme: dark)').matches, state: block?.dataset.diagramState, theme: block?.dataset.theme,
    src: image?.src, complete: image?.complete, width: image?.naturalWidth, height: image?.naturalHeight,
    visible: document.visibilityState === 'visible', documentFocused: document.hasFocus(), modal: !!document.querySelector('.ff-diagram-modal'),
    triggerConnected: !!probe?.trigger?.isConnected, triggerFocused: !!probe?.trigger && document.activeElement === probe.trigger,
    events: probe?.events ?? [] };
}
async function decodedImage() {
  await browser.waitUntil(async () => {
    const value = await browser.execute(snapshot);
    return value.state === 'ready' && value.complete && value.width > 0 && value.height > 0 && value.visible && !value.modal;
  }, { timeout: 45000, timeoutMsg: 'Product theme replacement image did not become ready' });
  const decoded = await browser.executeAsync(done => {
    const image = document.querySelector('.ff-md-diagram img');
    if (!image) { done({ failure: 'No product image to decode' }); return; }
    image.decode().then(() => done({ src: image.src }), cause => done({ failure: String(cause) }));
  });
  assert.ok(!decoded.failure, `Product theme image decode failed: ${decoded.failure}`);
  const value = await browser.execute(snapshot); assert.equal(value.src, decoded.src);
  return { ...value, decoded: true };
}

describe('Dedicated acceptance app native appearance transition', () => {
  before(emptySession);
  it('N19 AC-41 AC-48 native appearance changes media, redraws the diagram and returns modal focus', async () => {
    const runId = process.env.FAST_FILE_ACCEPTANCE_RUN_ID ?? 'unscoped';
    const report = { runId, phase: 'theme', caseId: 'N19', fullAcVerdict: 'pending-all-required-subcases',
      scope: 'dedicated app NSAppearance via Tauri window API; global OS preference is not changed', transitions: [] };
    let failure;
    try {
      await browser.execute(() => {
        const old = window.__acceptanceNativeTheme;
        if (old) old.media.removeEventListener('change', old.listener);
        const media = matchMedia('(prefers-color-scheme: dark)'), events = [];
        const listener = event => events.push({ matches: event.matches, trusted: event.isTrusted, observedDark: media.matches, at: performance.now() });
        media.addEventListener('change', listener);
        window.__acceptanceNativeTheme = { media, events, listener, trigger: null };
      });
      // Same invocation as @tauri-apps/api/window.setTheme; macOS changes this
      // dedicated app's NSAppearance, not the user's global system preference.
      await invoke('plugin:window|set_theme', { label: 'main', value: 'light' });
      await browser.waitUntil(() => browser.execute(() => !matchMedia('(prefers-color-scheme: dark)').matches),
        { timeout: 10000, timeoutMsg: 'Native acceptance app light appearance did not reach WKWebView media' });
      await register(['MD-LARGE-DIAGRAM']); await mdReady('Wide diagram');
      report.baseline = await decodedImage(); assert.equal(report.baseline.theme, 'light');
      for (const theme of ['dark', 'light']) {
        const before = await browser.execute(() => {
          const probe = window.__acceptanceNativeTheme;
          probe.trigger = document.querySelector('[data-diagram-action="expand"]');
          return { src: document.querySelector('.ff-md-diagram img')?.src, dark: probe.media.matches, eventCount: probe.events.length };
        });
        const dark = theme === 'dark'; assert.notEqual(before.dark, dark);
        await browser.$('[data-diagram-action="expand"]').click(); await browser.$('.ff-diagram-modal').waitForDisplayed();
        await invoke('plugin:window|set_theme', { label: 'main', value: theme });
        await browser.waitUntil(() => browser.execute((dark, count) => {
          const probe = window.__acceptanceNativeTheme;
          return document.visibilityState === 'visible' && document.hasFocus() && probe.media.matches === dark
            && probe.events.slice(count).some(event => event.matches === dark && event.trusted);
        }, dark, before.eventCount), { timeout: 15000, timeoutMsg: `Native ${theme} media change event was not observed` });
        await browser.waitUntil(async () => {
          const value = await browser.execute(snapshot);
          return !value.modal && value.state === 'ready' && value.theme === theme && value.src !== before.src
            && value.triggerConnected && value.triggerFocused;
        }, { timeout: 45000, timeoutMsg: `Native ${theme} replacement did not close the modal and restore its connected trigger focus` });
        const after = await decodedImage();
        assert.equal(after.dark, dark); assert.equal(after.theme, theme); assert.notEqual(after.src, before.src);
        assert.equal(after.triggerConnected, true); assert.equal(after.triggerFocused, true); assert.equal(after.documentFocused, true);
        report.transitions.push({ requestedTheme: theme, before, after });
      }
    } catch (cause) { failure = cause; report.failure = String(cause); }
    finally {
      try {
        // null is the official API's system-following mode. Always restore it,
        // including failures during baseline setup or either transition.
        await invoke('plugin:window|set_theme', { label: 'main', value: null });
        report.restoration = { requestedTheme: 'system', value: null, invoked: true };
      } catch (cause) { report.restoration = { requestedTheme: 'system', failure: String(cause) }; failure ??= cause; }
      try {
        report.finalMedia = await browser.execute(() => {
          const probe = window.__acceptanceNativeTheme;
          const value = { dark: matchMedia('(prefers-color-scheme: dark)').matches, events: probe?.events ?? [] };
          if (probe) probe.media.removeEventListener('change', probe.listener);
          delete window.__acceptanceNativeTheme; return value;
        });
      } catch (cause) { report.cleanupFailure = String(cause); failure ??= cause; }
      // This attachment is distinct from the phase-N19 planned case record.
      await writeFile(path.join(results, `theme-native-observations-${runId.replace(/[^a-zA-Z0-9-]/g, '_')}.json`), JSON.stringify(report, null, 2) + '\n');
    }
    if (failure) throw failure;
  });
});
