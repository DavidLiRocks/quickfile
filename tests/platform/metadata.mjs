import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { nativePDFLabels } from '../../scripts/quicklook-labels.mjs';

const info = await readFile('quicklook/Info.plist', 'utf8');
assert.match(info, /<key>QLSupportedContentTypes<\/key><array><string>net\.daringfireball\.markdown<\/string><string>com\.adobe\.pdf<\/string><string>public\.html<\/string><\/array>/);
const appInfo = await readFile('src-tauri/Info.plist', 'utf8');
assert.match(appInfo, /<key>QFFileAssociationPolicy<\/key><string>user-selected<\/string>/);
assert.doesNotMatch(appInfo, /<key>CFBundleURLTypes<\/key>/);
const { bundle } = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const html = bundle.fileAssociations.find(association => association.ext.includes('html'));
assert.deepEqual(html?.ext, ['html', 'htm']);
assert.deepEqual(html?.contentTypes, ['public.html']);
assert.equal(html?.rank, 'Alternate');
const entitlements = await readFile('quicklook/QuickLook.entitlements', 'utf8');
assert.doesNotMatch(entitlements, /application-groups|bookmarks|temporary-exception|read-write/);
const labels = await nativePDFLabels();
assert.equal(Object.keys(labels.messages).length, 14);
for (const [locale, catalog] of Object.entries(labels.messages)) {
  const original = JSON.parse(await readFile(`src/i18n/messages/${locale}.json`, 'utf8'));
  for (const [key, value] of Object.entries(catalog)) assert.equal(value, original[key]);
}
assert.equal(labels.aliases.chi, 'zh');
console.log('Platform metadata: Markdown/PDF/HTML preview claims, HTML document association, sandbox, 14 shared native PDF catalogs passed.');
