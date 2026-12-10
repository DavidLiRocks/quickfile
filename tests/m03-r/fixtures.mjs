import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
export const sha256 = value => createHash('sha256').update(value).digest('hex');
// These identities are immutable across versions. Updating a manifest alone may
// not silently replace the user's original with an easier regression sample.
export const originals = [
  { id: 'PREVIEW-TALKLITE', kind: 'html', sha256: '457d07b3779299bdfa67ccdf895894a54a88d1013223cb3aa0acfde96539de10', bytes: 218471, lines: 3779, headings: 449 },
  { id: 'PREVIEW-ARM-LITE', kind: 'html', sha256: '9f5b60c69000174b95c9ddd54b8eda3c153b492b97985b7d53230727784d0cf8', bytes: 249678, lines: 264, headings: 44 },
  { id: 'PREVIEW-CHATKIT', kind: 'markdown', sha256: 'bdffb8f86841ac847c7b5a0eafcd5b3990c20fdf1589c65f134fcd3b23a50bc0', bytes: 27604, lines: 288, headings: 13 },
];
export async function verifyOriginals(root = process.cwd()) {
  const manifestBytes = await readFile(path.join(root, 'tests/fixtures/preview-regressions/manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  if (manifest.schemaVersion !== 1 || manifest.fixtures.length !== originals.length) throw Error('PREVIEW_FIXTURE_MANIFEST');
  const fixtures = [];
  for (const expected of originals) {
    const row = manifest.fixtures.find(f => f.id === expected.id);
    if (!row || Object.keys(expected).some(key => row[key] !== expected[key]) || path.basename(row.file) !== row.file) throw Error('PREVIEW_FIXTURE_IDENTITY');
    const bytes = await readFile(path.join(root, 'tests/fixtures/preview-regressions', row.file));
    if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256 || bytes.toString().split('\n').length - Number(bytes.toString().endsWith('\n')) !== expected.lines) throw Error('PREVIEW_FIXTURE_BYTES');
    fixtures.push({ ...row, text: bytes.toString('utf8') });
  }
  return { manifestSha256: sha256(manifestBytes), fixtures };
}

export const previewExtraInputs = ['tests/html/parser.test.ts', 'tests/unit/mermaid-policy.test.ts', 'tests/m03-0/preview-baseline.test.ts', 'package.json', 'package-lock.json', 'src-tauri/src/resources.rs', 'src-tauri/src/native_fs.rs', 'src-tauri/Cargo.lock', 'scripts/release.mjs', 'scripts/macos-release-config.mjs'];
export async function previewInputInventory(root = process.cwd()) {
  const { readdir } = await import('node:fs/promises');
  const files = [...previewExtraInputs];
  async function collect(directory) {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      const file = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) await collect(file);
      else if (entry.isFile()) files.push(file);
      else throw Error(`PREVIEW_INPUT_NOT_REGULAR: ${file}`);
    }
  }
  for (const directory of ['src', 'tests/m03-r', 'tests/fixtures/preview-regressions']) await collect(directory);
  return Promise.all([...new Set(files)].sort().map(async file => ({ path: file, sha256: sha256(await readFile(path.join(root, file))) })));
}
export async function verifyPreviewInputs(expected, root = process.cwd()) {
  const current = await previewInputInventory(root);
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw Error('PREVIEW_INPUT_INVENTORY_CHANGED');
  return current;
}
