import type { DocumentKind } from '../domain/document';

export const iconNames = [
  'appearance', 'arrow-down', 'arrow-up', 'bold', 'copy', 'diagram', 'exit-fullscreen',
  'fit', 'fit-page', 'fit-width', 'format', 'fullscreen', 'heading', 'history',
  'indent', 'italic', 'left', 'markdown', 'minus', 'more', 'open',
  'open-path', 'outdent', 'outline', 'pin', 'plain-text', 'play', 'plus',
  'preview', 'redo', 'reload', 'remove', 'reveal', 'rich-text', 'right',
  'search', 'share', 'sidebar', 'source', 'split', 'sync', 'undo',
  'unpin', 'warning', 'wrap',
] as const;
export type IconName = typeof iconNames[number];

// Quick Look and development fixtures build without the app HTML transform.
const assets = import.meta.env.QF_ICON_TEMPLATES ? null :
  import.meta.glob<string>('../assets/icons/*.svg', { eager: true, query: '?raw', import: 'default' });
const templates = new Map<IconName, SVGSVGElement>();

export function icon(name: IconName): SVGSVGElement {
  let svg = templates.get(name);
  if (!svg) {
    const template = assets ? document.createElement('template') :
      document.querySelector<HTMLTemplateElement>(`#qf-icon-${name}`)!;
    // Only local, bundled assets are used here. Document SVGs never enter this cache.
    if (assets) template.innerHTML = assets[`../assets/icons/${name}.svg`];
    svg = template.content.querySelector('svg')!;
    svg.classList.add('qf-icon');
    svg.setAttribute('aria-hidden', 'true');
    templates.set(name, svg);
  }
  return svg.cloneNode(true) as SVGSVGElement;
}

const typeLabels: Record<DocumentKind, string> = { pdf: 'PDF', markdown: 'M↓', html: '<>', text: 'TXT', code: '{}' };
const languages: Record<string, string> = { json: '{}', xml: '</>', javascript: 'JS', jsx: 'JSX', typescript: 'TS', tsx: 'TSX', css: '#', python: 'Py', go: 'Go' };
export function setTypeIcon(node: HTMLElement, kind: DocumentKind, language: string | null = null): void {
  node.classList.add('type-icon'); node.setAttribute('aria-hidden', 'true'); node.dataset.kind = kind;
  node.textContent = language ? languages[language] ?? typeLabels[kind] : typeLabels[kind];
}
export function setButtonIcon(node: HTMLButtonElement, name: IconName, label: string): void {
  node.replaceChildren(icon(name)); node.title = label; node.setAttribute('aria-label', label);
}
