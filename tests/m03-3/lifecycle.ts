import { QuickLookRuntime, type RunContext } from '../../src/quicklook/runtime';
import type { TextPreviewAdapter } from '../../src/renderers/contracts';
const contexts: RunContext[] = [], gates: { resolve(): void }[] = [], messages: unknown[] = [];
let holdDispose = false, failPrepare = false;
const runtime = new QuickLookRuntime(document.querySelector('#probe')!, {
  async native(message) { messages.push(message); return true; },
  createServices(context) {
    const index = contexts.push(context) - 1; let root: HTMLElement | undefined;
    const fail = failPrepare, hold = holdDispose; failPrepare = false; holdDispose = false;
    const adapter = {
      async prepareText() { if (fail) throw Error('TEST_PREPARE_FAILURE'); },
      async mount(host: HTMLElement) {
        root = document.createElement('section'); root.className = 'qf-md-preview'; root.tabIndex = 0; root.textContent = context.input.text; host.append(root);
        context.publish({ type: 'outline', outline: [{ id: 'root', label: context.input.name, level: 1, target: { kind: 'markdown', blockId: 'root', sourceLine: 0 }, children: [] }] });
      },
      async restore() {}, setInteractive() {}, async navigate() {},
      async dispose() { if (hold) await new Promise<void>(resolve => { gates[index] = { resolve }; }); root?.remove(); },
    } as unknown as TextPreviewAdapter;
    return { adapter, dispose() {} };
  },
});
Object.assign(window, { lifecycle: { runtime, contexts, messages,
  holdDispose() { holdDispose = true; }, failPrepare() { failPrepare = true; },
  release(index: number) { gates[index]?.resolve(); },
} });
