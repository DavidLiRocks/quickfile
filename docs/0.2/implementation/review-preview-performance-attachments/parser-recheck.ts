import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import * as prettier from 'prettier/standalone';
import * as babel from 'prettier/plugins/babel';
import * as estree from 'prettier/plugins/estree';
import { formatText } from '../../../../src/formatters/engine';
const samples = [
  ['module', 'export default async function read(){return await import("./local.js")}'],
  ['attributes', 'import data from "./data.json" with { type: "json" }; export {data};'],
  ['resource', 'using stream=acquire(); await using file=open();'],
  ['private-fields', 'class C{#x=1;static{this.y=2}get x(){return this.#x}}'],
  ['operators', 'const n=123_456n;const x=object?.method?.(n)??[];x[0]&&=1;'],
  ['regex', 'const re=/a\\/b[\\s\\S]+/gu;const div=left / right / count;'],
  ['template', 'const x=String.raw`line\\n${call({a:1})}`;'],
  ['unicode', 'const 中文="😀";export const text=中文+"引号\\\"";'],
  ['shebang', '#!/usr/bin/env node\nconsole.log("hi");'],
  ['directives', '"use strict";/* keep */function f(){return\n{a:1}}'],
  ['comments', '// before\nconst x=1;// after\n/* license */\n'],
  ['ignore', '// prettier-ignore\nconst x = {      preserve: true };'],
  ['jsx', 'const View=()=> <><div data-x={call(1)}>{"中文😀"}</div><X {...props}/></>;'],
  ['decorators-fallback', '@sealed\nclass Store{@tracked value=1;}'],
  ['flow-fallback', '// @flow\nconst answer: number=42;'],
  ['proposal-fallback', 'const result=do{if(ok){1}else{2}};'],
];
const enginePath = 'src/formatters/engine.ts';
const source = await readFile(enginePath), sha256 = createHash('sha256').update(source).digest('hex');
const results = [];
for (const [name,text] of samples) {
  for (const language of ['javascript','jsx'] as const) {
    const old = await prettier.format(text,{parser:'babel',plugins:[babel,estree],filepath:language==='jsx'?'source.jsx':'source.js',tabWidth:2,useTabs:false,printWidth:80,semi:true,singleQuote:false,endOfLine:'lf',embeddedLanguageFormatting:'off'});
    const actual = await formatText(language,text); assert.equal(actual,old,`${name}/${language}`);
    results.push({name,language,bytes:Buffer.byteLength(text),sameAsPreviousBabel:true});
  }
}
for(const text of ['const x = {', 'export function (){}', 'const X=()=> <div>', 'const x="unterminated']) {
  for(const language of ['javascript','jsx'] as const) {
    await assert.rejects(()=>formatText(language,text));results.push({name:'invalid',language,rejected:true});
  }
}
assert.equal(createHash('sha256').update(await readFile(enginePath)).digest('hex'),sha256);
await writeFile(new URL('./parser-recheck.json',import.meta.url),JSON.stringify({recordedAt:new Date().toISOString(),scope:'actual production formatText, locked previous Babel comparison; no code evaluation',source:{path:enginePath,sha256},passed:results.length,results},null,2)+'\n');
console.log(JSON.stringify({passed:results.length,stableSource:true}));
