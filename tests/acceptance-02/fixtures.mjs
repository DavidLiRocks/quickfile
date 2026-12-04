import { mkdir, writeFile, readFile, chmod, lstat, readlink, symlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'parse5';
import { pdfSample } from '../pdf/samples.ts';
import { repo, json, sha256, safeRelative, sameSet } from './common.mjs';

const MiB = 1024 * 1024;
const seeds = {
  markdown: '# 合成验收 😀\n\n## Heading\n\n| a | b |\n| - | - |\n| 中文 | emoji 😀 |\n\n![local](../resources/picture.svg)\n\n```js\nconst long = "' + 'x'.repeat(240) + '";\n```\n',
  html: '<!doctype html>\n<html><head><meta charset="utf-8"><link rel="stylesheet" href="../resources/author.css"></head><body><h1>合成 HTML 😀</h1><p>Search needle 中文</p><pre>  preserve\tspaces\nnext</pre><img src="../resources/picture.svg"><h2>Heading</h2></body></html>\n',
  text: ' 合成文本 😀\n\tindent  spaces\nneedle NEEDLE\n',
  json: '{"z":900719925474099312345,"a":-0,"msg":"中文 😀","array":[true,null]}\n',
  xml: '<?xml version="1.0"?><root b="2" a="1"><p>前 <b>bold</b> 后</p><![CDATA[ <raw> & ]]><keep xml:space="preserve">  text\n  here </keep><!-- 注释 --></root>\n',
  javascript: '// 中文 😀\nconst message="needle";export function greet(value){return message+value;}\n',
  jsx: '// 中文 😀\nexport const Card=({name})=><section title="needle"><b>{name}</b></section>;\n',
  typescript: '// 中文 😀\ntype Label={name:string};export function greet(value:Label):string{return value.name;}\n',
  tsx: '// 中文 😀\ntype Props={name:string};export const Card=({name}:Props)=><section>{name}</section>;\n',
  css: '/* 中文 😀 */\n:root{--tone:#246;} .needle{color:var(--tone);margin:0 2px;}\n',
  python: '# 中文 😀; Python 3.13\nfrom typing import TypeVar\nT=TypeVar("T")\ndef first(values:list[T])->T:\n return values[0]\nclass Person:\n name: str = "needle"\n',
  go: '// 中文 😀; Go 1.25 syntax\npackage fixture\nfunc First[T any](values []T) T { return values[0] }\n',
};
const grammar = {
  pdf: 'PDF 1.7; synthetic pdfSample from tests/pdf/samples.ts', markdown: 'CommonMark/GFM + locked diagram matrix',
  html: 'HTML5 parse5; static sanitized author document', text: 'UTF-8 raw text; no YAML/CSV/TOML semantic parser',
  json: 'strict JSON numeric lexemes, insertion key order', xml: 'XML 1.0 + namespaces; DTD rejected; mixed content/CDATA preserved',
  javascript: 'ECMAScript parser locked by Prettier Babel; no execution', jsx: 'Babel JSX; display only',
  typescript: 'Prettier TypeScript parser; no typecheck/execute', tsx: 'TypeScript TSX parser; display only',
  css: 'CSS/PostCSS locked parser; no import or URL fetching', python: 'Ruff target Python 3.13; format only',
  go: 'Go 1.25.5 go/format; @wasm-fmt/gofmt 0.7.3; no goimports/build',
};
function textMetadata(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.includes('\0')) return { encoding: 'binary/NUL', lines: null, bom: false, eol: null };
    const crlf = (text.match(/\r\n/g) ?? []).length, lone = text.replaceAll('\r\n', '');
    const lf = (lone.match(/\n/g) ?? []).length, cr = (lone.match(/\r/g) ?? []).length;
    return { encoding: 'UTF-8', lines: crlf + lf + cr + 1, bom: text.startsWith('\uFEFF'), eol: { crlf, lf, cr }, finalNewline: /[\r\n]$/.test(text) };
  } catch { return { encoding: 'non-UTF-8', lines: null, bom: false, eol: null }; }
}
function ordinary(language) {
  let lines = seeds[language].trimEnd().split('\n');
  if (language === 'json') lines = ['[', ...Array.from({ length: 998 }, (_, i) => `{"value":${i}}${i < 997 ? ',' : ''}`), ']'];
  else if (language === 'xml') lines = ['<root>', ...Array.from({ length: 998 }, (_, i) => `<node>${i}</node>`), '</root>'];
  else if (language === 'html') lines = ['<!doctype html>', '<html lang="zh-CN">', '<head><meta charset="utf-8"><title>Ordinary synthetic HTML</title></head>', '<body>', '<h1>合成 HTML 😀</h1>',
    ...Array.from({ length: 993 }, (_, i) => `<p>ordinary needle 中文 paragraph ${i + 1}</p>`), '</body>', '</html>'];
  else {
    const comment = { javascript: '// needle', jsx: '// needle', typescript: '// needle', tsx: '// needle', css: '/* needle */', python: '# needle', go: '// needle', html: '<!-- needle -->', markdown: 'ordinary paragraph needle', text: 'ordinary text needle' }[language];
    while (lines.length < 1000) lines.push(comment);
  }
  if (lines.length !== 1000) throw new Error(`ORDINARY_LINE_COUNT:${language}`);
  let remaining = 100 * 1024 - Buffer.byteLength(lines.join('\n'));
  if (remaining < 0) throw new Error('ORDINARY_BASE_TOO_LARGE');
  if (language === 'html') {
    // Padding outside body/paragraphs becomes one browser inline flow after
    // sanitization; pad only inside bounded visible paragraph blocks instead.
    let paragraphs = 993;
    return lines.map(line => {
      if (!line.endsWith('</p>')) return line;
      const add = Math.ceil(remaining / paragraphs--); remaining -= add;
      return line.replace('</p>', ' '.repeat(add) + '</p>');
    }).join('\n');
  }
  lines = lines.map((line, i) => { const add = Math.ceil(remaining / (1000 - i)); remaining -= add; return line + ' '.repeat(add); });
  return lines.join('\n');
}
function diagrams() {
  const blocks = [
    ['mermaid', 'flowchart LR\n A[开始]-->B[结束]'], ['dot', 'digraph G { subgraph cluster_a { A -> B; } }'],
    ['flow', 'st=>start: Start\nop=>operation: Work\ne=>end: End\nst->op->e'],
    ['sequence', 'Alice->Bob: Hello\nNote right of Bob: 中文'],
  ];
  return '# Ten synthetic diagrams\n\n' + Array.from({ length: 10 }, (_, i) => `## Diagram ${i + 1}\n\n\`\`\`${blocks[i % 4][0]}\n${blocks[i % 4][1]}\n\`\`\`\n\n`).join('');
}
export async function generateFixtures(output) {
  output = path.resolve(output);
  await mkdir(output, { recursive: false }); // never overwrite an existing sample tree
  const types = await json(path.join(repo, 'src/domain/file-types.json'));
  const pkg = await json(path.join(repo, 'package.json'));
  const lock = await json(path.join(repo, 'package-lock.json'));
  const engines = Object.fromEntries(Object.entries(lock.packages).filter(([name]) => /node_modules\/(?:@lezer\/|@codemirror\/lang-|prettier$|parse5$|saxes$|@astral-sh\/ruff-wasm-web$|@wasm-fmt\/gofmt$|pdfjs-dist$|mermaid$|@viz-js\/viz$|flowchart.js$)/.test(name)).map(([name, value]) => [name.replace('node_modules/', ''), value.version]));
  const entries = [], collections = {}, links = [];
  async function add(name, content, { language = 'text', binary = false, expected = 'opens as data, never executes', mode = 0o644, tags = [] } = {}) {
    const bytes = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
    const target = safeRelative(output, name); await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx', mode }); await chmod(target, mode);
    const metadata = binary ? { encoding: 'binary', lines: null, bom: false, eol: null } : textMetadata(bytes);
    entries.push({ path: name, sha256: sha256(bytes), bytes: bytes.length, ...metadata, mode: mode.toString(8), language, grammar: grammar[language] ?? 'negative byte fixture', expected, tags });
    return name;
  }
  await add('resources/picture.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="120"><rect width="80" height="120" fill="#246"/><text x="3" y="60" fill="white">Fixture</text></svg>', { tags: ['local-resource'] });
  await add('resources/author.css', 'body { margin: 37px; max-width: 760px; background: #f0e6d2; color: #182838; font-size: 19px; } img { width: 80px; } @media(max-width:600px){body{margin:13px;font-size:17px}}', { language: 'css' });
  collections.extensions = [];
  for (const type of types) for (const ext of type.extensions) {
    const language = type.language ?? type.kind;
    collections.extensions.push(await add(`types/sample.${ext}`, ext === 'pdf' ? pdfSample({ pages: 4, outline: true }) : seeds[language], { language, binary: ext === 'pdf', tags: ['extension', ext], expected: `${type.kind}/${type.language ?? 'none'}; default ${type.defaultMode}; ${type.outline}` }));
  }
  collections.specialNames = [];
  for (const name of ['README', 'LICENSE', '.gitignore', '.env']) collections.specialNames.push(await add(`special/${name}`, seeds.text, { expected: 'exact basename supported via picker/drop; no basename association promise', tags: ['exact-special-name'] }));
  for (const name of ['README.bak', 'LICENSE.exe', '.env.local', '.gitignore.bak', 'readme', 'sample.unknown']) await add(`negative-names/${name}`, seeds.text, { expected: 'unknown type rejected, not exact special basename' });
  await add('types/uppercase.JSON', seeds.json, { language: 'json', expected: 'case-insensitive extension -> JSON' });
  await add('types/empty.txt', '', { expected: 'valid editable empty UTF-8 file; one logical line' });
  await add('types/preserved.csv', ' name ,value\r\n"a,b",  002\r\n', { expected: 'raw text, no spreadsheet semantic view' });
  await add('types/preserved.yaml', 'name: "中文"\nlist:\n  - a\n  - b\n', { expected: 'raw text, no YAML formatting' });
  for (const [name, text] of Object.entries({ 'bom-mixed.txt': '\uFEFF一\r\n二\n三\r四\t😀', 'crlf.txt': 'one\r\ntwo\r\n', 'lf.txt': 'one\ntwo\n', 'no-final-newline.txt': 'one\ntwo', 'readonly.txt': seeds.text, 'external-before.txt': 'AAAA\n', 'external-after.txt': 'BBBB\n' })) await add(`save/${name}`, text, { mode: name === 'readonly.txt' ? 0o444 : 0o640, tags: ['save-bytes'], expected: name.startsWith('external') ? 'copy before to workspace; preserve mtime while replacing same-size bytes with after; save must conflict' : 'ordinary save preserves unchanged EOL, BOM, final newline and mode' });
  await add('save/non-utf8.txt', [0xff, 0xfe, 0x41, 0], { binary: true, expected: 'reject text edit/save; never replacement decode' });
  await add('save/binary-disguised.json', [0x7b, 0, 0x7d], { binary: true, expected: 'reject NUL content before editable buffer' });
  await add('syntax/duplicate-big.json', '{"z":900719925474099312345,"a":1,"a":2,"n":-0,"small":1.2300e+40}', { language: 'json', expected: 'preserve numeric lexemes, key and duplicate key order' });
  await add('syntax/external-entity.xml', '<!DOCTYPE root [<!ENTITY external SYSTEM "file:///__quickfile_synthetic_unregistered__/never.txt">]><root>&external;</root>', { language: 'xml', expected: 'DTD/format rejected, no file or network entity read; source remains saveable' });
  for (const [name, text, language] of [['invalid.json', '{"x":', 'json'], ['invalid.xml', '<root><p>', 'xml'], ['invalid.py', 'def broken(:\n', 'python'], ['invalid.go', 'package fixture\nfunc {\n', 'go']]) await add(`syntax/${name}`, text, { language, expected: 'current source retained/highlight fallback; explicit source save allowed' });
  await add('syntax/dangerous.html', '<!doctype html><h1>Draft</h1><script>parent.__SYNTHETIC_EXECUTED__=true</script><img src="https://example.invalid/never" onerror="alert(1)"><a href="javascript:alert(1)">blocked</a><iframe src="https://example.invalid"></iframe>', { language: 'html', expected: 'source retains text; static preview strips active content/no network/no parent or Tauri' });
  collections.ordinary = [];
  for (const language of Object.keys(seeds)) {
    const ext = { markdown: 'md', html: 'html', text: 'txt', javascript: 'js', typescript: 'ts', python: 'py' }[language] ?? language;
    collections.ordinary.push(await add(`performance/ordinary-100KiB-1000lines.${ext}`, ordinary(language), { language, tags: ['ordinary-performance'], expected: 'exact 102400 UTF-8 bytes/1000 logical lines; >=20 current-revision timing samples required'
      + (language === 'html' ? '; 993 visible body paragraphs with internal padding; self-contained, real HTML layout budget must pass' : '') }));
  }
  await add('capacity/exact-5MiB.txt', ('x'.repeat(127) + '\n').repeat(40960), { tags: ['byte-boundary'], expected: 'exact 5 MiB, normal segmented text under line limit; adding any byte rejected' });
  await add('capacity/over-5MiB.txt', 'x'.repeat(5 * MiB + 1), { expected: 'initial open rejected at byte limit' });
  await add('capacity/exact-50000-lines.txt', 'line\n'.repeat(49999) + 'last', { tags: ['line-boundary'], expected: '50000 logical lines allowed; newline addition rejected whole' });
  await add('capacity/over-50000-lines.txt', 'line\n'.repeat(50000) + 'last', { expected: 'initial open rejected at line limit' });
  await add('capacity/long-single-line.txt', 'x'.repeat(5 * MiB), { expected: 'legal bytes, soft-wrap must stay responsive/fallback before complex layout' });
  collections.dirtyQuota = [];
  for (let i = 1; i <= 6; i++) collections.dirtyQuota.push(await add(`capacity/draft-${i}.txt`, (String(i).repeat(127) + '\n').repeat(40960), { expected: i <= 5 ? 'five 5MiB buffers can reach exact 25MiB dirty quota' : 'edit of sixth must reject transaction without evicting previous dirty bodies' }));
  collections.twentyDocuments = [];
  for (let i = 0; i < 20; i++) {
    const language = ['markdown', 'html', 'text', 'json', 'python', 'go', 'pdf'][i % 7];
    const ext = { markdown: 'md', html: 'html', text: 'txt', json: 'json', python: 'py', go: 'go', pdf: 'pdf' }[language];
    const content = i === 0 ? diagrams() : language === 'pdf' ? pdfSample({ pages: 4, scan: i === 13, outline: i === 6 }) : seeds[language];
    collections.twentyDocuments.push(await add(`workspace/${String(i + 1).padStart(2, '0')}.${ext}`, content, { language, binary: language === 'pdf', tags: ['20-documents'], expected: i === 0 ? '10 diagrams, four engines; three-round switch/fullscreen/reload scenario' : 'three-round mixed document lifecycle; dirty work copies only' }));
  }
  collections.tenDiagrams = ['workspace/01.md'];
  for (const [name, options] of [['bookmarks.pdf', { pages: 200, padding: 50000, outline: true }], ['no-bookmarks.pdf', { pages: 5 }], ['scan.pdf', { pages: 5, scan: true }]]) await add(`pdf/${name}`, pdfSample(options), { language: 'pdf', binary: true, expected: name === 'scan.pdf' ? 'image only, readable/no-text search status' : 'text/PDF original bookmarks/pages/ranges regression; first is ~10MiB/200 pages' });
  for (const dir of ['same-a', 'same-b']) await add(`names/${dir}/同名 😀 100%.md`, seeds.markdown, { language: 'markdown', tags: ['same-name-distinct-file'] });
  for (const name of ['中文文件名'.repeat(8) + '😀尾部.md', 'Long-English-name-'.repeat(7) + 'visible-tail.md', 'Short.md', 'a`touch NEVER_EXECUTE`$(false) %.md']) await add(`names/${name}`, seeds.markdown, { language: 'markdown', expected: 'path/name treated as inert data; measured filename scrolling as applicable' });
  const linkPath = 'names/symlink-to-same.md', linkTarget = 'same-a/同名 😀 100%.md';
  await symlink(linkTarget, safeRelative(output, linkPath)); links.push({ path: linkPath, target: linkTarget, expected: 'same canonical native document identity; no duplicate or dirty reset' });
  const v1 = await readFile(path.join(repo, 'tests/fixtures/session/v1-order.json'));
  await add('session/v1-order-cases.json', v1, { language: 'json', expected: 'synthetic v1 case collection; materialize selected source into isolated session paths, never user session' });
  await add('session/session-v1.json', JSON.stringify(JSON.parse(v1).cases[0].source, null, 2) + '\n', { language: 'json', expected: 'actual synthetic v1 schema input; rebind fileRef/path to generated workspace copies in isolated app-data only; retain missing entry for recovery' });
  await add('session/session-damaged.json', '{"schemaVersion":2,"revision":', { language: 'json', expected: 'damaged session retained and write locked; no crash loop or empty overwrite' });
  await add('session/session-future.json', '{"schemaVersion":999,"revision":1,"documents":[]}', { language: 'json', expected: 'future schema retained with recovery notice; original backup never overwritten' });
  const manifest = { schemaVersion: 1, corpusRevision: 2, generator: 'tests/acceptance-02/fixtures.mjs', generatorSha256: sha256(await readFile(fileURLToPath(import.meta.url))), synthetic: true,
    fileTypesSha256: sha256(await readFile(path.join(repo, 'src/domain/file-types.json'))), packageLockSha256: sha256(await readFile(path.join(repo, 'package-lock.json'))),
    engineVersions: engines, directDependencies: pkg.dependencies, entries, links, collections,
    runtimePlans: ['use work copies; do not mutate fixtures', 'external-after has same byte count; copy over external-before and restore mtime for conflict scenario', 'readonly mode is 0444; later chmod/move/replace/symlink and disk fault scenarios need real execution evidence', 'session files are synthetic templates, materialize only into explicitly isolated test session; generator never edits app data', 'names that exactly fit width require live font/layout measurement, not a static basename promise', 'full Mermaid grammar matrix and 0.1 PDF negative corpus remain under existing regression suites'] };
  await writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}
