import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './evidence.mjs';
import { attachmentSource, checkProbeLock, checkTestRun, probeManifest } from './native-probe.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const options = new Map();
for (let index=0; index<args.length; index+=2) { assert.ok(['--shared-snapshot','--filter','--production-seal'].includes(args[index]) && args[index+1] && !options.has(args[index]), 'run-native.mjs [--shared-snapshot prior-evidence-directory | --production-seal sealed-candidate] [--filter rust-test-name]'); options.set(args[index],args[index+1]); }
assert.ok(!(options.has('--shared-snapshot')&&options.has('--production-seal')),'Choose one frozen production source');
const productionSeal = options.has('--production-seal') ? path.resolve(root, options.get('--production-seal')) : null;
const sharedSnapshot = options.has('--shared-snapshot') ? path.resolve(root, options.get('--shared-snapshot')) : null;
const testFilter = options.get('--filter') ?? 'bulk_native_tests';
assert.ok(!testFilter.startsWith('-'), 'Expected a Rust test name');
const temp = await mkdtemp(path.join(tmpdir(), 'quickfile-m03-5-bulk-native-'));
const target = path.join(tmpdir(), 'quickfile-m03-5-native-target');
const evidence = path.join(root, 'docs/0.3/implementation/m03-5-attachments', `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-bulk-native`);
await mkdir(evidence, { recursive: true });
const owned = file => file === 'src-tauri/src/bulk_open.rs' || file.startsWith('tests/m03-5/');
const productLock = 'src-tauri/Cargo.lock';
const adapter = 'src-tauri/src/share/adapter.rs';
const contracts = 'src-tauri/src/share/contracts.rs';
const entryFiles = [
  productLock, 'tests/m03-5/native-probe.mjs', 'tests/m03-5/session-bulk-native.rs',
  'src-tauri/src/broker.rs', 'src-tauri/src/registry.rs', 'src-tauri/src/resources.rs', 'src-tauri/src/links.rs',
  'src-tauri/src/save.rs', 'src-tauri/src/text_read.rs', 'src-tauri/src/error.rs', 'src-tauri/src/contracts03.rs',
  'src-tauri/src/contracts03_bulk.rs', 'src-tauri/src/bulk_open.rs', 'src/domain/file-types.json',
  'tests/native-02/save.rs', 'tests/native-02/product_ownership.rs', 'tests/m03-5/bulk-open-native.rs',
  'tests/m03-5/run-native.mjs', 'tests/m03-5/evidence.mjs',
  'tests/m03-0/fixtures/contracts.json', 'src-tauri/src/active_watch.rs', 'src-tauri/src/immutable_snapshot.rs',
  'src-tauri/src/probe_receipts.rs', 'src-tauri/src/native_fs.rs',
  'src-tauri/src/bulk_ingress.rs',
  'src-tauri/src/session.rs', 'src-tauri/src/open_events.rs', 'src-tauri/src/fd_budget.rs', 'src-tauri/src/bulk_retirement.rs',
  'tests/m03-5/bulk-terminal-capacity.rs',
];
const inputs = [];
const hook = '\n// Isolated harness: the ONLY change to the copied production Broker.\n#[path = "bulk_open.rs"]\npub mod bulk_open;\n';
const results = [];
async function save(name, value) { await writeFile(path.join(evidence, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' }); }
async function run(args, label) {
  const startedAt = new Date().toISOString();
  const child = spawn((process.env.CARGO ?? path.join(homedir(), '.cargo', 'bin', 'cargo')), args, { cwd: temp, env: { ...process.env, RUSTUP_TOOLCHAIN: '1.100.1', CARGO_TARGET_DIR: target, PATH: `${path.join(homedir(), '.cargo', 'bin')}${path.delimiter}${process.env.PATH ?? ''}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
  child.on('error', error => { stderr += error.message; });
  const code = await new Promise(resolve => child.on('close', resolve));
  await writeFile(path.join(evidence, `${label}.stdout.txt`), stdout, { flag: 'wx' });
  await writeFile(path.join(evidence, `${label}.stderr.txt`), stderr, { flag: 'wx' });
  results.push({ command: [(process.env.CARGO ?? path.join(homedir(), '.cargo', 'bin', 'cargo')), ...args], cwd: temp, startedAt, finishedAt: new Date().toISOString(), code, stdout: `${label}.stdout.txt`, stderr: `${label}.stderr.txt` });
  console.log(JSON.stringify({ label, code, evidence }));
  assert.equal(code, 0, `${label} failed; raw logs retained in ${evidence}`);
  return stdout;
}
async function inventory(file, key, fingerprint) {
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  const rows = receipt[key];
  assert.ok(Array.isArray(rows), 'Missing source inventory: ' + file);
  if (fingerprint in receipt) assert.equal(sha256(JSON.stringify(rows)), receipt[fingerprint], 'Altered source inventory: ' + file);
  return rows;
}
try {
  const productionInputs = productionSeal
    ? await inventory(path.join(productionSeal, 'production-inputs/source-inputs.json'), 'files', 'sourceFingerprint') : null;
  const sharedInputs = sharedSnapshot
    ? await inventory(path.join(sharedSnapshot, 'snapshot.json'), 'inputs', 'inputFingerprint') : null;
  const files = entryFiles.filter(file => !sharedInputs || owned(file) || sharedInputs.some(input => input.path === file));
  // Follow path-declared child modules and literal fixtures in the selected
  // subsystem. M2 may add a child while wiring Broker; do not silently omit it.
  const captured = new Map();
  async function source(file) {
    if (productionInputs && (file.startsWith('src-tauri/') || file.startsWith('src/'))) {
      const input = productionInputs.find(row => row.path === file);
      assert.ok(input, 'Frozen production input missing: ' + file);
      const bytes = await readFile(path.join(productionSeal, 'production-inputs/source', file));
      assert.equal(bytes.length, input.bytes, file);
      assert.equal(sha256(bytes), input.sha256, file);
      return bytes;
    }
    if (!sharedInputs || owned(file)) return readFile(path.join(root, file));
    const input = sharedInputs.find(input => input.path === file);
    assert.ok(input, `shared snapshot closure missing ${file}`);
    const bytes = await readFile(path.join(sharedSnapshot, 'source-snapshot', file));
    assert.equal(bytes.length, input.bytes); assert.equal(sha256(bytes), input.sha256, `shared snapshot altered: ${file}`);
    return bytes;
  }
  for (const file of files) {
    const bytes = await source(file); captured.set(file, bytes);
    // share_file imports the attachment via crate::share, without a #[path].
    if (file === 'src-tauri/src/share_file.rs') {
      for (const dependency of [adapter, contracts]) if (!files.includes(dependency)) files.push(dependency);
    }
    if (!file.endsWith('.rs')) continue;
    const text = bytes.toString('utf8');
    const references = [...text.matchAll(/#\[path\s*=\s*"([^"\n]+)"\]/g), ...text.matchAll(/include_(?:str|bytes)!\(\s*"([^"\n]+)"\s*\)/g)];
    for (const reference of references) {
      const relative = path.relative(root, path.resolve(root, path.dirname(file), reference[1]));
      assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
      if (!files.includes(relative)) files.push(relative);
    }
  }
  for (const file of files) {
    const bytes = captured.get(file), snapshot = path.join(temp, 'snapshot', file), archive = path.join(evidence, 'source-snapshot', file);
    await mkdir(path.dirname(snapshot), { recursive: true }); await mkdir(path.dirname(archive), { recursive: true });
    await writeFile(snapshot, bytes, { flag: 'wx' }); await writeFile(archive, bytes, { flag: 'wx' });
    inputs.push({ path: file, bytes: bytes.length, sha256: sha256(bytes), origin: productionInputs&&(file.startsWith('src-tauri/')||file.startsWith('src/'))?'sealed-production-source':sharedSnapshot && !owned(file) ? 'frozen-shared-production-snapshot' : 'live-at-capture' });
  }
  for (const input of inputs) assert.equal(sha256(await source(input.path)), input.sha256, `source changed during snapshot: ${input.path}`);
  const brokerFile = path.join(temp, 'snapshot/src-tauri/src/broker.rs');
  const brokerOriginal = await readFile(brokerFile, 'utf8');
  const appliedHook=brokerOriginal.includes('pub mod bulk_open')?'':hook;
  await writeFile(brokerFile, brokerOriginal + appliedHook);
  await save('snapshot.json', { inputs, inputFingerprint: sha256(JSON.stringify(inputs)), hook:appliedHook, modifiedCopiedBrokerSha256: sha256(brokerOriginal + appliedHook), originalSourcesPreserved: true, toolchain: '1.100.1', layer: 'new-production-module-with-real-production-Broker-and-real-files', sharedSnapshot });
  await mkdir(path.join(temp, 'src'));
  const hasShare = captured.has(adapter);
  const snapshotSha2 = captured.get('src-tauri/src/immutable_snapshot.rs')?.includes('snapshot_sha2::');
  await writeFile(path.join(temp, 'Cargo.toml'), probeManifest(hasShare, snapshotSha2));
  if (hasShare) {
    const prefix = attachmentSource(captured.get(adapter));
    await writeFile(path.join(temp, 'src/attachment.rs'), prefix);
    await writeFile(path.join(evidence, 'probe-attachment.rs'), prefix, { flag: 'wx' });
    await save('attachment-binding.json', { source: adapter, bytes: prefix.length, sha256: sha256(prefix) });
    await writeFile(path.join(temp, 'src/share.rs'), [
      '#[path = "../snapshot/' + contracts + '"] pub mod contracts;',
      '#[path = "attachment.rs"] pub mod adapter;', '',
    ].join('\n'));
    await copyFile(path.join(temp, 'src/share.rs'), path.join(evidence, 'probe-share.rs'));
  }
  await writeFile(path.join(temp, 'src/lib.rs'), '#![allow(dead_code)]\n' + [
    ['error', 'src-tauri/src/error.rs'], ['contracts03', 'src-tauri/src/contracts03.rs'], ['broker', 'src-tauri/src/broker.rs'],
    ['active_watch', 'src-tauri/src/active_watch.rs'], ['immutable_snapshot', 'src-tauri/src/immutable_snapshot.rs'], ['bulk_native_tests', 'tests/m03-5/bulk-open-native.rs'],
    ['probe_receipts', 'src-tauri/src/probe_receipts.rs'], ['native_fs', 'src-tauri/src/native_fs.rs'],
    ['bulk_ingress','src-tauri/src/bulk_ingress.rs'],
    ['bulk_retirement','src-tauri/src/bulk_retirement.rs'], ['session','src-tauri/src/session.rs'], ['open_events','src-tauri/src/open_events.rs'], ['fd_budget','src-tauri/src/fd_budget.rs'],
    ['session_bulk_native_tests','tests/m03-5/session-bulk-native.rs'],
    ['bulk_terminal_capacity_tests','tests/m03-5/bulk-terminal-capacity.rs'],
  ].filter(([, file]) => captured.has(file)).map(([name, file]) => `${name.endsWith('_tests') ? '#[cfg(test)]\n' : ''}#[path = ${JSON.stringify(path.join(temp, 'snapshot', file))}]\npub mod ${name};\n`).join('') + (hasShare ? 'pub mod share;\n' : ''));
  await copyFile(path.join(temp,'src/lib.rs'),path.join(evidence,'probe-lib.rs'));
  if(productionSeal)await save('production-binding.json',{productionSeal,receipt:'production-inputs/source-inputs.json',sourceInputs:inputs.filter(input=>input.origin==='sealed-production-source')});
  // Historical snapshots may predate capturing Cargo.lock. Never substitute
  // today's product lock for their archived probe lock or re-resolve that lock.
  const archived = !captured.has(productLock);
  const seed = archived ? await readFile(path.join(sharedSnapshot, 'probe-Cargo.lock')) : captured.get(productLock);
  await writeFile(path.join(temp, 'Cargo.lock'), seed);
  await run(['tree', '--offline', '--depth', '0', ...(archived ? ['--locked'] : [])], 'resolve');
  const resolved = await readFile(path.join(temp, 'Cargo.lock'));
  if (archived) assert.deepEqual(resolved, seed);
  checkProbeLock(seed.toString(), resolved.toString());
  await save('lock-binding.json', { source: archived ? 'shared-snapshot/probe-Cargo.lock' : productLock,
    seedSha256: sha256(seed), probeSha256: sha256(resolved) });
  await copyFile(path.join(temp, 'Cargo.lock'), path.join(evidence, 'probe-Cargo.lock'));
  await copyFile(path.join(temp, 'Cargo.toml'), path.join(evidence, 'probe-Cargo.toml'));
  const stdout = await run(['test', '--offline', '--locked', testFilter, '--', '--test-threads=1', '--nocapture'], 'native-tests');
  const passed = checkTestRun(stdout, !options.has('--filter'));
  await run(['clippy', '--offline', '--locked', '--all-targets', '--', '-D', 'warnings'], 'native-clippy');
  const liveChanges = [];
  for (const input of inputs) if (sha256(await readFile(path.join(root, input.path))) !== input.sha256) liveChanges.push(input.path);
  assert.ok(!liveChanges.some(file => file === 'src-tauri/src/bulk_open.rs' || file.startsWith('tests/m03-5/')), 'owned inputs changed during checks');
  await save('result.json', { status: 'passed-independent-native-slice-only', testFilter, passed, results, inputs, inputFingerprint: sha256(JSON.stringify(inputs)), liveChangesSinceSnapshot: liveChanges, sharedSnapshot, liveCompatibility: sharedSnapshot ? 'must-recheck-latest-after-shared-owner-finishes' : productionSeal ? 'bound-to-sealed-production-inputs-only' : 'bound-to-captured-live-source-SHA-only',
    scope: 'actual production Broker stage/CAS/real temporary FS, no Tauri handlers or UI wiring', limits: ['isolated Broker with no desktop share preference adapter', 'no installed app/Finder/drop/picker/UI/performance acceptance', '10000 repeated inputs test checks protocol boundary, not distinct 10000-file stress'], tempCleanedAfterRun: true, isolatedReusableCargoTarget: target });
} catch (error) { await save('failure.json', { message: error.message, stack: error.stack, results, tempCleanedAfterRun: true }); process.exitCode = 1; }
finally { await rm(temp, { recursive: true, force: true }); }
