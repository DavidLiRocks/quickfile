import '../../src/style.css';
import '../../src/ui/reading-workspace.css';
import { AppShell } from '../../src/ui/shell';
import { createDocumentState, DocumentStore } from '../../src/app/document-store';
import { defaultViewState, immutableIds, type DocumentEntry } from '../../src/domain/document';
import { MemorySettingsService } from '../../src/ui/reading-preferences';
import { effectiveSplitRatio, ReadingSplitter } from '../../src/ui/reading-splitter';
let shell: AppShell, store: DocumentStore, splitter: ReadingSplitter | undefined;
let moves: unknown[] = [], navigations: unknown[] = [], opens = 0;
const settings = new MemorySettingsService();
const fixture = {
  setup(count = 1000, pinned = 100, active: string | null = 'd0') {
    shell?.dispose(); splitter?.dispose(); document.body.innerHTML = '<div id="app"></div>'; moves = []; navigations = []; opens = 0;
    const entries: DocumentEntry[] = Array.from({ length: count }, (_, i) => ({
      id: `d${i}`, fileRef: `r${i}`, displayName: `Document ${i}.md`, displayPath: `/synthetic/${i}.md`, kind: 'markdown', language: null,
      group: i < pinned ? 'pinned' : 'reading', addedAt: 1, addedSequence: i + 1, groupJoinedAt: 1, pinnedAt: i < pinned ? 1 : null, pinOrder: i < pinned ? i + 1 : null,
      lastActivatedAt: 0, lastActivatedOrder: 0, status: 'idle', lastError: null, reloadError: null, viewState: defaultViewState('markdown'), collapsedOutlineIds: immutableIds(),
    }));
    store = new DocumentStore(createDocumentState(entries, active));
    shell = new AppShell(document.querySelector('#app')!, {
      open() { opens++; }, listSearch: async () => async () => {},
      activate(documentId) { store.dispatch({ type: 'ACTIVATE', documentId, at: 1 }); },
      adjacent(direction) { store.dispatch({ type: 'NAVIGATE_ADJACENT', direction, at: 1 }); shell.ensureDocumentVisible(store.getSnapshot().activeDocumentId); },
      move(target) { moves.push(target); store.dispatch({ type: 'MOVE_DOCUMENT', ...target, at: 1 }); },
      pin(documentId) { store.dispatch({ type: 'TOGGLE_PIN', documentId, at: 1 }); }, close(documentId) { store.dispatch({ type: 'CLOSE', documentId, at: 1 }); },
      reload() {}, reselect() {}, layout(layout) { store.dispatch({ type: 'LAYOUT_CHANGED', layout }); }, navigate(target) { navigations.push(target); }, collapse() {},
    });
    store.subscribe(state => shell.render(state)); shell.setInitialized(true); shell.render(store.getSnapshot());
  },
  state: () => store.getSnapshot(), shell: () => shell, moves: () => moves, navigations: () => navigations, opens: () => opens,
  active(documentId: string) { store.dispatch({ type: 'ACTIVATE', documentId, at: 1 }); },
  split(width = 736) {
    splitter?.dispose(); document.querySelector('#split')?.remove(); settings.setSplit({ mode: 'minimum' });
    const body = document.createElement('div'); body.id = 'split'; body.className = 'rw-body'; body.dataset.mode = 'split'; body.style.cssText = `position:fixed;left:300px;top:120px;width:${width}px;height:300px;z-index:40;background:white`;
    const source = document.createElement('div'), separator = document.createElement('div'), preview = document.createElement('div');
    source.className = 'rw-source'; separator.className = 'rw-separator'; preview.className = 'rw-preview';
    preview.innerHTML = '<iframe title="passive preview" srcdoc="<p>preview</p>" style="width:100%;height:100%;border:0"></iframe>';
    body.append(source, separator, preview); document.body.append(body);
    const layout = (value = settings.get().split) => { body.style.setProperty('--rw-source-width', `${effectiveSplitRatio(value, body.clientWidth) * (body.clientWidth - 1)}px`); };
    splitter = new ReadingSplitter(separator, { body, value: () => settings.get().split, preview: layout, commit(value) { settings.setSplit(value); layout(); } });
    splitter.update(); layout();
  },
  preference: () => settings.get().split,
};
declare global { interface Window { m1: typeof fixture } }
window.m1 = fixture; fixture.setup();