export async function verifyFixtures(directory) {
  const manifest = await json(path.join(directory, 'manifest.json')), errors = [];
  for (const entry of manifest.entries) {
    const target = safeRelative(directory, entry.path), info = await lstat(target);
    if (!info.isFile()) { errors.push(`${entry.path}:NOT_FILE`); continue; }
    const bytes = await readFile(target);
    if (sha256(bytes) !== entry.sha256 || bytes.length !== entry.bytes) errors.push(`${entry.path}:BYTE_MISMATCH`);
    const permissionMask = process.platform === 'win32' ? 0o200 : 0o777;
    if ((info.mode & permissionMask) !== (Number.parseInt(entry.mode, 8) & permissionMask)) errors.push(`${entry.path}:MODE_MISMATCH`);
    if (entry.encoding === 'UTF-8' && JSON.stringify(textMetadata(bytes)) !== JSON.stringify(Object.fromEntries(Object.keys(textMetadata(bytes)).map(key => [key, entry[key]])))) errors.push(`${entry.path}:TEXT_METADATA_MISMATCH`);
  }
  for (const link of manifest.links) {
    const file = safeRelative(directory, link.path);
    const target = (await lstat(file)).isSymbolicLink() ? await readlink(file) : '';
    if (target.split(path.sep).join('/') !== link.target) errors.push(`${link.path}:LINK_MISMATCH`);
  }
  const types = await json(path.join(repo, 'src/domain/file-types.json'));
  if (!sameSet(manifest.collections.extensions.map(name => name.split('.').at(-1)), types.flatMap(type => type.extensions))) errors.push('EXTENSION_MATRIX');
  if (!sameSet(manifest.collections.specialNames.map(name => path.basename(name)), ['README', 'LICENSE', '.gitignore', '.env'])) errors.push('SPECIAL_MATRIX');
  if (manifest.collections.twentyDocuments.length !== 20) errors.push('TWENTY_DOCUMENTS');
  for (const name of manifest.collections.ordinary) { const e = manifest.entries.find(entry => entry.path === name); if (e.bytes !== 102400 || e.lines !== 1000) errors.push(`${name}:ORDINARY_BOUNDARY`); }
  const ordinaryHtml = await readFile(safeRelative(directory, 'performance/ordinary-100KiB-1000lines.html'), 'utf8');
  const htmlTree = parse(ordinaryHtml), nodes = [htmlTree]; let paragraphs = 0;
  while (nodes.length) { const node = nodes.pop(); if (node.tagName === 'p') paragraphs++; if (node.childNodes) nodes.push(...node.childNodes); }
  if (paragraphs !== 993 || !ordinaryHtml.endsWith('</body>\n</html>')) errors.push('ORDINARY_HTML_SEGMENTATION_CONTRACT');
  const diagramsText = await readFile(safeRelative(directory, manifest.collections.tenDiagrams[0]), 'utf8');
  if ((diagramsText.match(/^```(?:mermaid|dot|flow|sequence)$/gm) ?? []).length !== 10) errors.push('TEN_DIAGRAMS');
  return { status: errors.length ? 'failed' : 'passed', scope: 'synthetic fixture integrity only; no product execution', files: manifest.entries.length, extensions: manifest.collections.extensions.length, specialNames: manifest.collections.specialNames.length, errors };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--out' && args[1]) { const manifest = await generateFixtures(args[1]); console.log(JSON.stringify({ generated: path.resolve(args[1]), files: manifest.entries.length, ...await verifyFixtures(args[1]) }, null, 2)); }
  else if (args[0] === '--verify' && args[1]) { const result = await verifyFixtures(path.resolve(args[1])); console.log(JSON.stringify(result, null, 2)); if (result.status === 'failed') process.exitCode = 1; }
  else throw new Error('Usage: node tests/acceptance-02/fixtures.mjs --out NEW_DIRECTORY | --verify DIRECTORY');
}
