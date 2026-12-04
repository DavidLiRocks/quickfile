import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { sha256 } from './fixtures.mjs';
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-resource-policy-'));
const source = await readFile('src-tauri/src/resources.rs', 'utf8'), lock = await readFile('src-tauri/Cargo.lock', 'utf8');
const begin = source.indexOf('pub(super) fn relative_path('), end = source.indexOf('\nfn mime(');
if (begin < 0 || end <= begin) throw Error('RESOURCE_POLICY_EXTRACTION_CHANGED');
const version = (name, prefix = '') => { const match = lock.match(new RegExp(`name = "${name}"\\nversion = "(${prefix}[^"\\n]+)"`)); if (!match) throw Error('RESOURCE_POLICY_LOCK'); return match[1]; };
await mkdir(path.join(temporary, 'src'));
await writeFile(path.join(temporary, 'Cargo.toml'), `[package]\nname = "quickfile-preview-resource-policy"\nversion = "0.3.0"\nedition = "2021"\n[dev-dependencies]\ncap-std = "=${version('cap-std')}"\npercent-encoding = "=${version('percent-encoding')}"\n[target.'cfg(windows)'.dev-dependencies]\nwindows-sys = { version = "=${version('windows-sys', '0\\.61\\.')}", features = ["Win32_Storage_FileSystem"] }\n`);
await writeFile(path.join(temporary, 'resource-paths.rs'), source.slice(begin, end));
await writeFile(path.join(temporary, 'src/lib.rs'), await readFile('tests/m03-r/native-policy-tests.rs'));
const cargo = process.env.CARGO ?? path.join(os.homedir(), '.cargo/bin/cargo');
const env = { ...process.env, CARGO_TARGET_DIR: path.join(temporary, 'target') };
for (const args of [['generate-lockfile', '--offline'], ['test', '--locked', '--offline']]) {
  const result = spawnSync(cargo, args, { cwd: temporary, env, encoding: 'utf8' });
  process.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? '');
  if (result.status !== 0) throw Error(`RESOURCE_POLICY_TEST_FAILED: ${result.error?.message ?? result.status}`);
}
console.log(JSON.stringify({ scope: 'actual native relative_path/passive_path functions and real cap-std filesystem; not Broker IPC/installed WK', sourceSha256: sha256(source), productionLockSha256: sha256(lock), temporary, generatedLockSha256: sha256(await readFile(path.join(temporary, 'Cargo.lock'))) }));
