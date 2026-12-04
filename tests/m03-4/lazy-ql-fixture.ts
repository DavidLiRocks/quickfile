import { QuickLookRuntime } from '../../src/quicklook/runtime';
import { I18nService } from '../../src/i18n/service';
import { loadCatalog, type Catalog } from '../../src/i18n/catalogs';
import type { SupportedLocale } from '../../src/contracts/v03';
import type { TextPreviewAdapter } from '../../src/renderers/contracts';
const gates: { locale: SupportedLocale; resolve(value: Catalog): void; reject(error: Error): void }[] = [], messages: Record<string, unknown>[] = [];
const runtime = new QuickLookRuntime(document.querySelector('#preview')!, {
  native: async message => { messages.push(message); return true; },
  createI18n: env => new I18nService({ languages: env.preferredLanguages, loader: locale => new Promise((resolve, reject) => gates.push({ locale, resolve, reject })), diagnostic() {} }),
  createServices(context) { let node: HTMLElement | undefined;
    const adapter = { async prepareText() {}, async mount(parent: HTMLElement) { node = document.createElement('section'); node.textContent = context.input.text; parent.append(node);
      context.publish({ type: 'outline', outline: [{ id: 'original', label: context.input.text, level: 1, target: { kind: 'markdown', blockId: 'original', sourceLine: 0 }, children: [] }] }); },
      async restore() {}, async navigate() {}, setInteractive() {}, async dispose() { node?.remove(); },
    } as unknown as TextPreviewAdapter;
    return { adapter, dispose() {} };
  },
});
Object.assign(window, { qlLazy: { runtime, messages, gates, async release(index: number) { const g = gates[index]; g.resolve(await loadCatalog(g.locale)); }, fail(index: number) { gates[index].reject(Error('LOCAL_CATALOG_UNAVAILABLE')); } } });
