import { createMarkdownDiagramService, type DiagramCommittedOutput, type MarkdownDiagramServiceController } from '../../src/renderers/diagrams/service';
import { ThemeService } from '../../src/settings/theme';
import { I18nService } from '../../src/i18n/service';
import type { DiagramInput, DiagramOutput } from '../../src/renderers/diagrams/contracts';
const root = document.querySelector<HTMLElement>('#diagrams')!;
const theme = new ThemeService('light', matchMedia('(prefers-color-scheme: dark)'), document.documentElement);
const i18n = new I18nService({ languages: ['en'], root: document.documentElement });
const output: DiagramCommittedOutput[] = [], reservations = new Map<number, number>();
const calls: { input: DiagramInput; resolve(value: DiagramOutput): void; reject(cause: Error): void }[] = [];
let service: MarkdownDiagramServiceController | undefined, abort = new AbortController(), generation = 0;
let holdDecode = false;
const decodes: (() => void)[] = [], originalDecode = HTMLImageElement.prototype.decode;
HTMLImageElement.prototype.decode = function() { const decoded = originalDecode.call(this); return holdDecode ? decoded.then(() => new Promise<void>(resolve => decodes.push(resolve))) : decoded; };
const urls = new Set<string>(), create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = value => { const url = create(value); urls.add(url); return url; };
URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
function mount(fake = false) {
  abort.abort(); service?.dispose(); root.replaceChildren(); output.length = 0; calls.length = 0; reservations.clear(); abort = new AbortController(); generation++;
  service = createMarkdownDiagramService({ themeProvider: theme, i18n, onOutput: value => output.push(value), ...(fake ? {
    createFrameEngine: () => ({ render: input => new Promise<DiagramOutput>((resolve, reject) => calls.push({ input, resolve, reject })), dispose() {} }),
  } : {}) });
  const defs = fake ? [{ language: 'mermaid', source: 'graph TD\nA-->B' }] : [
    { language: 'mermaid', source: 'graph TD\nA-->B' }, { language: 'dot', source: 'digraph { A [color="#cc0000",fontcolor="#cc0000"]; A -> B }' },
    { language: 'flow', source: 'st=>start: Start\nop=>operation: Step\nst->op' }, { language: 'sequence', source: 'Alice->Bob: Hello' },
  ];
  for (const [index, definition] of defs.entries()) {
    const element = document.createElement('section'); element.className = 'slot'; element.dataset.index = String(index); root.append(element);
    service.attach({ ...definition, id: String(index), sourceLine: index, endLineExclusive: index + 2 }, element, {
      documentId: `theme-${generation}`, generation, signal: abort.signal, layoutChanged() {}, reserveDecodedNodes(count) { reservations.set(index, count); return count < 50_000; },
    });
  }
}
Object.assign(window, { m034diagrams: { theme, i18n, mount,
  result: () => ({ output, calls: calls.map(call => call.input), snapshot: service?.snapshot(), urls: urls.size, reservations: [...reservations.values()] }),
  resolve: (index: number) => calls[index].resolve({ model: { diagramType: 'flowchart', itemCount: 2, edgeCount: 1, warnings: [] }, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000"><rect x="1" y="1" width="998" height="998" fill="${getComputedStyle(document.documentElement).getPropertyValue('--surface-' + calls[index].input.theme)}" stroke="#888888"/></svg>`, parseMs: 1, layoutMs: 1, svgNodes: 2 }),
  reject: (index: number) => calls[index].reject(Error('DIAGRAM_PARSE_FAILED')),
  holdDecode: (hold: boolean) => { holdDecode = hold; if (!hold) for (const resolve of decodes.splice(0)) resolve(); },
  dispose: () => { abort.abort(); service?.dispose(); },
} });
mount();
