import type { DocumentKind } from '../domain/document';

export type IconName = 'sidebar' | 'open' | 'open-path' | 'copy' | 'markdown' | 'plain-text' | 'rich-text' | 'reveal' | 'pin' | 'unpin' | 'outline-pin' | 'remove' | 'reload' | 'outline' | 'fullscreen' | 'exit-fullscreen' | 'left' | 'right' | 'warning' | 'source' | 'diagram' | 'fit' | 'minus' | 'plus' | 'appearance' | 'language' | 'share';
const paths: Record<IconName, string> = {
  sidebar: 'M4.5 4.5h15a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z M9 5v14 M5.5 8h.5 M5.5 11h.5 M5.5 14h.5',
  share: 'M8 9H5v12h14V9h-3 M12 15V3 M8.5 6.5 12 3l3.5 3.5',
  open: 'M3 6h6l2 2h10l-3 11H3z M3 6V4h7l2 2h6v2',
  'open-path': 'M13 3h3l4 4v14H7v-4 M16 3v5h4 M3 12h10 M9 8l4 4-4 4',
  copy: 'M6 15Q4 15 4 11V8Q4 4 8 4H11Q15 4 15 6 M9 13Q9 9 13 9H16Q20 9 20 13V16Q20 20 16 20H13Q9 20 9 16Z',
  markdown: 'M3 18V6l4 7 4-7v12 M18 6v12 M15 15l3 3 3-3',
  'plain-text': 'M4 5h16 M4 10h8 M4 15h16 M4 20h8',
  'rich-text': 'M4 4h6 M7 4v8 M15 4h5 M15 12h5 M4 20h16',
  reveal: 'M3 7V4h7l2 3h9v13H3z M8 13h8 M13 10l3 3-3 3',
  pin: 'm9 3 6 0-1 6 4 4v2h-5v6l-2-3v-3H6v-2l4-4z',
  unpin: 'M3 3l18 18 M9 3h6l-1 6 4 4v2h-3 M11 15v6l2-3 M6 15v-2l2-2',
  'outline-pin': 'M12 16v5 M9 3h6C17.5 3 17.5 6 15 6v4.5C15 11.5 19 12 19 15Q19 16 18 16H6Q5 16 5 15C5 12 9 11.5 9 10.5V6C6.5 6 6.5 3 9 3Z',
  remove: 'm6 6 12 12 M18 6 6 18', reload: 'M20 11a8 8 0 1 0-2 6 M20 4v7h-7',
  outline: 'M8 5h13 M8 12h13 M8 19h13 M3 5h1 M3 12h1 M3 19h1',
  fullscreen: 'M9 3H3v6 M15 3h6v6 M3 15v6h6 M21 15v6h-6',
  'exit-fullscreen': 'M3 9h6V3 M21 9h-6V3 M9 21v-6H3 M15 21v-6h6',
  source: 'm8 6-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18', diagram: 'M3 3h7v6H3z M14 15h7v6h-7z M6 9v9h8 M17 15V6h-7',
  fit: 'M3 8V3h5 M16 3h5v5 M3 16v5h5 M21 16v5h-5', minus: 'M4 12h16', plus: 'M4 12h16 M12 4v16',
  left: 'm14 6-6 6 6 6', right: 'm10 6 6 6-6 6',
  warning: 'm12 3 10 18H2z M12 9v5 M12 17v1',
  appearance: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M5 19l1.5-1.5 M17.5 6.5 19 5',
  language: 'M3 12h18 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 3c-5 5-5 13 0 18 M12 3c5 5 5 13 0 18',
};
export function icon(name: IconName): SVGSVGElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('viewBox', '0 0 24 24'); node.setAttribute('aria-hidden', 'true'); node.setAttribute('class', 'qf-icon');
  const path = document.createElementNS(node.namespaceURI, 'path');
  path.setAttribute('d', paths[name]); path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round'); node.append(path);
  return node;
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
