// Loaded only in the instrumented app. The normal shell, broker, watchers,
// session persistence, close gate and PDF extraction still own their work.
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { appI18n } from '../../src/i18n/app';

const now = () => performance.now();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const snapshot = () => invoke('performance_observer_state');
const assert = (value, message) => { if (!value) throw Error(message); };
const emit = (stage, data = {}) => invoke('record_performance_observation', {
  observation: { event: 'resource-counters', data: { stage, at: now(), ...data } },
});
async function until(label, predicate, timeout = 15000, interval = 10) {
  const end = now() + timeout;
  do {
    const result = await predicate();
    if (result) return result;
    await delay(interval);
  } while (now() < end);
  throw Error('Timeout ' + label);
}
const idle = s => !s.running && !s.pending && !s.request && !s.lease && !s.bytes && !s.grep;
const drained = () => until('search drain', async () => {
  const { search } = await snapshot();
  return idle(search) && search;
}, 3000, 4);
const number = entry => Number(entry.displayName.slice(0, 4));
const marker = n => 'InitialBlock' + String(n).padStart(4, '0');
const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

export async function exercise(app, theme) {
  const { plan } = await snapshot();
  const { count, mode, reopen, manual, duration, idleSeconds } = plan;
  const state = () => app.getSnapshot();
  const buffers = app.editing.session.buffers;
  const root = app.editing.workspace.previewRoot;
  const ids = new Map(), positions = new Map();
  const order = () => [state().order.pinnedIds.map(id => positions.get(id)), state().order.readingIds.map(id => positions.get(id))];
  const numbers = Array.from({ length: count }, (_, i) => i + 1);
  const current = () => positions.get(state().activeDocumentId);
  const ready = n => current() === n && app.isInteractive(ids.get(n), state().generation);
  const watch = async n => until('watch ' + n, async () => {
    const { snapshot } = await invoke('get_active_watch_state');
    const binding = snapshot?.binding;
    const doc = state().documents.find(entry => entry.id === ids.get(n));
    return snapshot?.state === 'watching' && binding && binding.documentId === doc.id && binding.registrationId === doc.registrationId && binding;
  });
  const text = n => buffers.get(ids.get(n)).state.doc.toString();
  const markdown = token => {
    const content = root.querySelector('.qf-md-preview-content')?.textContent;
    return content?.includes(token) && content.includes('EndBlock');
  };
  async function verify(n, token = marker(n)) {
    await until('interactive ' + n, () => ready(n));
    const doc = state().documents.find(entry => entry.id === ids.get(n));
    if (doc.kind === 'pdf') {
      await until('PDF pixels and text', () => root.querySelector('.qf-pdf-canvas')?.width &&
        root.querySelector('.qf-pdf-text')?.textContent.includes('Selectable offline text'));
    } else {
      await until('buffer ' + n, () => text(n).includes(token) && text(n).includes('EndBlock'));
      if (doc.kind === 'markdown') await until('preview ' + token, () => markdown(token));
      if (mode === 'charts' && text(n).includes('```mermaid')) {
        await until('chart ' + n, () => root.querySelector('[data-qf-diagram] img')?.naturalWidth);
      }
    }
    await paint();
    assert(ready(n), 'changed active ' + n);
    const verified = await watch(n);
    assert(ready(n), 'lost selection while watching ' + n);
    return verified;
  }
  async function visit(n, token) {
    const start = now();
    await app.activate(ids.get(n));
    const binding = await verify(n, token);
    const ms = now() - start;
    await emit('switch', { n, ms, cycle, generation: state().generation, binding });
    return ms;
  }
  async function external(n, revision) {
    const token = 'RevisedBlock' + String(revision).padStart(4, '0');
    const before = state().generation;
    const binding = await watch(n);
    await emit('replace', { n, revision, binding });
    await verify(n, token);
    assert(current() === n && text(n).includes(token) && !text(n).includes(marker(n)), 'stale external update');
    await emit('updated', { n, revision, before, generation: state().generation, version: buffers.get(ids.get(n)).baseVersion });
  }
  let stale = 0, cycle = 0, gaps = 0, worst = 0, previous = now(), draft;
  const heartbeat = setInterval(() => {
    const elapsed = now() - previous;
    if (elapsed > 150) gaps++;
    worst = Math.max(worst, elapsed);
    previous = now();
  }, 50);
  async function mark(stage, data = {}) {
    const search = await drained();
    const cache = globalThis.soakCache;
    await emit(stage, { cycle, active: current(), stale, gaps, worst, search,
      cacheBytes: cache?.retainedCharge, entries: cache?.size, buffers: buffers.list().length,
      dirty: buffers.listDirty().length, preview: root.childElementCount,
      width: innerWidth, height: innerHeight, visible: document.visibilityState, focused: document.hasFocus(), ...data });
  }

  try {
    const published = app.bulkPublished.bind(app);
    app.bulkPublished = (part, progress) => {
      published(part, progress);
      if (reopen) return;
      void emit('registered', { part: part.segmentIndex, documents: state().documents.length, status: progress.status });
      if (manual && part.segmentIndex === 0) void app.activate(part.successes[manual - 1].document.id);
    };
    await app.initialize();
    await until('full list', () => state().documents.length === count && state().documents.every(d => d.registrationId && !d.registrationPending));
    for (const entry of state().documents) {
      ids.set(number(entry), entry.id);
      positions.set(entry.id, number(entry));
    }
    assert(ids.size === count && numbers.every(n => ids.has(n)), 'manifest mismatch');
    const last = manual || count;
    await verify(last, reopen ? 'RevisedBlock' + String(plan.revision).padStart(4, '0') : marker(last));
    const reading = manual ? numbers : [count, ...numbers.slice(0, -1)];
    const grouped = [numbers.slice(0, 100), reading.filter(n => n > 100)];
    assert(same(order(), reopen ? grouped : [[], reading]), 'wrong order ' + JSON.stringify(order()).slice(0, 90));
    await mark('ready', { count, last, generation: state().generation });
    if (reopen) {
      await mark('restored', { count, pinned: order()[0].length, revision: plan.revision });
    } else if (mode === 'memory' || mode === 'charts') {
      for (cycle = 0; cycle <= 5; cycle++) {
        const switches = [];
        for (const n of numbers) switches.push(await visit(n));
        await mark('cycle', { switches, warmup: cycle === 0 });
        await delay(6000);
        await mark('stable');
      }
      const rapidStart = now();
      for (let i = 0; i < 100; i++) await app.activate(ids.get(numbers[i % count]));
      const idleStart = now();
      await verify(count);
      await mark('rapid', { switches: 100, elapsed: now() - rapidStart });
      for (const seconds of [30, 60]) {
        await delay(Math.max(0, seconds * 1000 - (now() - idleStart)));
        await mark('idle', { seconds });
      }
    } else if (mode === 'batch') {
      await delay(count > 1 ? 1500 : 750);
      assert(ready(last), 'lost selection after settle');
      await external(last, 1);
      if (count === 90) {
        const switches = [];
        for (const n of [1, 2, 3, 1, 2, 3]) switches.push(await visit(n));
        await mark('revisit', { switches });
      }
    } else {
      for (let n = 1; n <= 100; n++) await app.pin(ids.get(n));
      assert(same(order(), grouped), 'pin order');
      const input = document.querySelector('.list-search-slot input');
      const sidebar = await app.shell.startSearch();
      let allowed = new Set(), query, textFinished, pdfFirst, received, lastSignal;
      const publish = sidebar.setView.bind(sidebar);
      sidebar.setView = view => {
        if (view && [...view.matched].some(id => !allowed.has(id))) stale++;
        publish(view);
      };
      globalThis.soakEvent = (event, signal) => {
        if (signal.aborted) stale++;
        if (event.type === 'pdf') lastSignal = signal;
        if (event.type === 'textFinished') textFinished = now();
        if (event.type === 'results') for (const row of event.rows) {
          if (row.status === 'matched' && positions.get(row.documentId) % 20 === 19) pdfFirst ??= now();
          received++;
        }
      };
      async function enter(value, matches) {
        allowed = new Set(matches.map(n => ids.get(n)));
        query = value;
        received = 0;
        textFinished = pdfFirst = lastSignal = undefined;
        const start = now();
        input.value = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await paint();
        assert(input.value === value && !!sidebar.view === !!value &&
          document.querySelector('.list-search-status').hidden === !value, 'feedback mismatch');
        return { start, feedback: now() - start };
      }
      async function hit(n) {
        await until('visible result ' + n, () => sidebar.view?.matched.has(ids.get(n)) &&
          document.querySelector('.doc-row[data-document-id="' + ids.get(n) + '"]')?.getBoundingClientRect().height);
        await paint();
        assert(sidebar.view?.matched.has(ids.get(n)), 'lost result ' + n);
        return now();
      }
      async function held() {
        return until('active PDF lease', async () => {
          if (!lastSignal || lastSignal.aborted) return false;
          const { search } = await snapshot();
          return search.lease && search.bytes && search.grep && search;
        }, 5000, 3);
      }
      async function cancel(value, matches) {
        const old = await held(), signal = lastSignal;
        const action = enter(value, matches);
        const release = await drained();
        const end = now();
        const { start, feedback } = await action;
        assert(signal.aborted, 'live old PDF signal');
        await emit('cancel', { cycle, clear: !value, ms: end - start, feedback, old, release, stale });
      }
      async function search() {
        app.shell.focusSearch();
        const path = await enter('qfpathsignal', [2]);
        const firstPath = await hit(2) - path.start;
        await cancel('qfbodyearly', [5]);
        await hit(5);
        await cancel('', []);
        const pdfs = numbers.filter(n => n % 20 === 19);
        const full = await enter('qfbodyearly selectable', [5, ...pdfs]);
        const firstSource = await hit(5) - full.start;
        await until('full search', () => sidebar.view && !sidebar.view.searching);
        await paint();
        assert(received === count && !sidebar.view.incomplete && sidebar.view.matched.size === allowed.size &&
          [...allowed].every(id => sidebar.view.matched.has(id)) && textFinished && pdfFirst && !stale,
        'incorrect results ' + [query, received, sidebar.view.incomplete, sidebar.view.matched.size, stale]);
        const elapsed = now() - full.start;
        const textFinishedAt = textFinished, firstPdfAt = pdfFirst;
        const clear = await enter('', []);
        await emit('search', { cycle, pathFeedback: path.feedback, firstPath, sourceFeedback: full.feedback,
          firstSource, textMs: textFinishedAt - full.start, pdfMs: firstPdfAt - full.start,
          total: elapsed, clearFeedback: clear.feedback, stale });
      }
      await mark('pinned');
      const start = now();
      let revision = 0;
      let lastIntent;
      do {
        cycle++;
        const switches = [];
        for (const n of [1, 2, 3]) switches.push(await visit(n));
        const owner = ids.get(3);
        const original = text(3);
        const suffix = 'Draft' + cycle;
        assert(buffers.apply(owner, { changes: { from: original.length, insert: suffix } }).accepted, 'edit failed');
        draft = owner;
        for (const n of [4, 19, 6]) switches.push(await visit(n));
        const image = () => root.querySelector('[data-qf-diagram] img');
        await until('chart', () => image()?.naturalWidth);
        const old = image().currentSrc;
        const expand = root.querySelector('[data-diagram-action="expand"]');
        expand.click();
        const dialog = document.querySelector('dialog.qf-diagram-modal[open]');
        const zoom = dialog.querySelector('input[type="range"]');
        zoom.value = '137';
        zoom.dispatchEvent(new Event('input', { bubbles: true }));
        zoom.focus();
        const locale = appI18n.snapshot().locale === 'en' ? 'zh-Hans' : 'en';
        assert((await appI18n.setPreference(locale)).locale === locale, 'locale switch');
        const target = theme.snapshot().effective === 'dark' ? 'light' : 'dark';
        theme.setPreference(target);
        const enlarged = () => dialog.querySelector('img');
        await until('theme repaint', () => enlarged()?.naturalWidth && enlarged().currentSrc !== old &&
          dialog.dataset.theme === target && document.documentElement.dataset.theme === target);
        assert(dialog.open && zoom.value === '137' && document.activeElement === zoom, 'lost chart state');
        dialog.querySelector('.qf-diagram-modal-close').click();
        assert(ready(6) && !dialog.open && document.activeElement === expand && image()?.naturalWidth, 'lost chart focus');
        await emit('chart', { cycle, locale, theme: target, zoom: zoom.value, decoded: image().naturalWidth });
        const width = cycle % 2 ? 800 : 1180;
        await getCurrentWindow().setSize(new LogicalSize(width, width === 800 ? 560 : 800));
        await until('resize', () => innerWidth === width);
        await search();
        switches.push(await visit(3));
        assert(text(3) === original + suffix && buffers.get(owner).dirty, 'lost draft');
        assert(buffers.undo(owner).accepted && text(3) === original && !buffers.get(owner).dirty, 'undo mismatch');
        draft = undefined;
        switches.push(await visit(count, revision ? 'RevisedBlock' + String(revision).padStart(4, '0') : marker(count)));
        lastIntent = now();
        await external(count, ++revision);
        assert(same(order(), grouped), 'list order changed');
        await mark('cycle', { elapsed: now() - start, switches, revision });
        if (duration) {
          await delay(6000);
          await mark('stable');
        }
      } while (now() - start < duration);
      await mark('end', { elapsed: now() - start, revision });
      const idleStart = lastIntent;
      for (const seconds of [30, 60]) if (idleSeconds >= seconds) {
        await delay(Math.max(0, seconds * 1000 - (now() - idleStart)));
        await mark('idle', { seconds });
      }
    }
    await mark('done');
  } catch (error) {
    await emit('failure', { error: String(error), stack: error.stack, cycle, stale, active: current(),
      documents: state().documents.length, width: innerWidth, status: root.innerText.slice(0, 190) });
  } finally {
    clearInterval(heartbeat);
    if (draft && buffers.has(draft) && buffers.get(draft).dirty) buffers.undo(draft);
    await getCurrentWindow().close();
  }
}
