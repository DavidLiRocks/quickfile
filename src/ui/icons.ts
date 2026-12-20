import type { DocumentEntry } from '../domain/document';
import { fileTypeForName } from '../domain/file-types';

export const iconNames = [
  'appearance', 'arrow-down', 'arrow-up', 'bold', 'code-block', 'copy', 'diagram', 'exit-fullscreen',
  'fit', 'fit-page', 'fit-width', 'focus-mode', 'format', 'fullscreen', 'heading', 'history',
  'image', 'indent', 'inline-math', 'italic', 'left', 'link', 'markdown', 'math-block', 'minus', 'open',
  'open-path', 'ordered-list', 'outdent', 'outline', 'pin', 'plain-text', 'play', 'plus',
  'preview', 'redo', 'reload', 'remove', 'reveal', 'rich-text', 'right',
  'rule', 'search', 'settings', 'share', 'sidebar', 'source', 'split', 'task-list', 'undo',
  'unpin', 'warning', 'wrap',
  'type-code', 'type-config', 'type-css', 'type-file', 'type-go', 'type-html', 'type-javascript',
  'type-json', 'type-log', 'type-markdown', 'type-pdf', 'type-python', 'type-table', 'type-typescript', 'type-xml',
  'zoom-in', 'zoom-out',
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
    const walker = svg.ownerDocument!.createTreeWalker(svg, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
    for (const text of textNodes) text.remove();
    svg.classList.add('qf-icon');
    svg.setAttribute('aria-hidden', 'true');
    templates.set(name, svg);
  }
  return svg.cloneNode(true) as SVGSVGElement;
}

type IconDocument = Pick<DocumentEntry, 'displayName' | 'kind' | 'language'>;
const configNames = new Set(['.env', '.gitignore', 'package.json', 'tsconfig.json', 'jsconfig.json', 'pom.xml']);
const languageIcons = new Map<string, IconName>([
  ['json', 'type-json'], ['xml', 'type-xml'], ['css', 'type-css'],
  ['javascript', 'type-javascript'], ['jsx', 'type-javascript'],
  ['typescript', 'type-typescript'], ['tsx', 'type-typescript'],
  ['python', 'type-python'], ['go', 'type-go'],
]);

// Refine the display only: a config file still opens with its registered language.
export function typeIconFor({ displayName, kind, language }: IconDocument): IconName {
  const name = displayName.toLowerCase();
  if (configNames.has(name)) return 'type-config';
  const type = fileTypeForName(displayName);
  if (type?.kind === 'text') {
    if (/\.(ini|conf|cfg|properties|ya?ml|toml)$/.test(name)) return 'type-config';
    if (/\.[ct]sv$/.test(name)) return 'type-table';
    if (name.endsWith('.log')) return 'type-log';
    return 'plain-text';
  }
  switch (type?.kind ?? kind) {
    case 'markdown': return 'type-markdown';
    case 'html': return 'type-html';
    case 'pdf': return 'type-pdf';
    case 'code': return languageIcons.get(type?.language ?? language ?? '') ?? 'type-code';
    default: return 'type-file';
  }
}

export function setTypeIcon(node: HTMLElement, entry: IconDocument): void {
  const name = typeIconFor(entry);
  if (node.dataset.icon === name && node.dataset.kind === entry.kind) return;
  node.classList.add('type-icon');
  node.setAttribute('aria-hidden', 'true');
  node.dataset.kind = entry.kind;
  node.dataset.icon = name;
  node.replaceChildren(icon(name));
}
export function setButtonIcon(node: HTMLButtonElement, name: IconName, label: string): void {
  node.replaceChildren(icon(name)); node.title = label; node.setAttribute('aria-label', label);
}
