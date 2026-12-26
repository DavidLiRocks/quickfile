import { createMarkdownAdapter } from '../../src/renderers/markdown';
import { defaultViewState, type ViewState } from '../../src/domain/document';
import type { RendererEvent } from '../../src/renderers/contracts';
import type { MarkdownImageLease } from '../../src/renderers/markdown/services';
import DOMPurify from 'dompurify';

const paragraph = (i: number) => `Paragraph ${i}. 中文与 English text. ${'A longer sentence makes the real preview wrap across several lines. '.repeat(4)}`;
const normalSource = [
  '# Start', '', '[Second repeat](#repeat-1)', '',
  ...Array.from({ length: 8 }, (_, i) => [paragraph(i), '']).flat(),
  '## Repeat', '', ...Array.from({ length: 4 }, (_, i) => [paragraph(i + 10), '']).flat(),
  '![Tall local image](./large.svg)', '',
  '## After image', '', ...Array.from({ length: 10 }, (_, i) => [paragraph(i + 20), '']).flat(),
  '## Repeat', '',
  '| name | result |', '| --- | --- |', '| 中文 | ~~old~~ new |', '',
  '- [x] ready', '- [ ] next', '',
  '- Nested list', '', '  ```mermaid', '  flowchart LR', '    A --> B', '  ```', '', '  after diagram', '',
  '```typescript', ...Array.from({ length: 20 }, (_, i) => `const long_${i} = "${'x'.repeat(180)}";`), '```', '',
  'a'.repeat(2400), '',
  ...Array.from({ length: 30 }, (_, i) => [paragraph(i + 40), '']).flat(),
  '# End', '', ...Array.from({ length: 5 }, (_, i) => [paragraph(i + 80), '']).flat(),
].join('\n');
const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
const embeddedPNG = canvas.toDataURL('image/png');
const minimalSVG = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"/>';
const activeSVG = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3" onload="window.__markdownPwned=true"><script>window.__markdownPwned=true</script><image href="https://evil.test/svg"/></svg>';
const svgSource = `# Markdown SVG\n\n![embedded SVG](data:image/svg+xml;base64,${btoa(minimalSVG)})\n\n![encoded SVG](data:image/svg+xml,${encodeURIComponent(minimalSVG)})\n\n![sanitized SVG](data:image/svg+xml;base64,${btoa(activeSVG)})\n\n![script](javascript:alert(1))\n\n![invalid MIME](data:text/html;base64,ZXZpbA==)\n\n![remote](https://evil.test/remote.png)`;
const source = location.search.includes('markdown-svg') ? svgSource : location.search.includes('embedded') ? `# Embedded\n\n![embedded](${embeddedPNG})\n\n<img alt="svg candidate" src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E">\n\n<img alt="invalid mime" src="data:text/html,evil"><img alt="remote" src="https://evil.test/no.png">` : location.search.includes('security') ? `# Safe\n\n![remote](https://evil.test/markdown.png)\n\n<div id="forged" style="background:url(https://evil.test/css)"><img src="https://evil.test/raw.png" onerror="window.__markdownPwned=true"><iframe src="https://evil.test/frame"></iframe><script>window.__markdownPwned=true</script><svg onload="window.__markdownPwned=true"><image href="https://evil.test/svg"/></svg><h1>HTML heading</h1></div>\n\n[external](https://evil.test/link)` : normalSource;
const dense = () => [
  '# Repeat', '', '[jump][destination]', '',
  'one **bold** run\n\nan *italic* run\n\n'.repeat(2400),
  '> quoted list', '>', '> 1. start', '>    - nested', '> 2. finish', '',
  '| name | value |', '| --- | ---: |', '| cell | $x^2$ |', '',
  '```txt', '# Repeat', '   preserve', '```', '',
  'one **bold** run\n\nan *italic* run\n\n'.repeat(2400),
  '## Repeat', '', '![test][picture]', '', '$$y+z$$', '',
  'one **bold** run\n\nan *italic* run\n\n'.repeat(100),
  '[destination]: #repeat-1', '[picture]: ./image.svg',
].join('\n');
const data = new TextEncoder().encode(location.search.includes('dense') ? dense() : source);
const abort = new AbortController();
const events: RendererEvent[] = [];
let reads = 0; let leases = 0; let releases = 0; let imageRequests = 0;
const imageReferences: string[] = [];
let releaseImages: (() => void) | undefined;
const imagesReady = new Promise<void>(resolve => { releaseImages = resolve; });
const reader = document.querySelector<HTMLElement>('#reader')!;
const adapter = createMarkdownAdapter({
  resources: {
    async image(_document, reference, signal): Promise<MarkdownImageLease> {
      imageRequests++; imageReferences.push(reference);
      if (reference.startsWith('data:')) {
        if (location.search.includes('markdown-svg') && /^data:image\/svg\+xml(?:;base64)?,/.test(reference)) {
          const comma = reference.indexOf(',');
          const decoded = reference.slice(0, comma).endsWith(';base64') ? atob(reference.slice(comma + 1)) : decodeURIComponent(reference.slice(comma + 1));
          if (decoded.length > 4096) throw new Error('fixture SVG decode limit');
          const dimensions = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="(\d{1,2})" height="(\d{1,2})"/.exec(decoded);
          if (!dimensions) throw new Error('fixture SVG validation rejected');
          // A constrained fixture service: validate dimensions, then reconstruct a
          // passive SVG. Author markup is never parsed or mounted, even to clean it.
          const cleanSVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${dimensions[1]}" height="${dimensions[2]}"/>`;
          const url = URL.createObjectURL(new Blob([cleanSVG], { type: 'image/svg+xml' })); leases++;
          return { url, decodedNodes: 1, dispose() { releases++; URL.revokeObjectURL(url); } };
        }
        // A deliberately narrow trusted validator for this fixture. Candidates are
        // never assigned to src; only the validated PNG bytes become a Blob lease.
        if (!reference.startsWith('data:image/png;base64,')) throw new Error('fixture validation rejected image');
        const payload = Uint8Array.from(atob(reference.split(',')[1]!), c => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([payload], { type: 'image/png' })); leases++;
        return { url, decodedNodes: 1, dispose() { releases++; URL.revokeObjectURL(url); } };
      }
      await imagesReady;
      const blob = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="360" height="1600"><rect width="360" height="1600" fill="#8ac"/><text x="20" y="80">Tall local fixture</text></svg>'], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob); leases++;
      // Deliberately return even after abort to verify the adapter releases late leases.
      void signal;
      return { url, decodedNodes: 3, dispose() { releases++; URL.revokeObjectURL(url); } };
    },
    async link() { return { commandId: 'fixture-command', dispose() {} }; },
    activate() {},
  },
});
const input = {
  documentId: 'md-fixture', kind: 'markdown' as const, readToken: 'authorized-fixture', sizeBytes: data.length, modifiedMs: 1, resourceRootLabel: 'Fixture',
  async readRange(offset: number, length: number, signal: AbortSignal) {
    if (signal.aborted) throw new DOMException('', 'AbortError'); reads++; return data.slice(offset, offset + length).buffer;
  },
};
const scope = { own() {}, async dispose() {} };
await adapter.prepare(input, { documentId: input.documentId, generation: 1, signal: abort.signal, resources: scope, publish: event => events.push(event) });
await adapter.mount(reader);
await adapter.restore(defaultViewState('markdown'));
const headings = () => {
  const result: { id: string; label: string; line: number }[] = [];
  const walk = (items: ReturnType<typeof adapter.getOutline>) => { for (const item of items) { if (item.target?.kind === 'markdown') result.push({ id: item.id, label: item.label, line: item.target.sourceLine }); walk(item.children); } };
  walk(adapter.getOutline()); return result;
};
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
window.markdownFixture = {
  ready: true,
  search: () => adapter.getSearchTarget(),
  capture: () => adapter.capture(),
  restore: (state: ViewState) => adapter.restore(state),
  headings,
  async navigate(index: number) { const h = headings()[index]!; await adapter.navigate({ kind: 'markdown', blockId: h.id, sourceLine: h.line }); },
  sync: enabled => adapter.setSyncEnabled(enabled),
  releaseImages: () => releaseImages?.(),
  dispose: () => adapter.dispose(),
  abort: () => abort.abort(),
  disposalAudit() {
    // Deliberately retain the disposed adapter in this fixture. Check ownership
    // deterministically, without depending on a nondeterministic GC/RSS sample.
    const owned = adapter as unknown as Record<string, unknown>;
    return {
      retained: ['parsed', 'paragraphs', 'input', 'context', 'parser', 'root', 'body', 'source', 'preview', 'content', 'sourceText', 'gutter', 'syncInput', 'divider'].filter(key => owned[key] !== undefined),
      blocks: (owned.map as { blocks: readonly unknown[] }).blocks.length,
      headings: (owned.headingPositions as readonly unknown[]).length,
      decoded: (owned.decodedNodes as Map<string, number>).size,
    };
  },
  async batchAudit(inert: boolean, cancel: boolean) {
    // Each paragraph contributes two nodes. End with a single 600-node block.
    const chunks = Array.from({ length: 900 }, (_, i) => `<p onclick="void(0)">${i}</p>`);
    chunks.push('<ul>' + '<li>x</li>'.repeat(299) + '<li></li></ul>');
    const sample = createMarkdownAdapter({ createParser: () => ({
      async parse() { return { text: 'audit', lineStarts: [0], chunks, blocks: [], headings: [], outline: [], resources: [], diagrams: [] }; },
      dispose() {},
    }) });
    const container = document.createElement('div'), controller = new AbortController();
    container.inert = inert;
    if (inert) container.style.visibility = 'hidden';
    reader.append(container);
    const documentId = 'batch-audit', bufferRevision = 1;
    const yields: [number, boolean][] = [];
    const scheduler = sample as unknown as { nextFrame(taskOnly: boolean): Promise<void> };
    const wait = scheduler.nextFrame.bind(sample);
    let now = 0, published = false;
    const clock = Object.getOwnPropertyDescriptor(performance, 'now');
    try {
      await sample.prepareText({
        snapshot: { documentId, bufferRevision, kind: 'markdown', text: 'audit', language: null },
        stamp: { documentId, bufferRevision, rendererGeneration: 1, requestId: 'audit' }, resourceScopeToken: 'fixture',
      }, { documentId, generation: 1, signal: controller.signal, resources: scope, publish: () => { published = true; } });
      // Keep the frame budget deterministic even on a slow test machine.
      Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
      scheduler.nextFrame = taskOnly => {
        yields.push([container.querySelectorAll('p,li').length, taskOnly]);
        const pending = wait(taskOnly);
        if (cancel) controller.abort();
        if (yields.length === 1) now += 8;
        return pending;
      };
      try { await sample.mount(container); }
      catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
        return { yields, published, aborted: true, remaining: container.childElementCount };
      }
      return { yields, published, aborted: false, unsafe: !!container.querySelector('[onclick]') };
    } finally {
      if (clock) Object.defineProperty(performance, 'now', clock);
      else Reflect.deleteProperty(performance, 'now');
      await sample.dispose();
      container.remove();
    }
  },
  async geometryAudit(count: number) {
    const sample = createMarkdownAdapter();
    const container = document.createElement('div');
    container.inert = true;
    container.style.cssText = 'position:absolute;inset:0;visibility:hidden';
    reader.append(container);
    const documentId = 'geometry-audit', bufferRevision = 1;
    const text = '## Heading\n\nBody\n\n'.repeat(count);
    let reads = 0, clientHeight = 0;
    const lines: number[] = [];
    try {
      await sample.prepareText({
        snapshot: { documentId, bufferRevision, kind: 'markdown', text, language: null },
        stamp: { documentId, bufferRevision, rendererGeneration: 1, requestId: 'audit' }, resourceScopeToken: 'fixture',
        sourceViewport: {
          geometry() { reads++; return { scrollTop: 0, scrollLeft: 0, clientHeight, scrollHeight: count * 100, lineCount: count * 4 + 1 }; },
          lineToY(line) { lines.push(line); return line * 25; },
          yToLine: y => y / 25, scrollTo() {}, subscribe: () => () => {},
        },
      }, { documentId, generation: 1, signal: new AbortController().signal, resources: scope, publish() {} });
      await sample.mount(container);
      const hidden = { reads, lines: lines.length };
      clientHeight = 200;
      reads = 0;
      await sample.restore(defaultViewState('markdown'));
      return { hidden, visible: { reads, lines } };
    } finally { await sample.dispose(); container.remove(); }
  },
  async sanitizerAudit(throwing: boolean) {
    const sample = createMarkdownAdapter({ createParser: () => ({
      async parse() { return { text: 'audit', lineStarts: [0], chunks: ['<p onclick="void(0)">audit</p>'], blocks: [], headings: [], outline: [], resources: [], diagrams: [] }; },
      dispose() {},
    }) });
    await sample.prepare(input, { documentId: input.documentId, generation: 2, signal: new AbortController().signal, resources: scope, publish() {} });
    const sanitize = DOMPurify.sanitize;
    let failed = false, activeAttribute = false;
    try {
      if (throwing) DOMPurify.sanitize = () => {
        DOMPurify.removed.push({ element: document.createElement('div') });
        throw new Error('fixture sanitizer failure');
      };
      const container = document.createElement('div');
      try { await sample.mount(container); activeAttribute = !!container.querySelector('[onclick]'); }
      catch { failed = true; }
      return { failed, activeAttribute, removed: DOMPurify.removed.length };
    } finally { DOMPurify.sanitize = sanitize; await sample.dispose(); }
  },
  async reentrantDisposalAudit(phase: 'heading' | 'diagnostic' | 'outline') {
    const bytes = new TextEncoder().encode(phase === 'outline' ? '' : '# Dispose\n\n![image](./local.png)');
    const document = { ...input, sizeBytes: bytes.length, async readRange(offset: number, length: number) { return bytes.slice(offset, offset + length).buffer; } };
    const published: string[] = [];
    const sample = createMarkdownAdapter({ onCurrentHeading() { if (phase === 'heading') void sample.dispose(); } });
    await sample.prepare(document, {
      documentId: document.documentId, generation: 3, signal: new AbortController().signal, resources: scope,
      publish(event) { published.push(event.type); if (event.type === phase) void sample.dispose(); },
    });
    const container = window.document.createElement('div'); reader.append(container);
    let failure: string | undefined;
    try { await sample.mount(container); }
    catch (cause) { failure = cause instanceof Error ? cause.name : 'unknown'; }
    finally { await sample.dispose(); }
    const result = { failure, published, roots: container.childElementCount, outline: sample.getOutline().length, capture: sample.capture().kind };
    container.remove(); return result;
  },
  stats: () => ({ reads, leases, releases, imageRequests, imageReferences, views: events.filter(e => e.type === 'view').length }),
  async settled() { for (let i = 0; i < 6; i++) await frame(); },
};

