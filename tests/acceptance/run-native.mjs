import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeSettings } from './native-settings.mjs';
import { release, version } from 'node:os';
import { createServer } from 'node:net';
import { validateNativeEvidence } from './native-evidence.mjs';

// No build, dev server, process killing, session deletion or command mocking here.
const settings = await nativeSettings();
// A busy allocation is an error; never connect a new test session to another app's driver.
await new Promise((resolve, reject) => {
  const probe = createServer(); probe.once('error', reject);
  probe.listen(settings.port, '127.0.0.1', () => probe.close(resolve));
});
await mkdir(settings.results, { recursive: true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const repo = fileURLToPath(new URL('../../', import.meta.url));
const runId = randomUUID();
await writeFile(path.join(settings.results, `environment-${settings.phase}.json`), JSON.stringify({
  runId, startedAt: new Date().toISOString(), timezone: 'Asia/Shanghai', platform: process.platform, arch: process.arch,
  osRelease: release(), osVersion: version(),
  node: process.version, application: settings.application, executableSha256: settings.executableSha256,
  lockSha256: hash(await readFile(path.join(repo, 'package-lock.json'))), fixtureManifestSha256: hash(await readFile(settings.manifestPath)),
  cargoLockSha256: hash(await readFile(path.join(repo, 'src-tauri/Cargo.lock'))),
  phase: settings.phase, port: settings.port, layer: 'product WKWebView with native-test feature; not a release package',
}, null, 2) + '\n');
const code = await new Promise((resolve, reject) => {
  const child = spawn(path.join(repo, 'node_modules/.bin/wdio'), ['run', 'tests/acceptance/wdio.conf.mjs'], {
    cwd: repo, stdio: 'inherit', env: {...process.env, FAST_FILE_ACCEPTANCE_RUN_ID:runId},
  });
  child.on('error', reject); child.on('close', resolve);
});
try {
  if (code !== 0) throw new Error(`Native driver exited ${code}`);
  const result = await validateNativeEvidence({...settings, runId});
  await writeFile(path.join(settings.results, `phase-${settings.phase}.json`), JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
} catch (cause) {
  console.error('Native phase evidence failed:', cause.message); process.exitCode = 1;
}
