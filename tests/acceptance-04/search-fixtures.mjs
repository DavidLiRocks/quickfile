import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scaleManifest, sha256 } from '../m03-0/scale-fixtures.mjs';
import { pdfSample } from '../pdf/samples.ts';

const textBytes = 16 * 1024;
const modes = ['text', 'mixed', 'mixed-control', 'stress'];
const textNeedles = ['qfbodyearly', 'qfbodylate', 'qfdense', 'qfzero', 'a.b', '-draft', '季度', 'budget'];
const neighborText = 'QFBODYEARLY qfzero a.b';

function source(index, textCount) {
  const tags = ['QFDENSE'];
  if (index === 4) tags.push('QFBODYEARLY a.b');
  if (index === 5) tags.push('aXb');
  if (index === 140) tags.push('-DRAFT BUDGET');
  if (index === textCount - 1) tags.push('QFBODYLATE');
  const prefix = `Synthetic source ${index + 1} \n${tags.join(' ')}\n`;
  const line = 'Reading a synthetic paragraph with English and 中文 content.\n';
  const remaining = textBytes - Buffer.byteLength(prefix);
  return Buffer.from(prefix + line.repeat(Math.floor(remaining / Buffer.byteLength(line))) + ' '.repeat(remaining % Buffer.byteLength(line)));
}

