import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from './evidence.mjs';

const budget = 'src-tauri/src/fd_budget.rs';
const nativeFs = 'src-tauri/src/native_fs.rs';

export async function freezeFdProbeSources(root, snapshot, inputs, withBudget) {
  const frozen = new Map(inputs.map(input => [input.path, input]));
  const paths = [...frozen.keys()];
  // The probe calls fd_budget even when replaying a snapshot older than it.
  if (!frozen.has(budget)) paths.push(budget);
  if (withBudget && !frozen.has(nativeFs)) paths.push(nativeFs);
  const sources = new Map();
  for (const file of paths) {
    const expected = frozen.get(file);
    const current = withBudget || (file === budget && !expected);
    if (!current) assert.ok(expected, `frozen source missing from manifest: ${file}`);
    const bytes = await readFile(path.join(current ? root : path.join(snapshot, 'source-snapshot'), file));
    if (!current) {
      assert.equal(bytes.length, expected.bytes, file);
      assert.equal(sha256(bytes), expected.sha256, file);
    }
    sources.set(file, bytes);
    if (!file.endsWith('.rs')) continue;
    const code = bytes.toString('utf8');
    const references = [...code.matchAll(/#\[path\s*=\s*"([^"\n]+)"\]/g),
      ...code.matchAll(/include_(?:str|bytes)!\(\s*"([^"\n]+)"\s*\)/g)];
    for (const [, name] of references) {
      const relative = path.relative(root, path.resolve(root, path.dirname(file), name));
      assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
      const reference = relative.split(path.sep).join('/');
      if (!paths.includes(reference)) paths.push(reference);
    }
  }
  return sources;
}

export function fdProbeEntry(snapshot, probePath, sources) {
  const modules = ['error', 'contracts03', 'active_watch', 'immutable_snapshot', 'probe_receipts', 'broker', 'fd_budget'];
  if (sources.has(nativeFs)) modules.push('native_fs');
  const declarations = modules.map(name =>
    `#[path=${JSON.stringify(path.join(snapshot, 'src-tauri/src', `${name}.rs`))}] pub mod ${name};`);
  return ['#![allow(dead_code)]', ...declarations,
    `#[path=${JSON.stringify(probePath)}] mod fd_probe;`, 'fn main(){fd_probe::run();}', ''].join('\n');
}
