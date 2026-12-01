import { readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
export const identifier = 'dev.fast-file.acceptance';
export async function nativeSettings(env = process.env) {
  if (!env.FAST_FILE_ACCEPTANCE_APP || !env.FAST_FILE_ACCEPTANCE_MANIFEST || !env.FAST_FILE_ACCEPTANCE_RESULTS) {
    throw new Error('Use node tests/acceptance/run-native.mjs after coordinating the isolated application and port.');
  }
  const application = await realpath(env.FAST_FILE_ACCEPTANCE_APP);
  if (!application.endsWith('/Fast File Acceptance.app/Contents/MacOS/fast-file')) throw new Error('Dedicated acceptance bundle required');
  const plist = await readFile(path.resolve(path.dirname(application), '../Info.plist'), 'utf8');
  if (!new RegExp('<key>CFBundleIdentifier</key>\\s*<string>' + identifier.replaceAll('.', '\\.') + '</string>').test(plist)) throw new Error('Wrong application data identifier');
  if (!/\bindex\.html\b/.test(await readFile(new URL('tauri.acceptance.conf.json', import.meta.url), 'utf8'))) throw new Error('Product index entry required');
  const port = Number(env.FAST_FILE_ACCEPTANCE_PORT ?? 4457);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [1420, 4445, 4446, 17391].includes(port)) throw new Error('Use an allocated independent embedded port');
  const phase = env.FAST_FILE_ACCEPTANCE_PHASE ?? 'md';
  if (!['md', 'formats', 'diagrams', 'limits', 'boundaries', 'theme', 'appearance', 'reading', 'extensions', 'recovery-create', 'recovery-restore', 'session-create', 'session-restore', 'session-corrupt'].includes(phase)) throw new Error('Unknown acceptance phase');
  const manifestPath = await realpath(env.FAST_FILE_ACCEPTANCE_MANIFEST);
  const fixtures = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (fixtures.schemaVersion !== 1 || !(await stat(fixtures.files['MD-A'])).isFile()) throw new Error('Generated fixture manifest required');
  return { application, port, phase, fixtures, manifestPath, results: path.resolve(env.FAST_FILE_ACCEPTANCE_RESULTS),
    executableSha256: createHash('sha256').update(await readFile(application)).digest('hex') };
}
