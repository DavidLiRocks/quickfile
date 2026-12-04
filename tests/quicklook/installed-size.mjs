import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { assertUnlockedSession } from '../document-preview/macos-session.mjs';

assertUnlockedSession();
assert.throws(() => execFileSync('/usr/bin/pgrep', ['-f', '^/Applications/QuickFile[.]app/Contents/MacOS/quickfile($| )'], { stdio: 'pipe' }), 'Quit QuickFile before checking unconsumed inbox records.');
const output = path.resolve('test-results/quicklook/installed-size'); await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(os.tmpdir(), 'qf-size-')), file = path.join(temporary, 'size-preview.md'), executable = path.join(temporary, 'size-host');
await writeFile(file, '# Size-specific preview\n\n## Compact\n\nCompact previews show the document without its outline.\n\n## Full panel\n\nFull previews show the outline and create one reading-list event.\n');
execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', 'tests/quicklook/SizeHost.swift', '-framework', 'AppKit', '-framework', 'Quartz', '-o', executable]);
const inbox = path.join(os.homedir(), 'Library/Containers/dev.quickfile.reader.quicklook.markdown/Data/Library/Application Support/QuickFile/PreviewInbox-v1');
async function records() {
  const result = [];
  for (const name of await readdir(inbox).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    if (!name.endsWith('.json')) continue;
    const target = path.join(inbox, name), value = JSON.parse(await readFile(target, 'utf8'));
    if (value.path === file || value.path === '/private' + file) result.push(target);
  }
  return result;
}
const stages = []; let pending = Promise.resolve(), stderr = '';
try {
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [file, output], { timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }); let buffer = '';
    child.stderr.on('data', data => stderr += data);
    child.stdout.on('data', data => {
      buffer += data;
      for (;;) {
        const end = buffer.indexOf('\n'); if (end < 0) break;
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        pending = pending.then(async () => { const stage = JSON.parse(line); stage.records = (await records()).length; stages.push(stage); });
      }
    });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(Error(`System size host: ${code}: ${stderr}`)));
  });
  await pending;
  assert.deepEqual(stages.map(stage => [stage.stage, stage.records]), [['compact', 0], ['short', 0], ['full', 1], ['compact-again', 1]]);
  assert(stages.every(stage => stage.captureExitCode === 0));
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ status: 'passed', scope: 'installed OS-selected extension in public QLPreviewView; real content resizing and extension-container inbox; screenshots need visual review', file, stages }, null, 2));
  console.log(JSON.stringify(stages));
} finally {
  await writeFile(path.join(output, 'stderr.log'), stderr);
  // Only this run's synthetic event; never acknowledge or edit user history.
  for (const record of await records()) await unlink(record);
}
