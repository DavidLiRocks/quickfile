import { mkdtemp, mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfSample } from '../../pdf/samples.ts';
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function pngChunk(type, bytes) {
  const label = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length); let value = 0xffffffff;
  for (const byte of Buffer.concat([label, bytes])) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1)); }
  crc.writeUInt32BE((value ^ 0xffffffff) >>> 0); return Buffer.concat([size, label, bytes, crc]);
}
function noisePng() {
  const width = 1024, height = 600, raw = Buffer.alloc((width * 3 + 1) * height), header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  let seed = 0x51f17e;
  for (let y = 0; y < height; y++) for (let x = 1; x <= width * 3; x++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; raw[y * (width * 3 + 1) + x] = seed & 255; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
export function markdownBenchmark(title = 'Performance Markdown') {
  const lines = Array.from({ length: 1000 }, (_, i) => i === 0 ? `# ${title}` : i % 50 === 0 ? `## Section ${i / 50}` : i % 4 === 0 ? '' : `Reading line ${i}: 中文阅读 `);
  let left = 100 * 1024 - Buffer.byteLength(lines.join('\n'));
  const candidates = lines.map((line, i) => line && !line.startsWith('#') ? i : -1).filter(i => i >= 0);
  for (let j = 0; j < candidates.length; j++) { const add = Math.ceil(left / (candidates.length - j)); lines[candidates[j]] += 'x'.repeat(add); left -= add; }
  const bytes = Buffer.from(lines.join('\n')); if (bytes.length !== 100 * 1024) throw new Error('MD_STANDARD_SIZE'); return bytes;
}
export async function performanceFixtures(parent = tmpdir()) {
  const root = await mkdtemp(path.join(parent, 'quickfile-performance-')), files = {}, entries = [];
  async function put(id, name, bytes, description, extra = {}) {
    const file = path.join(root, name); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, bytes);
    files[id] = file; entries.push({ id, path: name, bytes: bytes.length, sha256: sha256(bytes), description, ...extra }); return file;
  }
  const md = markdownBenchmark(); await put('MD-A', 'standard.md', md, '100 KiB, exactly 1000 logical lines, no diagrams', { logicalLines: 1000, license: 'Generated project input' });
  const image = noisePng(), font = await readFile(path.join(repo, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'));
  const resourceTarget = 2 * 1024 * 1024;
  const cssBase = '@font-face{font-family:PerfLocal;src:url(local.ttf)}body{font-family:PerfLocal}img{max-width:100%}';
  const cssBytes = resourceTarget - image.length - font.length;
  if (cssBytes < Buffer.byteLength(cssBase) + 4) throw new Error('RESOURCE_STANDARD_SIZE');
  const css = Buffer.from(cssBase + '/*' + 'p'.repeat(cssBytes - Buffer.byteLength(cssBase) - 4) + '*/');
  await put('PERF-IMAGE', 'resources/noise.png', image, 'Deterministic seeded RGB 1024×600 PNG');
  await put('PERF-FONT', 'resources/local.ttf', font, 'Unmodified Liberation local font', { license: 'GPL-2.0 with font exception; adjacent LICENSE_LIBERATION' });
  await put('PERF-CSS', 'resources/style.css', css, 'Real local font CSS; explicit comment padding fixes total loaded resource bytes to 2 MiB');
  await put('PERF-FONT-LICENSE', 'resources/LICENSE_LIBERATION', await readFile(path.join(repo, 'node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION')), 'Original font license; not a loaded reading resource');
  const prefix = '<!doctype html><link rel="stylesheet" href="resources/style.css"><h1>Performance HTML</h1><img alt="seeded image" src="resources/noise.png">';
  const suffix = '<h2>End</h2>', paragraph = '<p>Reading ordinary local HTML paragraph with stable anchor.</p>';
  const remaining = 500 * 1024 - Buffer.byteLength(prefix + suffix);
  const paragraphs = paragraph.repeat(Math.floor(remaining / paragraph.length));
  const html = Buffer.from(prefix + paragraphs + 'z'.repeat(remaining - paragraphs.length) + suffix);
  await put('HTML-A', 'standard.html', html, 'Exactly 500 KiB HTML + exactly 2 MiB loaded local PNG/font/CSS', { loadedResourceBytes: image.length + font.length + css.length });
  const pdf = pdfSample({ pages: 200, padding: 52000, outline: true });
  await put('PDF-A', 'standard.pdf', pdf, '200-page text PDF, approximately 10 MiB, first-page text + bookmarks', { pages: 200, generator: 'tests/pdf/samples.ts' });
  const matrix = JSON.parse(await readFile(path.join(repo, 'tests/fixtures/diagrams/matrix.json'), 'utf8'));
  const selected = ['mermaid', 'dot', 'flow', 'sequence'].map(engine => matrix.find(row => row.engine === engine));
  for (const sample of selected) {
    if (sample.items > 50) throw new Error('FIRST_DIAGRAM_MODEL');
    await put(`FIRST-${sample.engine}`, `first-${sample.engine}.md`, Buffer.from(`# First ${sample.engine}\n\n\`\`\`${sample.engine}\n${sample.source}\n\`\`\`\n`), 'First engine sample; include module/engine initialization and visible decoded image', { engine: sample.engine, modelItems: sample.items, engineFixture: sample.id });
  }
  const ten = selected.concat(selected, selected.slice(0, 2));
  await put('MD-TEN', 'ten-diagrams.md', Buffer.from('# Ten mixed diagrams\n\n' + ten.map((row, i) => `## Figure ${i + 1}\n\n\`\`\`${row.engine}\n${row.source}\n\`\`\`\n`).join('\n')), '10 mixed engine diagrams; additional memory scenario');
  const mixed = [];
  for (let i = 0; i < 20; i++) {
    const id = `PERF-${String(i + 1).padStart(2, '0')}`, type = ['MD-A', 'PDF-A', 'HTML-A'][i % 3], ext = path.extname(files[type]);
    const file = path.join(root, id + ext); await copyFile(files[type], file, constants.COPYFILE_FICLONE);
    files[id] = file; mixed.push(file); const input = entries.find(row => row.id === type);
    entries.push({ ...input, id, path: path.basename(file), description: `Distinct native identity; same standard bytes as ${type}` });
  }
  const manifest = { schemaVersion: 1, status: 'inputs-only-no-performance-results', root, files, mixed,
    mixedWithDiagrams: [files['MD-TEN'], ...mixed.slice(1)], returnToIndex: 0, entries,
    generator: 'tests/acceptance/performance/fixtures.mjs; pdf builder reused', license: 'Generated inputs except unmodified bundled Liberation font with original license' };
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n'); return manifest;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(path.join((await performanceFixtures()).root, 'manifest.json'));
