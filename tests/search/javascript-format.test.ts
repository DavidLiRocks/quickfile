import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import * as prettier from 'prettier/standalone';
import * as acorn from 'prettier/plugins/acorn';
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import { formatText } from '../../src/formatters/engine';
const options = { tabWidth: 2, useTabs: false, printWidth: 80, semi: true, singleQuote: false, endOfLine: 'lf' as const, embeddedLanguageFormatting: 'off' as const };
const samples = [
  ['javascript', 'imports/top-level await/import attributes', 'import {value as v} from "./module.js";import data from "./data.json" with {type:"json"};export {v};export const result=await Promise.resolve(data);'],
  ['javascript', 'ES2023 classes/private fields/optional chaining', 'class C{#x=1;static{this.cache=new Map()}get(){return this.#x??0}}const x=items?.toSorted((a,b)=>a-b).findLast(x=>x>0);const n=1_000_000n;'],
  ['javascript', 'regex and template literals', 'const re=/a\\/b(?<group>c)+/giu;const word=`hello ${user?.name??"world"}`;const tagged=tag`keep  \\n raw ${word}`;'],
  ['javascript', 'comments, shebang, prettier-ignore', '#!/usr/bin/env node\n/* 中文 😀 */\n// prettier-ignore\nconst   keep={ a:1, b : 2 };\nconst obj={a:1,/* attached */b:2}; // tail\n'],
  ['jsx', 'real nested JSX/fragment/spread/comments', 'const C=({items,...props})=><><main {...props} title="中文">hello {items.map(x=><span key={x.id}>{x.text}</span>)}{/* keep */}</main><br/></>'],
  ['javascript', 'unicode/bigint/negative zero and property order', 'const obj={z:9007199254740993123456789n,a:-0,"\\u4e2d":`😀`};Object.freeze(obj);'],
] as const;
it.each(samples)('uses the locked Acorn parser and identical estree printing for %s %s', async (language, _name, input) => {
  const direct = await prettier.format(input, { ...options, filepath: language === 'jsx' ? 'source.jsx' : 'source.js', parser: 'acorn', plugins: [acorn, estree] });
  const old = await prettier.format(input, { ...options, filepath: language === 'jsx' ? 'source.jsx' : 'source.js', parser: 'babel', plugins: [babel, estree] });
  expect(await formatText(language, input)).toBe(direct); expect(direct).toBe(old); expect(await formatText(language, direct)).toBe(direct);
});
it.each([
  ['decorators', '@sealed\nclass Store { @tracked value=1; }'],
  ['Flow', '// @flow\nconst answer: number = 42;'],
  ['Babel proposal', 'const x = do { if (ok) { 1 } else { 2 } };'],
] as const)('preserves Babel fallback for %s that the standard parser rejects', async (_name, input) => {
  await expect(prettier.format(input, { ...options, parser: 'acorn', plugins: [acorn, estree] })).rejects.toMatchObject({ name: 'SyntaxError' });
  const old = await prettier.format(input, { ...options, parser: 'babel', plugins: [babel, estree] });
  expect(await formatText('javascript', input)).toBe(old); expect(await formatText('javascript', old)).toBe(old);
});
it.each(['const broken = {', 'const x=;', 'function f( {', 'const r=/[/', 'const t=`unterminated ${', 'const x=<div><span></div>'])('rejects invalid syntax after both parser attempts: %s', async input => {
  await expect(formatText('jsx', input)).rejects.toMatchObject({ name: 'SyntaxError' });
});
it.each(['js', 'jsx'] as const)('formats every byte of the canonical 100KiB %s sample without preprocessing and matches prior Babel output', async extension => {
  const input = await readFile(new URL(`./fixtures/performance/ordinary-100KiB-1000lines.${extension}`, import.meta.url), 'utf8');
  expect(Buffer.byteLength(input, 'utf8')).toBe(102400); expect(input.split('\n')).toHaveLength(1000);
  expect(createHash('sha256').update(input).digest('hex')).toBe(extension === 'js' ? '18ada74da1eb2594fd17526fd8be811879e338673443753a3ba0717c1de1b1a9' : 'c1b5f8d935605491cc481c07f4978fc190cca3a05f300838e692928778fd0805');
  const old = await prettier.format(input, { ...options, parser: 'babel', plugins: [babel, estree], filepath: `source.${extension}` });
  const output = await formatText(extension === 'js' ? 'javascript' : 'jsx', input); expect(output).toBe(old);
  expect(await formatText(extension === 'js' ? 'javascript' : 'jsx', output)).toBe(output);
});
