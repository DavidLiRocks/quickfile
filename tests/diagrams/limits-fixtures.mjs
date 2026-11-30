import assert from 'node:assert/strict';
import { readFile, writeFile, realpath, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { AC46_LIMITS_MARKDOWN, AC46_TIMEOUT_MARKDOWN } from '../../src/testing/diagram-limit-inputs.ts';

/** Supplement a generated manifest without changing it or other phase inputs. */
export async function addLimitsFixtures(manifestPath) {
  const original = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(original.schemaVersion, 1); assert.ok(original.files['MD-A']);
  const root = await realpath(original.root);
  assert.match(path.basename(root), /^fast-file-acceptance-/);
  const folder = await mkdtemp(path.join(root, 'ac46-limits-'));
  const files = { ...original.files }, manifest = [...original.manifest];
  for (const [id, name, source, expected] of [
    ['MD-GRAPH-LIMITS', 'diagram-limits.md', AC46_LIMITS_MARKDOWN, 'Actual definition/model rejection; controlled SVG byte/node output faults; each followed by actual healthy DOT'],
    ['MD-DOT-TIMEOUT', 'dot-timeout.md', AC46_TIMEOUT_MARKDOWN, 'Acceptance-only real busy Worker, production 3 s terminate, then retry with actual DOT layout'],
  ]) {
    const file = path.join(folder, name), data = Buffer.from(source);
    await writeFile(file, data, { flag: 'wx' }); files[id] = file;
    manifest.push({ id, path: path.relative(root, file), bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'),
      expected, license: 'Generated project acceptance input', evidence: 'controlled faults explicitly marked; no release behavior change' });
  }
  const output = path.join(folder, 'manifest.json');
  await writeFile(output, JSON.stringify({ ...original, files, manifest, limitsSupplement: 'tests/diagrams/limits-fixtures.mjs' }, null, 2) + '\n', { flag: 'wx' });
  return output;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: node tests/diagrams/limits-fixtures.mjs /absolute/generated/manifest.json');
  console.log(await addLimitsFixtures(process.argv[2]));
}
