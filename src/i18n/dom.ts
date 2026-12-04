import { appI18n, uiText } from './app';
import { catalogs, type MessageKey } from './catalogs';
const keyByText = new Map<string, MessageKey>();
const indexed = new WeakSet<object>();
function indexLoadedCatalogs(): void {
  for (const catalog of Object.values(catalogs)) {
    if (!catalog || indexed.has(catalog)) continue; indexed.add(catalog);
    for (const [key, value] of Object.entries(catalog)) {
      if (typeof value === 'string' && !value.includes('{') && !keyByText.has(value)) keyByText.set(value, key as MessageKey);
    }
  }
}
/** Only explicitly registered application chrome is bound. Never run over document/editor content. */
export function chromeLabel(node: HTMLElement, label: string, kind: 'text' | 'icon' = 'text'): void {
  indexLoadedCatalogs();
  const key = keyByText.get(label);
  if (key) { node.dataset.uiMessage = key; node.dataset.uiMessageKind = kind; }
  else { delete node.dataset.uiMessage; delete node.dataset.uiMessageKind; }
}
export function refreshChrome(root: HTMLElement): void {
  for (const node of root.querySelectorAll<HTMLElement>('[data-ui-message]')) {
    const label = uiText(node.dataset.uiMessage as MessageKey);
    if (node.dataset.uiMessageKind === 'icon') { node.title = label; node.setAttribute('aria-label', label); if (node.dataset.label !== undefined) node.dataset.label = label; }
    else node.textContent = label;
  }
}
/** Bind only a popup's own labels/attributes, never diagnostic bodies or user form values. */
export function bindPopupChrome(root: HTMLElement): () => void {
  indexLoadedCatalogs();
  const bindings: { node: HTMLElement; attribute: string | null; key: MessageKey }[] = [];
  for (const node of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
    for (const attribute of ['aria-label', 'title', 'placeholder']) {
      const key = keyByText.get(node.getAttribute(attribute) ?? ''); if (key) bindings.push({ node, attribute, key });
    }
    if (!node.children.length && !['INPUT', 'TEXTAREA', 'OPTION'].includes(node.tagName)) {
      const key = keyByText.get(node.textContent ?? ''); if (key) bindings.push({ node, attribute: null, key });
    }
  }
  return appI18n.subscribe(() => { for (const { node, attribute, key } of bindings) { if (attribute) node.setAttribute(attribute, uiText(key)); else node.textContent = uiText(key); } });
}
