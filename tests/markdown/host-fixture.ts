import { RendererHost, domRendererSurface } from '../../src/app/renderer-host';
import { defaultViewState, type DocumentEntry, type ViewState } from '../../src/domain/document';
import { createMarkdownAdapter, type MarkdownAdapter } from '../../src/renderers/markdown';

// Same shape as native acceptance MD-A: independent pane positions before a
// distant 1600px image. Text/layout assertions are independent of the block map.
const filler = Array.from({ length: 80 }, (_, i) => `段落 ${i}：中文、emoji 📖，用于独立位置与滚动检查。\n\n`).join('');
const sample = `# Acceptance A\n\n[Second repeat](#repeat-1)\n\n## Parent\n\n${filler}### Child\n\n${filler}## Repeat\n\n${filler}## Repeat\n\n${filler}#### Skipped\n\n| name | result |\n| --- | --- |\n| 中文 | ✅ |\n\n- [x] Read only\n- [ ] Pending\n\n\`\`\`typescript\n${Array.from({ length: 45 }, (_, i) => `const acceptance_${i} = ${i};`).join('\n')}\n\`\`\`\n\n![tall](assets/tall.svg)\n\n## End\n\n${filler}`;
const root = document.querySelector<HTMLElement>('#host')!;
const entries = new Map<string, DocumentEntry>();
let generation = 0, current: MarkdownAdapter | undefined, releaseImage: (() => void) | undefined;
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const settled = async () => { for (let i = 0; i < 6; i++) await frame(); };
function entry(id: string): DocumentEntry {
  let item = entries.get(id);
  if (!item) { item = { id, fileRef: id, displayName: `${id}.md`, displayPath: id, kind: 'markdown', language: null, group: 'reading', addedAt: 0, addedSequence: 1, groupJoinedAt: 0, pinnedAt: null, pinOrder: null,
    lastActivatedAt: 0, lastActivatedOrder: 0, status: 'ready', lastError: null, reloadError: null,
    viewState: defaultViewState('markdown'), collapsedOutlineIds: new Set() }; entries.set(id, item); }
  return item;
}
const host = new RendererHost({
  source: { async open(item) {
    const bytes = new TextEncoder().encode(sample.replace('Acceptance A', `Acceptance ${item.id}`));
    return { document: { documentId: item.id, kind: 'markdown', readToken: 'authorized-host-fixture', sizeBytes: bytes.length, modifiedMs: 1, resourceRootLabel: 'Host fixture',
      async readRange(offset, count, signal) { signal.throwIfAborted(); return bytes.slice(offset, offset + count).buffer; } },
    resources: { own() {}, async dispose() {} }, async dispose() {} };
  } },
  factory() {
    const imageReady = new Promise<void>(resolve => { releaseImage = resolve; });
    current = createMarkdownAdapter({ resources: {
      async image(_document, _reference, signal) {
        await imageReady; signal.throwIfAborted();
        const url = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="64" height="1600"><rect width="64" height="1600" fill="#8ac"/></svg>'], { type: 'image/svg+xml' }));
        return { url, decodedNodes: 2, dispose() { URL.revokeObjectURL(url); } };
      },
      async link() { return { commandId: 'link', dispose() {} }; }, activate() {},
    } });
    return current;
  },
  surface: domRendererSurface(root),
  onEvent(event) {
    if (event.type === 'captured' || event.type === 'renderer' && event.event.type === 'view') {
      const state = event.type === 'captured' ? event.viewState : event.event.type === 'view' ? event.event.viewState : undefined;
      const item = entries.get(event.documentId);
      if (item && state) entries.set(item.id, { ...item, viewState: state });
    }
  },
});
const api = {
  ready: true,
  async activate(id: string) { await host.activate(entry(id), ++generation); await settled(); },
  async scroll(pane: 'source' | 'preview', top: number) {
    const node = root.querySelector<HTMLElement>(`.ff-md-${pane}`)!;
    node.dispatchEvent(new Event('pointerdown', { bubbles: true })); node.scrollTop = top; node.dispatchEvent(new Event('scroll'));
    await settled();
  },
  capture: () => host.capture(),
  restore: (state: ViewState) => current!.restore(state),
  sync: (enabled: boolean) => current!.setSyncEnabled(enabled),
  releaseImage: () => releaseImage?.(),
  settled,
  async dispose() { await host.dispose(); },
};
declare global { interface Window { markdownHostFixture: typeof api } }
window.markdownHostFixture = api;
