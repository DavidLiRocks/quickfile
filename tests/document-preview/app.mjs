import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, cp, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { assertUnlockedSession } from './macos-session.mjs';

const directory = process.env.QF_DOCUMENT_DIRECTORY;
if (!directory) throw Error('Set QF_DOCUMENT_DIRECTORY after the external document browser regression passes.');
assertUnlockedSession();
const root = process.cwd(), temporary = await mkdtemp(path.join(os.tmpdir(), 'qf-document-app-'));
const output = path.resolve('test-results/document-preview/app'); await mkdir(output, { recursive: true });
const rows = JSON.parse(await readFile('test-results/document-preview/originals-browser/report.json', 'utf8')).filter(row => row.browser === 'webkit' && row.surface === 'product');
assert.equal(rows.length, 7);
const sourceFiles = rows.map(row => path.resolve(directory, row.name));
const originals = await Promise.all(sourceFiles.map(file => readFile(file)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// A fresh test identity must not request Downloads permission on every run.
// Exercise real native file IO against byte-identical isolated fixtures instead.
const inputs = path.join(temporary, 'inputs'); await mkdir(inputs);
const files = rows.map(row => path.join(inputs, row.name));
const markdown = new MarkdownIt('commonmark');
for (let i = 0; i < files.length; i++) {
  await writeFile(files[i], originals[i]);
  const tokens = markdown.parse(originals[i].toString('utf8'), {}).flatMap(token => token.children ?? []);
  for (const token of tokens.filter(token => token.type === 'image')) {
    const reference = token.attrGet('src'); if (!reference || reference.startsWith('data:')) continue;
    const relative = decodeURIComponent(reference), resource = await realpath(path.resolve(directory, relative));
    const target = path.resolve(inputs, relative);
    assert(resource.startsWith(await realpath(directory) + path.sep) && target.startsWith(inputs + path.sep));
    await mkdir(path.dirname(target), { recursive: true }); await cp(resource, target);
  }
}
const expected = rows.map((row, i) => ({ ...row, images: row.images.length, textLength: originals[i].toString('utf8').length }));
const name = 'QuickFile Document Probe', app = path.join(temporary, name + '.app');
const env = { ...process.env, PATH: `${os.homedir()}/.cargo/bin:${process.env.PATH}`, VITE_QF_DOCUMENT_EXPECTATIONS: JSON.stringify(expected) };
async function command(command, args, timeout = 180_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, timeout, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes); child.stderr.on('data', bytes => stderr += bytes);
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve(stdout) : reject(Error(`${command}: ${code}: ${stderr.slice(-5000)}`)));
  });
}
let pid;
try {
  const frontend = path.join(temporary, 'web'), config = path.join(temporary, 'config.json');
  await command('node_modules/.bin/vite', ['build', '--config', 'tests/document-preview/app/vite.config.ts', '--outDir', frontend]);
  await writeFile(config, JSON.stringify({ productName: name, identifier: 'dev.quickfile.document-probe.p' + Date.now(), build: { beforeBuildCommand: '', frontendDist: frontend }, bundle: { targets: ['app'] } }));
  await command('node_modules/.bin/tauri', ['build', '--target', 'aarch64-apple-darwin', '--bundles', 'app', '--config', config]);
  const bundle = path.resolve('src-tauri/target/aarch64-apple-darwin/release/bundle/macos', name + '.app');
  await cp(bundle, app, { recursive: true });
  // This isolated app exercises the reader, never registers another QL provider.
  await rm(path.join(app, 'Contents/PlugIns'), { recursive: true, force: true });
  await rm(bundle, { recursive: true });
  await command('/usr/bin/codesign', ['--force', '--sign', '-', app]);
  const report = path.join(temporary, 'preview-check-report.json'); await writeFile(report, '{}');
  await command('/usr/bin/open', ['-n', '--stderr', path.join(output, 'stderr.log'), '-a', app, ...files, report]);
  await command('/usr/bin/osascript', ['-e', `tell application "${app}" to activate`]);
  await new Promise(resolve => setTimeout(resolve, 4000));
  const windowIds = JSON.parse(await command('/usr/bin/swift', ['-e', 'import CoreGraphics; import Foundation; let ids = (CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []).filter { ($0[kCGWindowOwnerName as String] as? String) == "QuickFile Document Probe" }.map { $0[kCGWindowNumber as String] as! Int }; print(String(data:try! JSONSerialization.data(withJSONObject:ids),encoding:.utf8)!)']));
  if (windowIds.length) await command('/usr/sbin/screencapture', ['-x', '-l', String(windowIds[0]), path.join(output, 'early.png')]);
  let result;
  for (let attempt = 0; attempt < 300; attempt++) {
    result = JSON.parse(await readFile(report, 'utf8')); if (['passed', 'failed'].includes(result.status)) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ ...result, scope: 'default-feature native application with actual AppController, filesystem reads, resource IPC and WKWebView; byte-identical temporary inputs and isolated scheduling entry', sourceHashes: rows.map((row, i) => ({ name: row.name, sha256: hash(originals[i]) })) }, null, 2));
  console.log(JSON.stringify(result)); assert.equal(result.status, 'passed');
  for (let i = 0; i < files.length; i++) {
    assert.equal(hash(await readFile(files[i])), hash(originals[i]));
    assert.equal(hash(await readFile(sourceFiles[i])), hash(originals[i]));
  }
} finally {
  const executable = await realpath(path.join(app, 'Contents/MacOS/quickfile'));
  const processes = (await command('/bin/ps', ['-axo', 'pid=,command='])).split('\n').map(row => row.trim().match(/^(\d+)\s+(.*)$/));
  pid = Number(processes.find(row => row?.[2] === executable)?.[1]);
  if (pid) {
    try { await command('/usr/bin/osascript', ['-e', `tell application "${app}" to quit`], 10_000); } catch { /* The normal native close gate may return cancellation while finishing. */ }
    for (let attempt = 0; attempt < 50; attempt++) {
      try { process.kill(pid, 0); } catch { pid = undefined; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (pid && (await command('/bin/ps', ['-p', String(pid), '-o', 'command='])).trim() === executable) process.kill(pid, 'SIGTERM');
  }
}
