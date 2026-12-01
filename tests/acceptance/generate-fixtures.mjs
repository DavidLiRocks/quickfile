import { mkdtemp, mkdir, writeFile, readFile, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { pdfSample } from '../pdf/samples.ts';
import { AC46_LIMITS_MARKDOWN, AC46_TIMEOUT_MARKDOWN } from '../../src/testing/diagram-limit-inputs.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, bytes) {
  const label = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length); crc.writeUInt32BE(crc32(Buffer.concat([label, bytes])));
  return Buffer.concat([size, label, bytes, crc]);
}
function png(width, height) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height, 0x88);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Inputs only: no product imports, app state injection or native command mocks. */
export async function generateFixtures(parent = tmpdir()) {
  const root = await mkdtemp(path.join(parent, 'fast-file-acceptance-'));
  const files = {}, manifest = [];
  async function put(id, relative, bytes, expected, license = 'Generated test input; project test material') {
    const file = path.join(root, relative); await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes); const data = await readFile(file);
    files[id] = file;
    manifest.push({ id, path: relative, bytes: data.length, sha256: digest(data), expected, license });
    return file;
  }
  const filler = Array.from({ length: 80 }, (_, i) => `段落 ${i}：中文、emoji 📖，用于独立位置与滚动检查。\n\n`).join('');
  const md = `# Acceptance A\n\n[Second repeat](#repeat-1)\n\n## Parent\n\n${filler}### Child\n\n${filler}## Repeat\n\n${filler}## Repeat\n\n${filler}#### Skipped\n\n| name | result |\n| --- | --- |\n| 中文 | ✅ |\n\n- [x] Read only\n- [ ] Pending\n\n\`\`\`typescript\n${Array.from({ length: 45 }, (_, i) => `const acceptance_${i} = ${i};`).join('\n')}\n\`\`\`\n\n![tall](assets/tall.png)\n\n## End\n\n${filler}\n<script>globalThis.ACCEPTANCE_AUTHOR_SCRIPT = true</script>\n`;
  await put('MD-A', 'a/readme.md', md, 'Syntax, unique repeats, nested outline, local image, inactive author script');
  await put('MD-B', 'b/readme.md', md.replace('Acceptance A', 'Acceptance B'), 'Same basename, distinct identity and independent position');
  await put('MD-C', 'c/第三份很长的中文文档名称用于最小窗口及路径提示.md', md.replace('Acceptance A', 'Acceptance C'), 'Long Chinese filename; closing and MRU fallback');
  await put('IMG-A', 'a/assets/tall.png', png(64, 1600), 'Passive 64×1600 local PNG');
  await put('IMG-B', 'b/assets/tall.png', png(64, 1600), 'Same relative resource in a different root');
  await put('IMG-C', 'c/assets/tall.png', png(64, 1600), 'Local PNG for third document');
  await symlink(files['MD-A'], path.join(root, 'alias.md')); files['MD-ALIAS'] = path.join(root, 'alias.md');
  manifest.push({ id: 'MD-ALIAS', path: 'alias.md', symlinkTarget: 'a/readme.md', expected: 'One native identity with MD-A', license: 'Generated test input' });
  await put('MD-EMPTY', 'empty.md', '', 'Empty source and outline empty state');
  await put('MD-PLAIN', 'plain.md', 'No heading\n\n' + 'long-source-line-'.repeat(1500), 'No outline; long source line scrolls horizontally');
  await put('MD-INVALID', 'invalid.md', Buffer.from([0xff, 0xfe, 0x81]), 'Recoverable UTF-8 parse error; registered error entry remains');
  await put('UNSUPPORTED', 'unsupported.xyz', 'not supported', 'Registration failure');
  files.DIRECTORY = path.join(root, 'a');
  await put('PDF-A', 'range.pdf', pdfSample({ pages: 200, padding: 52000, outline: true }), '200 pages; nested/duplicate/invalid bookmarks; text and internal link');
  await put('PDF-PLAIN', 'plain.pdf', pdfSample({ pages: 3 }), 'Readable text; no bookmarks');
  await put('PDF-SCAN', 'scan.pdf', pdfSample({ pages: 3, scan: true }), 'Readable scanned image; no text or inferred outline');
  await put('PDF-ENCRYPTED', 'encrypted.pdf', pdfSample({ pages: 3, encrypted: true }), 'Recoverable unsupported encryption');
  await put('PDF-DAMAGED', 'damaged.pdf', '%PDF-1.7\nnot a PDF body', 'Recoverable malformed PDF');
  await put('PDF-PAGES-LIMIT', 'pages-limit.pdf', pdfSample({ pages: 1001 }), 'Recoverable page limit failure');
  await put('HTML-A', 'html/index.html', '<!doctype html><html><head><link rel="stylesheet" href="styles/main.css"></head><body><h1>Acceptance HTML</h1><p class="local-style">Local CSS sentinel</p><img alt="local image" src="assets/image.png"><a href="#repeat">Internal anchor</a><h2 id="repeat">Repeat</h2>' + '<p>HTML reading paragraph 中文</p>'.repeat(120) + '<h3>Child</h3><h2 id="repeat">Repeat</h2><h6>End HTML</h6></body></html>', 'Local nested CSS/image/font; repeated title and anchor; static iframe');
  await put('HTML-CSS', 'html/styles/main.css', '@import "nested/theme.css"; .local-style { color: rgb(17, 85, 153); } body { background: white; color: black; }', 'CSS import resolves relative to CSS, not document root');
  await put('HTML-CSS-NESTED', 'html/styles/nested/theme.css', '@font-face { font-family: AcceptanceLocal; src: url("../../assets/local.ttf") format("truetype"); } .local-style { font-family: AcceptanceLocal; border-left: 7px solid rgb(17, 85, 153); background-image: url("../../assets/image.png"); }', 'Nested CSS image and font base path');
  await put('HTML-IMAGE', 'html/assets/image.png', png(64, 48), 'Passive image used in HTML and nested CSS');
  await put('HTML-FONT', 'html/assets/local.ttf', await readFile(path.join(repo, 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf')), 'Unmodified local font; no remote font service', 'Liberation GPL-2.0 with font exception; adjacent LICENSE_LIBERATION');
  await put('HTML-FONT-LICENSE', 'html/assets/LICENSE_LIBERATION', await readFile(path.join(repo, 'node_modules/pdfjs-dist/standard_fonts/LICENSE_LIBERATION')), 'Original font license', 'Upstream license text');
  await put('HTML-B', 'html/active.html', '<!doctype html><meta http-equiv="refresh" content="0;url=https://example.invalid/redirect"><h1>Static fallback</h1><script>document.body.textContent="EXECUTED";globalThis.ACCEPTANCE_AUTHOR_SCRIPT=true</script><p onclick="globalThis.ACCEPTANCE_AUTHOR_SCRIPT=true">Static body remains</p><form action="https://example.invalid/form"><input><button>Submit</button></form><iframe src="https://example.invalid/frame"></iframe>', 'Static fallback readable; author active elements removed; network separately observed');
  const matrix = JSON.parse(await readFile(path.join(repo, 'tests/fixtures/diagrams/matrix.json'), 'utf8'));
  await put('MD-D', 'diagrams.md', '# Diagram matrix\n\n' + matrix.map(sample => `## ${sample.id}\n\n\`\`\`${sample.engine}\n${sample.source}\n\`\`\`\n`).join('\n'), 'Every locked semantic sample; compare labels/relations, never only image existence');
  await put('MD-GRAPH-LIMITS', 'graph-limits.md', AC46_LIMITS_MARKDOWN, 'Actual input/model limits and explicitly controlled SVG rejection; readable neighboring actual DOT blocks');
  await put('MD-DOT-TIMEOUT', 'dot-timeout.md', AC46_TIMEOUT_MARKDOWN, 'Acceptance-only exact marker: actual busy Worker, production3s termination and subsequent actual DOT recovery');
  const flow = matrix.find(row => row.engine === 'flow'), dot = matrix.find(row => row.engine === 'dot'), sequence = matrix.find(row => row.engine === 'sequence');
  const aliases = [
    ['graphviz', dot.source], ['DoT extra-ignored-info', dot.source], ['FLOW', flow.source], ['sequence-diagram', sequence.source],
    ['flowchart', 'flowchart LR\n A[Mermaid alias] --> B[Ready]'], ['flowchart', flow.source],
    ['flowchart', 'not enough evidence'], ['plantuml', '@startuml\n A -> B\n@enduml'], ['d2', 'A -> B'], ['nomnoml', '[A] -> [B]'],
    ['mermaid', 'flowchart !!! invalid'], ['mermaid', 'unknown-type\n x'], ['mermaid', "flowchart LR\n A-->B\n click A call forbidden()"],
  ];
  await put('MD-ALIASES', 'aliases.md', '# Alias and failure matrix\n\n' + aliases.map(([language, source], i) => `## Alias ${i + 1}\n\n\`\`\`${language}\n${source}\n\`\`\`\n`).join('\n') + '\n```\nA -> B ordinary code\n```\n', 'Real aliases, ambiguity/deferred/syntax/unknown/active content remain independent; unmarked code is not a diagram');
  await put('MD-LAZY', 'lazy-64.md', '# Sixty four diagrams\n\n' + Array.from({ length: 64 }, (_, i) => `## Lazy ${i + 1}\n\n\`\`\`${['mermaid', 'dot', 'flow', 'sequence'][i % 4]}\n${[matrix[0], dot, flow, sequence][i % 4].source}\n\`\`\`\n`).join('\n'), '>20 graph lazy/window/backpressure and generation cancellation');
  await put('MD-LARGE-DIAGRAM', 'wide-graph.md', '# Wide diagram\n\n```dot\ndigraph G { rankdir=LR; ' + Array.from({ length: 20 }, (_, i) => `n${i}[label="长标签中文 emoji 📖 node ${i}"];`).join(' ') + Array.from({ length: 19 }, (_, i) => `n${i}->n${i + 1};`).join(' ') + ' }\n```\n', 'True wide DOT output; modal fit may need less than 50%');
  await put('MD-MAX-BYTES', 'max-bytes.md', '# Byte limit\n' + 'x'.repeat(5 * 1024 * 1024 - Buffer.byteLength('# Byte limit\n')), 'Exactly 5 MiB and a long line; deterministic capacity result');
  const safeHeader = '# Safe byte limit\n\n', safeParagraph = 'bounded offline reading text '.repeat(120) + '\n\n';
  const safeRemaining = 5 * 1024 * 1024 - Buffer.byteLength(safeHeader);
  const safeCount = Math.floor(safeRemaining / Buffer.byteLength(safeParagraph));
  const safeTail = safeRemaining - safeCount * Buffer.byteLength(safeParagraph);
  await put('MD-MAX-BYTES-SAFE', 'max-bytes-safe.md', safeHeader + safeParagraph.repeat(safeCount)
    + 'x '.repeat(Math.floor(safeTail / 2)) + (safeTail % 2 ? 'x' : ''),
  'Exactly 5 MiB, bounded ordinary paragraphs; byte capacity remains supported independently of pathological inline layout');
  const htmlHeader='<h1>HTML layout capacity</h1><p>';
  await put('HTML-LAYOUT-LIMIT','html-layout-limit.html',htmlHeader+'x'.repeat(5*1024*1024-htmlHeader.length-4)+'</p>',
    'Exactly 5 MiB pathological inline text; recoverable layout error before iframe mount');
  await put('MD-OVER-BYTES', 'over-bytes.md', '# Byte limit\n' + 'x'.repeat(5 * 1024 * 1024 - Buffer.byteLength('# Byte limit\n') + 1), 'One byte over native MD size capacity');
  await put('MD-MAX-LINES', 'max-lines.md', Array.from({ length: 50000 }, (_, i) => i === 0 ? '# Line limit' : i === 49999 ? 'End line limit' : '').join('\n'), 'Exactly 50000 logical lines; full source is retained');
  await put('MD-OVER-LINES', 'over-lines.md', Array.from({ length: 50001 }, (_, i) => i === 0 ? '# Over line limit' : '').join('\n'), 'One logical line beyond parser capacity');
  await put('RESOURCE-OUTSIDE', 'resource-case/outside.png', png(8, 8), 'Controlled out-of-document-root fixture, never a private system file');
  await put('RESOURCE-GOOD', 'resource-case/document/assets/good.png', png(8, 8), 'Root-contained positive resource');
  await mkdir(path.join(root, 'resource-case/document/assets/a'));
  await symlink(files['RESOURCE-OUTSIDE'], path.join(root, 'resource-case/document/escape.png'));
  await put('MD-RESOURCES', 'resource-case/document/readme.md', '# Resource boundary\n\nReadable body remains.\n\n![legal](assets/a/../good.png)\n\n![missing](missing.png)\n\n![outside](../outside.png)\n\n![symlink](escape.png)\n\n![remote](https://example.invalid/never.png)\n', 'One valid root-normalized image, missing/out-of-root/symlink/remote degradation');
  const mixed = [];
  for (let i = 0; i < 20; i++) {
    const id = `MIX-${String(i + 1).padStart(2, '0')}`;
    const kind = i % 3;
    await put(id, `mixed/${id}.${['md', 'pdf', 'html'][kind]}`, kind === 0 ? `# ${id}\n\n${filler}` : kind === 1 ? pdfSample({ pages: 3 }) : `<h1>${id}</h1>${'<p>Mixed HTML content</p>'.repeat(60)}<h2>${id} End</h2>${'<p>Mixed HTML tail</p>'.repeat(60)}`, '20-document session metadata; background body must remain lazy');
    mixed.push(files[id]);
  }
  // Reuse existing upstream JPX/CJK fixtures only if present, without regenerating public assets.
  for (const [id, source, license] of [['PDF-JPX', 'tests/fixtures/pdf/bug_jpx.pdf', 'PDF.js upstream Apache-2.0; see tests/fixtures/pdf/README.md'], ['PDF-CJK', 'public/samples/cjk.pdf', 'Existing generated project CJK fixture']]) {
    try { await stat(path.join(repo, source)); } catch { continue; }
    const data = await readFile(path.join(repo, source)); await put(id, `${id}.pdf`, data, 'Exercise bundled offline PDF auxiliary resources', license);
  }
  const result = { schemaVersion: 1, generator: 'tests/acceptance/generate-fixtures.mjs + tests/pdf/samples.ts', root, files, mixed, manifest };
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixtures = await generateFixtures(); console.log(path.join(fixtures.root, 'manifest.json'));
}
