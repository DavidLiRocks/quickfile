import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { nativePDFLabels } from '../../scripts/quicklook-labels.mjs';

const info = await readFile('quicklook/Info.plist', 'utf8');
assert.match(info, /<key>QLSupportedContentTypes<\/key><array><string>net\.daringfireball\.markdown<\/string><string>com\.adobe\.pdf<\/string><\/array>/);
assert.match(await readFile('src-tauri/Info.plist', 'utf8'), /<key>QFFileAssociationPolicy<\/key><string>user-selected<\/string>/);
const entitlements = await readFile('quicklook/QuickLook.entitlements', 'utf8');
assert.doesNotMatch(entitlements, /application-groups|bookmarks|temporary-exception|read-write/);
const labels = await nativePDFLabels();
assert.equal(Object.keys(labels.messages).length, 14);
for (const [locale, catalog] of Object.entries(labels.messages)) {
  const original = JSON.parse(await readFile(`src/i18n/messages/${locale}.json`, 'utf8'));
  for (const [key, value] of Object.entries(catalog)) assert.equal(value, original[key]);
}
assert.equal(labels.aliases.chi, 'zh');
console.log('Platform metadata: Markdown/PDF claims, unchanged sandbox, 14 shared native PDF catalogs passed.');
