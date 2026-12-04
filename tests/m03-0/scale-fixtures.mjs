import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { markdownBenchmark } from '../acceptance/performance/fixtures.mjs';
import { pdfSample } from '../pdf/samples.ts';
export const SEED = 0x03002026;
export const sha256 = b => createHash('sha256').update(b).digest('hex');
const repo = fileURLToPath(new URL('../../', import.meta.url));
const size = 100 * 1024;
function padded(prefix, suffix, unit, target = size) {
  const remaining = target - Buffer.byteLength(prefix + suffix);
  if (remaining < 0) throw new Error('FIXTURE_SIZE');
  const count = Math.floor(remaining / Buffer.byteLength(unit));
  return Buffer.from(prefix + unit.repeat(count) + ' '.repeat(remaining - count * Buffer.byteLength(unit)) + suffix);
}
export function templates() {
  const code = {
    json: padded('[\n', '\n0\n]\n', '  {"label":"中文 review","value":42},\n'),
    xml: padded('<?xml version="1.0"?><items>\n', '</items>\n', '  <item value="42">中文 review</item>\n'),
    javascript: padded('// JavaScript\n', '\n', 'void "中文 review";\n'),
    jsx: padded('// JSX\n', '\n', 'void <span>中文 review</span>;\n'),
    typescript: padded('// TypeScript\n', '\n', 'void (42 as number);\n'),
    tsx: padded('// TSX\n', '\n', 'void <span>{42 as number}</span>;\n'),
    css: padded('/* CSS */\n', '\n', '.sample { color: #123456; margin: 1px; }\n'),
    python: padded('# Python\n', '\n', 'value = "中文 review"\n'),
    go: padded('package main\nfunc main() {\n', '\n}\n', '_ = "中文 review"\n'),
  };
  const matrix = JSON.parse(readFileSyncLocal('tests/fixtures/diagrams/matrix.json'));
  const selected = ['mermaid','dot','flow','sequence'].map(engine => matrix.find(x => x.engine === engine));
  const ten = [...selected, ...selected, ...selected.slice(0, 2)];
  return {
    markdown: markdownBenchmark(), text: padded('Standard text\n', '\n', 'A normal paragraph for 中文 reading and review.\n'),
    html: padded('<!doctype html><meta charset="utf-8"><h1>Scale report</h1>\n', '<h2>End</h2>\n', '<p>Ordinary 中文 review paragraph.</p>\n'),
    pdf: Buffer.from(pdfSample({ pages: 2, outline: true })),
    'markdown-10-diagrams': Buffer.from('# Ten mixed diagrams\n\n' + ten.map((x, i) => `## Figure ${i + 1}\n\n\`\`\`${x.engine}\n${x.source}\n\`\`\`\n`).join('\n')),
    ...code,
  };
}
// Node 26 handles the existing .ts PDF builder without an extra runtime dependency.
import { readFileSync } from 'node:fs';
function readFileSyncLocal(p) { return readFileSync(path.join(repo, p), 'utf8'); }
const ext = { markdown: 'md', text: 'txt', html: 'html', pdf: 'pdf', json: 'json', xml: 'xml', javascript: 'js', jsx: 'jsx', typescript: 'ts', tsx: 'tsx', css: 'css', python: 'py', go: 'go', 'markdown-10-diagrams': 'md' };
export function scaleManifest(count, data = templates()) {
  if (![20, 1000, 10000].includes(count)) throw new Error('Only SCALE-20/1000/10000 supported');
  let state = SEED;
  const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
  const kinds = ['markdown','html','pdf','text','json','xml','javascript','jsx','typescript','tsx','css','python','go'];
  const variants = ['same-name','中文 长文件名 报告 review 2026','emoji 📄 review'];
  const descriptors = Object.fromEntries(Object.entries(data).map(([kind, bytes]) => [kind, { bytes: bytes.length, sha256: sha256(bytes) }]));
  const pinnedCount = count / 10;
  const entries = Array.from({ length: count }, (_, i) => {
    const kind = kinds[i % kinds.length], tag = random().toString(16).padStart(8, '0');
    const name = variants[i % variants.length];
    return { id: `SCALE-${count}-${String(i + 1).padStart(5, '0')}`, path: `documents/${String(i).padStart(5,'0')}-${tag}/${name}.${ext[kind]}`, template: kind, group: i < pinnedCount ? 'pinned' : 'reading', logicalIndex: i, ...descriptors[kind] };
  });
  const stable = { schemaVersion: 1, id: `SCALE-${count}`, seed: SEED, generatorVersion: 2, pinnedCount, readingCount: count - pinnedCount, activeId: entries[0].id,
    missingVariant: { rule: 'entry.logicalIndex % 10 === 9', expectedMissing: count / 10 },
    activeTenDiagramsVariant: { activeId: entries[0].id, template: 'markdown-10-diagrams', ...descriptors['markdown-10-diagrams'] }, entries };
  return { ...stable, manifestSha256: sha256(JSON.stringify(stable)) };
}
/** Only creates its own mkdtemp tree under the OS temp root; never accepts a destination path. */
export async function materializeScale(count, { missing = false, tenDiagrams = false } = {}) {
  const data = templates(), manifest = scaleManifest(count, data);
  const tempRoot = await realpath(tmpdir());
  if (tempRoot === repo || tempRoot.startsWith(repo + path.sep)) throw new Error('TEMP_INSIDE_SOURCE');
  const root = await mkdtemp(path.join(tempRoot, 'quickfile-m03-scale-'));
  try {
    const canonical = path.join(root, 'templates'); await mkdir(canonical);
    for (const [kind, bytes] of Object.entries(data)) await writeFile(path.join(canonical, `${kind}.${ext[kind]}`), bytes, { flag: 'wx' });
    for (const entry of manifest.entries) {
      if (missing && entry.logicalIndex % 10 === 9) continue;
      const destination = path.join(root, entry.path); await mkdir(path.dirname(destination), { recursive: true });
      const kind = tenDiagrams && entry.id === manifest.activeId ? 'markdown-10-diagrams' : entry.template;
      await copyFile(path.join(canonical, `${kind}.${ext[kind]}`), destination, constants.COPYFILE_FICLONE);
    }
    const receipt = { ...manifest, variant: { missing, tenDiagrams }, root, status: 'fixture-preparation-only-no-product-measurement' };
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    return receipt;
  } catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
}
export async function verifyScale(receipt) {
  let verified = 0, missing = 0;
  const data = templates();
  for (const entry of receipt.entries) {
    const kind = receipt.variant.tenDiagrams && entry.id === receipt.activeId ? 'markdown-10-diagrams' : entry.template;
    try {
      const bytes = await readFile(path.join(receipt.root, entry.path));
      if (receipt.variant.missing && entry.logicalIndex % 10 === 9) throw new Error('EXPECTED_MISSING_EXISTS');
      if (sha256(bytes) !== sha256(data[kind])) throw new Error('FIXTURE_HASH_MISMATCH'); verified++;
    } catch (error) { if (error.code === 'ENOENT' && receipt.variant.missing && entry.logicalIndex % 10 === 9) missing++; else throw error; }
  }
  return { id: receipt.id, manifestSha256: receipt.manifestSha256, variant: receipt.variant, verified, missing };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, countArg, variant] = process.argv.slice(2), count = Number(countArg);
  if (mode === 'manifest') console.log(JSON.stringify(scaleManifest(count), null, 2));
  else if (mode === 'generate') console.log(JSON.stringify(await materializeScale(count, { missing: variant === 'missing', tenDiagrams: variant === 'ten-diagrams' }), null, 2));
  else throw new Error('scale-fixtures.mjs manifest|generate 20|1000|10000 [missing|ten-diagrams]');
}
