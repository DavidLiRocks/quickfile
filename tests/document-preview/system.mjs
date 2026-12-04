import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { assertUnlockedSession } from './macos-session.mjs';

assertUnlockedSession();
const directory = process.env.QF_DOCUMENT_DIRECTORY;
assert(directory, 'Set QF_DOCUMENT_DIRECTORY to the external documents directory.');
const command = promisify(execFile);
const output = path.resolve('test-results/document-preview/system'); await mkdir(output, { recursive: true });
const rows = JSON.parse(await readFile('test-results/document-preview/originals-browser/report.json', 'utf8')).filter(row => row.browser === 'webkit' && row.surface === 'product');
assert.equal(rows.length, 7);
const manifest = path.join(output, 'inputs.json');
await writeFile(manifest, JSON.stringify(rows.map(row => path.resolve(directory, row.name))));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'qf-system-preview-')), executable = path.join(temporary, 'system-preview-host');
await command('/usr/bin/xcrun', ['swiftc', '-parse-as-library', 'tests/document-preview/SystemPreviewHost.swift', '-framework', 'AppKit', '-framework', 'Quartz', '-o', executable]);
await command(executable, [manifest, output], { timeout: 60_000 });
const report = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
assert.equal(report.documents.length, rows.length);
// QLPreviewPanel may remain a non-key panel while its remote content is visible.
assert(report.documents.every(row => row.captureExitCode === 0 && row.visible));
console.log(JSON.stringify(report));
