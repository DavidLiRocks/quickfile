import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { assertUnlockedSession } from '../document-preview/macos-session.mjs';
import { sha256 } from '../m03-0/scale-fixtures.mjs';

const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8' }).trim();
const app = '/Applications/QuickFile.app';
const sessionFile = path.join(homedir(), 'Library/Application Support/dev.quickfile.reader/session-v2.json');
const [mode, input] = process.argv.slice(2);

assert.equal(process.platform, 'darwin');
const model = run('/usr/sbin/sysctl', ['-n', 'hw.model']);
assert.match(model, /^VirtualMac/, 'Same-ID runtime actions require a disposable Apple Virtualization macOS guest');
const consoleUid = Number(run('/usr/bin/stat', ['-f', '%u', '/dev/console']));
assert(process.getuid() > 0 && process.getuid() === consoleUid, 'Run from the guest GUI account');
assertUnlockedSession();

if (mode === 'check') {
  console.log(JSON.stringify({ model, macOS: run('/usr/bin/sw_vers', ['-productVersion']), consoleUid, app }));
} else if (mode === 'snapshot') {
  if (input) assert.equal(path.resolve(input), app);
  assert.equal(await realpath(app), app);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  const info = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')]));
  assert.equal(info.CFBundleIdentifier, 'dev.quickfile.reader');
  const extension = path.join(app, 'Contents/PlugIns/QuickFileQuickLook.appex');
  let plugInKit;
  try {
    plugInKit = run('/usr/bin/pluginkit', ['-m', '-A', '-D', '-vv', '-i', 'dev.quickfile.reader.quicklook.markdown', '-p', 'com.apple.quicklook.preview']);
  } catch (error) {
    if (error.status !== 1) throw error;
    plugInKit = String(error.stdout ?? '');
  }
  const handlers = run('/usr/bin/swift', [path.join(import.meta.dirname, 'HandlerReadback.swift')]);
  const sessionSha256 = await readFile(sessionFile).then(sha256, error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  console.log(JSON.stringify({ app, version: info.CFBundleShortVersionString, directoryIdentity: run('/usr/bin/stat', ['-f', '%d:%i:%u', app]),
    executableSha256: sha256(await readFile(path.join(app, 'Contents/MacOS/quickfile'))),
    quickLookSha256: sha256(await readFile(path.join(extension, 'Contents/MacOS/QuickFileQuickLook'))),
    plugInKit, handlers: JSON.parse(handlers), sessionSha256 }, null, 2));
} else if (mode === 'pin') {
  assert(input, 'guest.mjs pin SEARCH_MANIFEST');
  const processes = run('/bin/ps', ['-axo', 'comm=']).split('\n').map(row => row.trim());
  assert(!processes.includes(path.join(app, 'Contents/MacOS/quickfile')), 'Quit QuickFile before preparing the synthetic performance session');
  const { root, manifestSha256, ...manifest } = JSON.parse(await readFile(input, 'utf8'));
  assert.match(manifest.id, /^QF040-SEARCH-(TEXT|MIXED|MIXED-CONTROL|STRESS)$/);
  assert.equal(sha256(JSON.stringify(manifest)), manifestSha256);
  assert.equal(await realpath(path.dirname(sessionFile)), path.dirname(sessionFile));
  assert((await lstat(sessionFile)).isFile(), 'Expected a real session file');
  const before = await readFile(sessionFile, 'utf8');
  const session = JSON.parse(before);
  assert.equal(session.documents.length, manifest.entries.length, 'Start with a fresh synthetic session containing exactly this fixture');
  const byPath = new Map(session.documents.map(document => [document.path, document]));
  assert.equal(byPath.size, manifest.entries.length);
  const pinnedIds = [], readingIds = [];
  for (const entry of manifest.entries) {
    const document = byPath.get(path.join(root, entry.path));
    assert(document, `Fixture item missing from app-generated session: ${entry.id}`);
    const pinned = entry.group === 'pinned';
    const list = pinned ? pinnedIds : readingIds;
    list.push(document.id);
    document.group = entry.group;
    document.pinnedAt = pinned ? 1 : null;
    document.pinOrder = pinned ? list.length : null;
  }
  session.order = { pinnedIds, readingIds };
  session.activeDocumentId = pinnedIds[0];
  const staging = path.join(path.dirname(sessionFile), '.qf040-fixture-session.json');
  await writeFile(staging, JSON.stringify(session), { flag: 'wx', mode: 0o600 });
  try {
    assert.equal(await readFile(sessionFile, 'utf8'), before, 'Session changed while preparing fixture');
    await rename(staging, sessionFile);
  } finally {
    await rm(staging, { force: true });
  }
  console.log(JSON.stringify({ fixture: manifest.id, manifestSha256, sessionFile, pinned: pinnedIds.length, reading: readingIds.length }));
} else {
  throw new Error('Usage: guest.mjs check | snapshot | pin SEARCH_MANIFEST');
}
