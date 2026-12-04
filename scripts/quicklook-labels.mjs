import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

// Resource generation only: one source for native PDF and web Markdown labels.
export async function nativePDFLabels(root = '.') {
  const directory = path.join(root, 'src/i18n/messages');
  const result = { aliases: JSON.parse(await readFile(path.join(root, 'src/i18n/locale-aliases.json'), 'utf8')), messages: {} };
  for (const name of (await readdir(directory)).filter(name => name.endsWith('.json')).sort()) {
    const catalog = JSON.parse(await readFile(path.join(directory, name), 'utf8'));
    result.messages[name.slice(0, -5)] = Object.fromEntries(['quicklook.outline', 'outline.title', 'outline.pdfEmpty', 'outline.untitled'].map(key => {
      if (typeof catalog[key] !== 'string' || !catalog[key]) throw new Error(`QUICKLOOK_PDF_LABEL_MISSING:${name}:${key}`);
      return [key, catalog[key]];
    }));
  }
  return result;
}
