// Use an explicit test bundle, new temporary profile, and fresh synthetic files
// per attempt. Never send keyboard events, change handlers or kill an app.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, readSync, realpathSync, renameSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pdfSample } from '../pdf/samples.ts';

const [build, destination, scenario = 'smoke', repeats = '1'] = process.argv.slice(2);
const modes = ['smoke', 'pilot', 'soak', 'memory', 'charts', '90', '1000', 'manual', '16', '256'];
assert(modes.includes(scenario) && Number.isSafeInteger(+repeats) && +repeats > 0);
const seconds = Number(process.env.QF_SOAK_SECONDS ?? 1800);
assert(Number.isSafeInteger(seconds * 1000) && seconds >= 1800, 'Soak requires at least 1800 seconds');
const out = path.resolve(destination);
mkdirSync(out, { mode: 0o700 });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const candidate = JSON.parse(readFileSync(path.join(build, 'diagnostic.json')));
const helper = path.resolve(build, 'coalition');
assert.equal(realpathSync(path.dirname(candidate.bundle)), realpathSync(build));
assert.match(candidate.identifier, /^dev\.quickfile\.soak\.x[0-9a-f-]{36}$/);
const name = 'ReaderSoak-' + candidate.identifier.slice('dev.quickfile.soak.x'.length);
assert.equal(candidate.bundle, path.resolve(build, name + '.app'));
assert.equal(candidate.binary, path.join(candidate.bundle, 'Contents/MacOS', name));
assert.equal(sha(readFileSync(candidate.binary)), candidate.sha256);
execFileSync('/usr/bin/codesign', ['--verify', '--strict', candidate.bundle]);
const mixed = ['soak', 'pilot', 'smoke'].includes(scenario);
const memoryTest = ['memory', 'charts'].includes(scenario);
const count = memoryTest ? 20 : ['16', '256'].includes(scenario) ? 1 : scenario === '90' ? 90 : 1000;
const plan = {
  count, mode: memoryTest ? scenario : mixed ? 'mixed' : 'batch', manual: scenario === 'manual' ? 255 : 0,
  duration: scenario === 'soak' ? seconds * 1000 : scenario === 'pilot' ? 20000 : 0, idleSeconds: scenario === 'soak' || memoryTest ? 60 : 0,
};
const now = () => process.hrtime.bigint();
const journal = (file, data) => appendFileSync(file, JSON.stringify({ ...data, nodeNs: String(now()) }) + '\n');
const pdf = Buffer.from(pdfSample({ pages: 4 }));
const pad = n => String(n).padStart(4, '0');
function sample(n, revision = 0) {
  const ext = memoryTest && n <= 10 ? 'md' : !mixed && !memoryTest ? 'md' : n % 20 === 19 ? 'pdf' : n === 6 || n === count ? 'md' : ['js', 'md', 'html', 'txt'][n % 4];
  const name = pad(n) + (n === 2 ? '-qfpathsignal' : '-sample') + '.' + ext;
  if (ext === 'pdf') return { name, bytes: pdf };
  const size = (memoryTest ? 100 : mixed ? 16 : count === 1 ? Number(scenario) : 64) * 1024;
  const token = (revision ? 'RevisedBlock' + pad(revision) : 'InitialBlock' + pad(n)) + 'Run01';
  // Optional pre-generated private inputs never enter the repository.
  if (!mixed && !memoryTest && process.env.QF_REPORT_SAMPLES) {
    const original = readFileSync(path.join(process.env.QF_REPORT_SAMPLES, size / 1024 + '.md'), 'utf8');
    assert(original.includes('InitialBlock0001Run01') && original.includes('EndBlock'));
    const bytes = Buffer.from(original.replace('InitialBlock0001Run01', token));
    assert.equal(bytes.length, size);
    return { name, bytes };
  }
  const tags = ' QFDENSE' + (n === 5 ? ' QFBODYEARLY' : '') + (n === count ? ' QFBODYLATE' : '');
  let header = '# Reader fixture\n\n' + token + tags + '\n\n', tail = '\n\nEndBlock';
  if ((mixed && n === 6) || (scenario === 'charts' && n <= 10)) header += '```mermaid\nflowchart LR\nA[Read] --> B[Verify]\n```\n\n';
  if (ext === 'html') { header = '<!doctype html><p>' + token + tags + '</p><!--'; tail = '--><p>EndBlock</p>'; }
  if (ext === 'js') { header = '/* ' + token + tags + '\n'; tail = '\nEndBlock */'; }
  const line = 'Local reader verification and synthetic content. '.repeat(12) + '\n\n';
  const remaining = size - Buffer.byteLength(header + tail);
  return { name, bytes: Buffer.from(header + line.repeat(Math.floor(remaining / line.length)) +
    'x'.repeat(remaining % line.length) + tail) };
}

