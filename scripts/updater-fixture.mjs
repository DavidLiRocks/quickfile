// Local acceptance fixture. Production release.mjs has a separate build path.
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateAssetUrl } from './update-artifact.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
process.chdir(repo);
const signer = path.resolve('node_modules/.bin/tauri');
const archiveName = 'QuickFile_aarch64.app.tar.gz';
const marker = 'QuickFile updater fixture v1\n';

function run(command, args, env, quiet = false) {
  const result = spawnSync(command, args, { env, stdio: quiet ? 'ignore' : 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`Fixture tool ${path.basename(command)} failed (status ${result.status ?? 'unavailable'}).`);
}

function origin(port) {
  if (!/^\d{1,5}$/.test(String(port)) || port < 1024 || port > 65535) throw new Error('Choose a loopback port from 1024 to 65535.');
  return `http://127.0.0.1:${Number(port)}`;
}

async function build(port, candidateVersion) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('The updater fixture requires Apple Silicon macOS.');
  const baseVersion = JSON.parse(await readFile('package.json', 'utf8')).version;
  if (!candidateVersion) {
    const [major, minor, patch] = baseVersion.split('.').map(Number);
    candidateVersion = `${major}.${minor}.${patch + 1}`;
  }
  const assetRoute = new URL(updateAssetUrl(candidateVersion)).pathname;
  const before = baseVersion.split('.').map(Number);
  const after = candidateVersion.split('.').map(Number);
  const component = after.findIndex((value, index) => value !== before[index]);
  if (component < 0 || after[component] < before[component]) throw new Error('Fixture candidate version must be newer than the base.');
  const endpoint = origin(port);
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'quickfile-updater-fixture-')));
  await chmod(root, 0o700);
  await writeFile(path.join(root, 'fixture-marker'), marker, { mode: 0o600 });
  const apps = path.join(root, 'Applications');
  const candidate = path.join(root, 'candidate');
  await mkdir(apps);
  await mkdir(candidate);
  const env = {
    ...process.env,
    PATH: `${path.join(homedir(), '.cargo', 'bin')}${path.delimiter}${process.env.PATH}`,
    CARGO_TARGET_DIR: path.resolve('src-tauri/target'),
    QUICKFILE_FIXTURE_ROOT: root,
    QUICKFILE_FIXTURE_ORIGIN: endpoint,
    APPLE_SIGNING_IDENTITY: '-',
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith('TAURI_SIGNING_') || key.startsWith('QUICKFILE_UPDATE_PRIVATE_KEY')
      || key.startsWith('APPLE_') && key !== 'APPLE_SIGNING_IDENTITY'
      || ['QUICKFILE_PREFLIGHT', 'QUICKFILE_ACCEPTANCE_BUILD', 'QUICKFILE_APPLE_SIGNING_IDENTITY', 'QUICKFILE_UPDATE_PUBLIC_KEY'].includes(key)) {
      delete env[key];
    }
  }
  const keyFile = path.join(root, 'fixture.key');
  run(signer, ['signer', 'generate', '--ci', '-p', '', '-w', keyFile], env, true);
  try {
    env.QUICKFILE_FIXTURE_PUBLIC_KEY = (await readFile(`${keyFile}.pub`, 'utf8')).trim();
    run('npm', ['run', 'build'], env);
    run('npm', ['run', 'build:quicklook'], env);
    const extensionWork = path.join(root, 'extension');
    await mkdir(extensionWork);
    const extension = path.join(extensionWork, 'QuickFileQuickLook.appex');
    run('/usr/bin/ditto', ['dist-quicklook/QuickFileQuickLook.appex', extension], env);
    for (const [version, destination] of [[baseVersion, apps], [candidateVersion, candidate]]) {
      for (const field of ['CFBundleShortVersionString', 'CFBundleVersion']) {
        run('/usr/libexec/PlistBuddy', ['-c', `Set :${field} ${version}`, path.join(extension, 'Contents/Info.plist')], env);
      }
      run('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--entitlements', 'quicklook/QuickLook.entitlements', extension], env);
      const config = JSON.stringify({
        version, build: { beforeBuildCommand: 'npm run assets:verify' },
        bundle: { macOS: { files: { 'PlugIns/QuickFileQuickLook.appex': extension } } },
      });
      run(signer, ['build', '--ci', '--target', 'aarch64-apple-darwin', '--features', 'updater-fixture', '--bundles', 'app', '--config', config], env);
      const app = path.join(destination, 'QuickFile.app');
      run('/usr/bin/ditto', [path.join(env.CARGO_TARGET_DIR, 'aarch64-apple-darwin/release/bundle/macos/QuickFile.app'), app], env);
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], env);
    }
    const archive = path.join(candidate, archiveName);
    run('/usr/bin/tar', ['--format', 'ustar', '--disable-copyfile', '-czf', archive, '-C', candidate, 'QuickFile.app'], env);
    run(signer, ['signer', 'sign', '--app-version', candidateVersion, archive], {
      ...env, TAURI_SIGNING_PRIVATE_KEY_PATH: keyFile, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
    }, true);
    const signature = (await readFile(`${archive}.sig`, 'utf8')).trim();
    await writeFile(path.join(candidate, 'latest.json'), JSON.stringify({
      version: candidateVersion, notes: 'Synthetic QuickFile updater acceptance release', minimum_system_version: '13.0',
      platforms: { 'darwin-aarch64': { url: endpoint + assetRoute, signature } },
    }) + '\n');
    const receipt = { root, baseVersion, candidateVersion, port: Number(port), app: path.join(apps, 'QuickFile.app') };
    await writeFile(path.join(root, 'fixture.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log(JSON.stringify(receipt));
  } finally {
    await rm(keyFile, { force: true });
    delete env.QUICKFILE_FIXTURE_PUBLIC_KEY;
  }
}

async function serve(folder) {
  const root = await realpath(folder);
  if (!path.basename(root).startsWith('quickfile-updater-fixture-')
    || await readFile(path.join(root, 'fixture-marker'), 'utf8') !== marker) throw new Error('Expected an updater fixture directory.');
  const fixture = JSON.parse(await readFile(path.join(root, 'fixture.json'), 'utf8'));
  const endpoint = origin(fixture.port);
  const catalog = new Map([
    ['/latest.json', ['latest.json', 'application/json']],
    [new URL(updateAssetUrl(fixture.candidateVersion)).pathname, [archiveName, 'application/octet-stream']],
  ]);
  createServer(async (request, response) => {
    const row = request.method === 'GET' && catalog.get(request.url);
    if (!row) { response.writeHead(404).end(); return; }
    try {
      const file = path.join(root, 'candidate', row[0]);
      const meta = await lstat(file);
      if (!meta.isFile()) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-type': row[1], 'content-length': meta.size, 'cache-control': 'no-store' });
      createReadStream(file).on('error', () => response.destroy()).pipe(response);
    } catch { response.writeHead(404).end(); }
  }).listen(fixture.port, '127.0.0.1', () => console.log(`QuickFile fixture listening at ${endpoint}`));
}

const [operation, argument, version] = process.argv.slice(2);
if (operation === 'build') await build(argument ?? 49265, version);
else if (operation === 'serve' && argument && !version) await serve(argument);
else throw new Error('Usage: node scripts/updater-fixture.mjs build [port] [candidate-version] | serve <fixture-directory>');