function grepMatches(root, entries, tokens) {
  const matches = new Set();
  for (let i = 0; i < entries.length; i += 32) {
    const paths = entries.slice(i, i + 32).map(entry => entry.path);
    try {
      const output = execFileSync('/usr/bin/grep', ['-F', '-i', '-l', '--null', ...tokens.flatMap(token => ['-e', token]), '--', ...paths],
        { encoding: 'utf8', cwd: root, env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const name of output.split('\0').filter(Boolean)) matches.add(name);
    } catch (error) {
      if (error.status !== 1 || error.stderr || error.stdout) throw error;
    }
  }
  return entries.filter(entry => matches.has(entry.path)).map(entry => entry.id);
}

async function materialize(mode) {
  assert(modes.includes(mode), `Expected one of ${modes.join(', ')}`);
  const count = mode === 'stress' ? 10000 : 1000;
  const mixed = mode.startsWith('mixed');
  const textCount = mixed ? 950 : count;
  const root = await mkdtemp(path.join(await realpath(tmpdir()), `qf040-${mode}-`));
  try {
    const scale = scaleManifest(count, {});
    const textPdf = Buffer.from(pdfSample({ pages: 4 }));
    const scanPdf = Buffer.from(pdfSample({ pages: 4, scan: true }));
    const entries = [];
    for (const { id, logicalIndex: index, group, path: scalePath } of scale.entries) {
      const kind = index < textCount ? 'text' : mode === 'mixed-control' && index === count - 1 ? 'scan-pdf' : 'text-pdf';
      const bytes = kind === 'text' ? source(index, textCount) : kind === 'scan-pdf' ? scanPdf : textPdf;
      const directory = path.dirname(scalePath);
      const name = index === 1 ? 'Path match display.txt'
        : index === 4 ? 'Early source result.txt'
        : index === textCount - 1 ? 'Final source result.txt'
        : kind === 'text' ? path.parse(scalePath).name + '.txt'
        : `PDF sample ${index - textCount + 1}.pdf`;
      const relative = index === 1 ? path.join(directory, 'qfpathsignal', name)
        : index === 110 ? path.join(directory, '季度 空格\n续行 audit', name) : path.join(directory, name);
      await mkdir(path.join(root, path.dirname(relative)), { recursive: true });
      await writeFile(path.join(root, relative), bytes, { flag: 'wx' });
      entries.push({ id, group, path: relative, kind, bytes: bytes.length, sha256: sha256(bytes) });
    }
    const idAt = (...indices) => indices.map(i => entries[i].id);
    const pdfIds = entries.filter(entry => entry.kind === 'text-pdf').map(entry => entry.id);
    const cases = [
      { id: 'path', query: 'qfpathsignal', matches: idAt(1) },
      { id: 'early', query: 'qfbodyearly', matches: idAt(4) },
      { id: 'late', query: 'qfbodylate', matches: idAt(textCount - 1) },
      { id: 'zero', query: 'qfzero', matches: [] },
      { id: 'dense', query: 'qfdense', matches: entries.slice(0, textCount).map(entry => entry.id) },
      { id: 'literal-or', query: '  a.b   -draft  ', matches: idAt(4, 140) },
      { id: 'path-or-source', query: '季度 budget', matches: idAt(110, 140) },
      ...(mixed ? [
        { id: 'mixed', query: 'qfbodyearly selectable', matches: [...idAt(4), ...pdfIds] },
        { id: 'pdf-only', query: 'selectable', matches: pdfIds },
      ] : []),
    ];
    const neighbor = path.join('unlisted', 'neighbor qfpathsignal.txt');
    await mkdir(path.join(root, 'unlisted'));
    await writeFile(path.join(root, neighbor), neighborText, { flag: 'wx' });
    const stable = { schemaVersion: 1, id: `QF040-SEARCH-${mode.toUpperCase()}`, mode, entries, cases, unlisted: [neighbor] };
    const manifest = { ...stable, manifestSha256: sha256(JSON.stringify(stable)), root };
    const files = entries.map(entry => path.join(root, entry.path));
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    await writeFile(path.join(root, 'open-paths.json'), JSON.stringify(files) + '\n', { flag: 'wx' });
    return manifest;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export async function readSearchFixture(file) {
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  const { manifestSha256, root, ...stable } = manifest;
  assert.equal(sha256(JSON.stringify(stable)), manifestSha256, 'Search manifest fingerprint mismatch');
  assert(modes.includes(stable.mode));
  assert.equal(stable.id, `QF040-SEARCH-${stable.mode.toUpperCase()}`);
  assert.equal(stable.entries.length, stable.mode === 'stress' ? 10000 : 1000);
  assert.equal(new Set(stable.entries.map(entry => entry.id)).size, stable.entries.length);
  assert.equal(new Set(stable.entries.map(entry => entry.path)).size, stable.entries.length);
  assert.equal(await realpath(root), root, 'Search fixture root must be canonical');
  return manifest;
}

export async function verifySearchFiles(manifest) {
  const { root, entries, unlisted } = manifest;
  async function fixtureBytes(relative) {
    const file = path.resolve(root, relative);
    assert(!path.isAbsolute(relative) && file.startsWith(root + path.sep), 'Search fixture path escaped its root');
    assert.equal(await realpath(file), file, 'Expected a canonical search fixture file');
    assert((await lstat(file)).isFile(), 'Expected a regular search fixture file');
    return readFile(file);
  }
  for (const entry of entries) {
    const bytes = await fixtureBytes(entry.path);
    assert.equal(sha256(bytes), entry.sha256, entry.id);
    assert.equal(bytes.length, entry.bytes, entry.id);
    if (entry.kind === 'text') {
      assert.equal(bytes.length, textBytes, entry.id);
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } else {
      assert.match(bytes.toString('latin1'), /\/Count 4\b/, entry.id);
      assert.equal(bytes.includes(Buffer.from('Selectable offline text')), entry.kind === 'text-pdf', entry.id);
    }
  }
  for (const relative of unlisted) assert.deepEqual(await fixtureBytes(relative), Buffer.from(neighborText));
  return { verifiedFiles: entries.length, verifiedUnlisted: unlisted.length };
}

async function verifyFixture(manifest) {
  const { root, manifestSha256, ...stable } = manifest;
  const { entries, cases } = stable;
  await verifySearchFiles(manifest);
  const text = entries.filter(entry => entry.kind === 'text');
  const outputs = {};
  for (const testCase of cases) {
    const tokens = testCase.query.trim().split(/\s+/u);
    const body = new Set(grepMatches(root, text, tokens));
    const hits = entries.filter(entry => body.has(entry.id)
      || tokens.some(token => entry.path.toLowerCase().includes(token.toLowerCase())
      || (token === 'selectable' && entry.kind === 'text-pdf'))).map(entry => entry.id);
    assert.deepEqual(hits, testCase.matches, testCase.id);
    outputs[testCase.id] = hits.length;
  }
  assert.deepEqual(grepMatches(root, [{ id: 'neighbor', path: manifest.unlisted[0] }], textNeedles), ['neighbor']);
  return { id: manifest.id, root, manifestSha256, entries: entries.length, text: text.length, caseMatches: outputs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, input] = process.argv.slice(2);
  if (command === 'generate') {
    console.log(JSON.stringify(await verifyFixture(await materialize(input))));
  } else if (command === 'verify') {
    console.log(JSON.stringify(await verifyFixture(await readSearchFixture(input))));
  } else {
    throw new Error('Usage: search-fixtures.mjs generate text|mixed|mixed-control|stress OR search-fixtures.mjs verify MANIFEST');
  }
}
