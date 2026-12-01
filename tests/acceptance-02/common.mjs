import { createHash } from 'node:crypto';
import { readFile, readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const json = async file => JSON.parse(await readFile(file, 'utf8'));
export const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length
  && [...a].sort().join('\0') === [...b].sort().join('\0');
export function safeRelative(base, name) {
  if (typeof name !== 'string' || !name || name.includes('\\') || path.isAbsolute(name)) throw new Error(`UNSAFE_PATH:${name}`);
  const target = path.resolve(base, name);
  if (!target.startsWith(path.resolve(base) + path.sep)) throw new Error(`UNSAFE_PATH:${name}`);
  return target;
}
export async function filesUnder(directory) {
  const result = [];
  for (const name of (await readdir(directory)).sort()) {
    const target = path.join(directory, name), info = await lstat(target);
    if (info.isSymbolicLink()) throw new Error(`UNEXPECTED_SYMLINK:${target}`);
    if (info.isDirectory()) result.push(...(await filesUnder(target)).map(file => `${name}/${file}`));
    else if (info.isFile()) result.push(name);
    else throw new Error(`UNEXPECTED_FILE_TYPE:${target}`);
  }
  return result;
}
export function aggregate(checks) {
  return checks.some(check => check.status === 'failed') ? 'failed'
    : checks.length && checks.every(check => check.status === 'passed') ? 'passed' : 'unverified';
}
