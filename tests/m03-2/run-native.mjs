import { mkdtemp, mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

// Compile the new production module and accepted DTOs in a private temp crate.
// Never write shared Cargo/lock, public/dist or another chat's target directory.
const root = fileURLToPath(new URL('../../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'quickfile-m03-2-'));
const evidence = join(root, 'docs/0.3/implementation/m03-2-attachments', new Date().toISOString().replaceAll(':', '-'));
await mkdir(evidence, { recursive: true });
await mkdir(join(temp, 'src'));
await mkdir(join(temp, 'fs'));
await writeFile(join(temp, 'Cargo.toml'), [
  '[package]', 'name = "qf-m03-2-native-probe"', 'version = "0.0.0"', 'edition = "2021"',
  '[dependencies]', 'notify = { version = "=9.0.0", default-features = false, features = ["macos_fsevent"] }',
  'serde = { version = "1", features = ["derive"] }', 'serde_json = "1"',
  'uuid = { version = "1", features = ["v4"] }', '[dev-dependencies]', 'libc = "0.2"', '',
  // These dependencies already exist in the main manifest; this private probe
  // resolves them independently and does not replace the main Cargo.lock.
].join('\n'));
await writeFile(join(temp, 'Cargo.toml'), (await readFile(join(temp, 'Cargo.toml'), 'utf8')).replace('[dev-dependencies]', 'cap-std = "4"\ncap-fs-ext = "4"\nsha2 = "0.10"\nlibc = "0.2"\n[dev-dependencies]'));
const sources = ['src-tauri/src/active_watch.rs', 'src-tauri/src/contracts03.rs', 'src-tauri/src/contracts03_bulk.rs', 'tests/m03-2/native.rs', 'src-tauri/src/immutable_snapshot.rs', 'tests/m03-2/snapshot.rs', 'src-tauri/src/probe_receipts.rs', 'tests/m03-2/receipts.rs', 'src-tauri/src/native_fs.rs', 'src-tauri/src/error.rs'];
await writeFile(join(temp, 'src/lib.rs'), [
  '#[path = ' + JSON.stringify(join(root, sources[1])) + ']', 'pub mod contracts03;',
  '#[path = ' + JSON.stringify(join(root, sources[0])) + ']', 'pub mod active_watch;',
  '#[cfg(test)]', '#[path = ' + JSON.stringify(join(root, sources[3])) + ']', 'mod native_tests;', '',
  '#[path = ' + JSON.stringify(join(root, sources[4])) + ']', 'pub mod immutable_snapshot;',
  '#[cfg(test)]', '#[path = ' + JSON.stringify(join(root, sources[5])) + ']', 'mod snapshot_tests;', '',
  '#[path = ' + JSON.stringify(join(root, sources[6])) + ']', 'pub mod probe_receipts;',
  '#[cfg(test)]', '#[path = ' + JSON.stringify(join(root, sources[7])) + ']', 'mod receipt_tests;', '',
  '#[path = ' + JSON.stringify(join(root, sources[8])) + ']', 'pub mod native_fs;',
  '#[path = ' + JSON.stringify(join(root, sources[9])) + ']', 'pub mod error;',
].join('\n'));
const env = { ...process.env, PATH: `/Users/newmac/.cargo/bin:${process.env.PATH}`, RUSTUP_TOOLCHAIN: '1.100.1', CARGO_TARGET_DIR: join(temp, 'target'), QF_M03_2_FS_ROOT: join(temp, 'fs') };
async function run(args, log) {
  const child = spawn('/Users/newmac/.cargo/bin/cargo', args, { cwd: temp, env });
  let output = '', stdout = '', stderr = '';
  child.stdout.on('data', bytes => { const s = bytes.toString(); output += s; stdout += s; if (args[0] !== 'metadata') process.stdout.write(bytes); });
  child.stderr.on('data', bytes => { const s = bytes.toString(); output += s; stderr += s; process.stdout.write(bytes); });
  const code = await new Promise(resolve => child.on('close', resolve));
  await writeFile(join(evidence, log), args[0] === 'metadata' ? stdout : output);
  if (args[0] === 'metadata') await writeFile(join(evidence, 'metadata-diagnostics.txt'), stderr);
  if (code !== 0) throw new Error(`${args[0]} failed: ${code}; ${evidence}`);
  return stdout;
}
console.log(JSON.stringify({ temp, evidence }));
try {
  const tests = await run(['test', '--', '--test-threads=1', '--nocapture'], 'native-test.txt');
  await run(['clippy', '--all-targets', '--', '-D', 'warnings'], 'native-clippy.txt');
  await run(['tree', '--locked', '--edges', 'normal', '--prefix', 'none'], 'dependencies.txt');
  const metadata = JSON.parse(await run(['metadata', '--locked', '--format-version', '1'], 'cargo-metadata.json'));
  await writeFile(join(evidence, 'licenses.json'), JSON.stringify(metadata.packages.map(({ name, version, license, source }) => ({ name, version, license, source })), null, 2));
  await copyFile(join(temp, 'Cargo.lock'), join(evidence, 'probe-Cargo.lock'));
  const hashes = Object.fromEntries(await Promise.all(sources.map(async path => [path, createHash('sha256').update(await readFile(join(root, path))).digest('hex')])));
  const unverified = tests.split('\n').filter(line => line.includes('UNVERIFIED:'));
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ layer: 'standalone-production-module-real-native-fs', status: 'passed-with-explicit-coverage-limits', temp, evidence, platform: process.platform, arch: process.arch, sources: hashes, unverified, limits: ['No Tauri/Broker registration wiring or installed application validation', 'No T03-025–029 or product PERF03-11/13 pass is claimed'] }, null, 2));
} catch (error) {
  await writeFile(join(evidence, 'failure.txt'), String(error));
  process.exitCode = 1;
}