declare global {
  interface Window {
    markdownFixture: {
      ready: boolean; search(): ReturnType<typeof adapter.getSearchTarget>; capture(): ViewState; restore(state: ViewState): Promise<void>;
      headings(): { id: string; label: string; line: number }[];
      navigate(index: number): Promise<void>; sync(enabled: boolean): void;
      releaseImages(): void; dispose(): Promise<void>; abort(): void;
      disposalAudit(): { retained: string[]; blocks: number; headings: number; decoded: number };
      batchAudit(inert: boolean, cancel: boolean): Promise<{ yields: [number, boolean][]; published: boolean; aborted: boolean; remaining?: number; unsafe?: boolean }>;
      geometryAudit(count: number): Promise<{ hidden: { reads: number; lines: number }; visible: { reads: number; lines: number[] } }>;
      sanitizerAudit(throwing: boolean): Promise<{ failed: boolean; activeAttribute: boolean; removed: number }>;
      reentrantDisposalAudit(phase: 'heading' | 'diagnostic' | 'outline'): Promise<{ failure: string | undefined; published: string[]; roots: number; outline: number; capture: string }>;
      stats(): { reads: number; leases: number; releases: number; imageRequests: number; imageReferences: string[]; views: number };
      settled(): Promise<void>;
    };
  }
}