async function launch(dir, root, files, run) {
  const trace = mkdtempSync(path.join(root, 'quickfile-m03-5-observe-'));
  const log = path.join(dir, 'actions.jsonl');
  const decoder = new StringDecoder('utf8');
  const started = now();
  journal(log, { stage: 'launch', run, trace, candidate, clock: JSON.parse(execFileSync(helper, ['--clock'])) });
  const child = spawn(path.resolve(build, 'launch'), [candidate.bundle, root, trace,
    JSON.stringify(run), ...(run.reopen ? [] : files)], { stdio: 'inherit' });
  let closed = false, pid, fd, offset = 0, pending = '', lastSample = 0, lastFd = 0, revision = 0, done, failure;
  child.once('exit', () => { closed = true; });
  const events = path.join(dir, 'events.jsonl');
  function consume() {
    if (fd === undefined) {
      const name = readdirSync(trace).find(name => /^trace-\d+\.jsonl$/.test(name));
      if (!name) return;
      fd = openSync(path.join(trace, name), 'r');
      pid = Number(name.match(/\d+/)[0]);
    }
    const available = fstatSync(fd).size - offset;
    if (!available) return;
    const bytes = Buffer.alloc(available);
    const length = readSync(fd, bytes, 0, available, offset);
    offset += length;
    appendFileSync(events, bytes.subarray(0, length));
    const lines = (pending + decoder.write(bytes.subarray(0, length))).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      const { observation: { data }, machAbsoluteNs } = JSON.parse(line);
      if (data.stage === 'replace') {
        assert.equal(data.n, run.manual || count);
        assert.equal(data.revision, revision + 1);
        const file = files[data.n - 1];
        const next = sample(data.n, ++revision);
        writeFileSync(file + '.new', next.bytes, { flag: 'wx' });
        renameSync(file + '.new', file);
        const writtenNs = String(now());
        journal(log, { stage: 'written', writtenNs, revision, sha256: sha(next.bytes) });
      }
      if (data.stage) journal(log, { ...data, machAbsoluteNs });
      if (data.stage === 'done') done = true;
      if (data.stage === 'failure') failure = data;
      if (['ready', 'cycle', 'failure', 'restored'].includes(data.stage)) console.log(data.stage, JSON.stringify(data));
    }
  }
  do {
    consume();
    if (pid && !closed && performance.now() - lastSample >= 200) {
      lastSample = performance.now();
      const metrics = path.join(dir, 'memory.jsonl');
      try {
        const group = JSON.parse(execFileSync(helper, [String(pid)], { stdio: ['ignore', 'pipe', 'pipe'] }));
        assert(group.observerSeparateCoalition && group.members.some(m => m.pid === pid && m.command === candidate.binary));
        if (group.members.some(m => m.pid === pid) && lastSample - lastFd >= 5000) {
          lastFd = lastSample;
          try {
            const records = execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(pid), '-Ff'], { encoding: 'utf8' });
            group.mainDescriptors = records.split('\n').filter(line => /^f\d/.test(line)).length;
          } catch { group.mainDescriptors = null; }
        }
        journal(metrics, group);
      } catch (error) { journal(metrics, { missing: String(error) }); }
    }
    if (Number(now() - started) / 1e6 > run.duration + run.idleSeconds * 1000 + (memoryTest ? 200000 : 90000)) {
      child.unref();
      throw Error('No normal exit before deadline, no forced cleanup: ' + pid);
    }
    if (!closed) await delay(15);
  } while (!closed);
  consume();
  if (fd !== undefined) closeSync(fd);
  const quit = !!pid && child.exitCode === 0 && readdirSync(root).includes('exited-' + pid);
  journal(log, { stage: 'exit', quit, code: child.exitCode, done: !!done, elapsedMs: Number(now() - started) / 1e6 });
  assert(!failure && done && quit && child.exitCode === 0 && !pending, JSON.stringify(failure ?? 'missing completion or normal exit'));
  return revision;
}

for (let i = 1; i <= +repeats; i++) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'reader-soak-'));
  const dir = path.join(out, String(i));
  mkdirSync(dir);
  const files = [], manifest = [];
  for (let n = 1; n <= count; n++) {
    const { name, bytes } = sample(n);
    const file = path.join(root, name);
    files.push(file);
    manifest.push({ name, size: bytes.length, sha256: sha(bytes) });
    writeFileSync(file, bytes, { flag: 'wx' });
  }
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  try {
    const revision = await launch(dir, root, files, plan);
    if (mixed) {
      const reopen = path.join(dir, 'reopen');
      mkdirSync(reopen);
      await launch(reopen, root, files, { ...plan, duration: 0, idleSeconds: 0, reopen: true, revision });
    }
    for (const [index, file] of files.entries()) {
      const bytes = sample(index + 1, index + 1 === (plan.manual || count) ? revision : 0).bytes;
      assert.equal(sha(readFileSync(file)), sha(bytes), 'unexpected file change ' + (index + 1));
    }
    journal(path.join(out, 'trials.jsonl'), { i, scenario, ok: true, revision, root, manifest: sha(JSON.stringify(manifest)) });
  } catch (error) {
    journal(path.join(out, 'trials.jsonl'), { i, scenario, ok: false, root, error: String(error) });
    process.exitCode = 1;
    if (String(error).includes('no forced cleanup')) break;
  }
}
