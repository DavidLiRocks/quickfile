import type { DocumentEntry } from '../domain/document';

export function documentPathLabels(documents: readonly DocumentEntry[]): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const document of documents) {
    const sameName = documents.filter(other => other.displayName === document.displayName);
    if (sameName.length < 2) continue;
    const parent = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(0, -1);
    const parts = parent(document.displayPath);
    let count = 1;
    while (count < parts.length && sameName.some(other => other.id !== document.id
      && parent(other.displayPath).slice(-count).join('/') === parts.slice(-count).join('/'))) count += 1;
    labels.set(document.id, (count < parts.length ? '…/' : '/') + parts.slice(-count).join('/'));
  }
  return labels;
}
