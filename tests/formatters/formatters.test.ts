import { expect, it } from 'vitest';
import { formatJson } from '../../src/formatters/json';
import { formatXml } from '../../src/formatters/xml';
import { formatHtml } from '../../src/formatters/html';
import { formatText } from '../../src/formatters/engine';

it('preserves JSON number lexemes, key order, duplicate keys, escapes and negative zero', () => {
  const input = '{"z":9007199254740993123456789,"a":1.2300000000000001e+399,"z":-0,"text":"\\u4e2d文"}';
  const output = formatJson(input);
  expect(output).toContain('9007199254740993123456789'); expect(output).toContain('1.2300000000000001e+399'); expect(output).toContain('"z": -0'); expect(output.indexOf('"z"')).toBeLessThan(output.indexOf('"a"')); expect(output).toContain('\\u4e2d文'); expect(formatJson(output)).toBe(output);
});
it.each(['{"a":01}', '{"a":NaN}', '[1,]', '{"a":1,}', '{/*x*/}', '[1 2]', 'trueX', '"\n"', '"\\uZZZZ"', '+1', '1e', ''])('rejects strict JSON invalid syntax %j', input => { expect(() => formatJson(input)).toThrow(); });
it('formats XML elements while preserving mixed content, CDATA, declarations, comments and attribute order', () => {
  const input = '<?xml version="1.0"?><root z="2" a="1"><x><a/></x><p>Hello <b>中</b> tail &amp; more</p><!-- hi --><c><![CDATA[a < b]]></c><s xml:space="preserve">  <x/> \n </s></root>';
  const output = formatXml(input);
  expect(output).toContain('\n  <x>\n    <a/>\n  </x>'); expect(output).toContain('<p>Hello <b>中</b> tail &amp; more</p>'); expect(output).toContain('<s xml:space="preserve">  <x/> \n </s>'); expect(output).toContain('<![CDATA[a < b]]>'); expect(output).toContain('z="2" a="1"'); expect(formatXml(output)).toBe(output);
});
it.each(['<a><b></a>', '<!DOCTYPE root SYSTEM "https://example.invalid/x"><root/>', '<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;</a>', '<a>&unknown;</a>'])('rejects XML malformed/DTD/entity input without resolution %j', input => { expect(() => formatXml(input)).toThrow(); });
it('preserves inline whitespace-only mixed XML text', () => {
  const input = '<p><b>hello</b> <i>world</i></p>';
  expect(formatXml(input)).toBe(input + '\n');
});
it.each([
  `<r note="xml:space='default'" xml:space="preserve"><a/><b/></r>`,
  `<r note='xml:space="default" >' xml:space='preserve'><a/><b/></r>`,
  `<r note="xml:space='default'" xml:space="pre&#x73;erve"><a/><b/></r>`,
  `<r xml:space="preserve"><child note="xml:space='default'"><a/><b/></child></r>`,
])('uses the real parsed xml:space attribute to protect source text (RV02-M0-002): %s', input => {
  expect(formatXml(input)).toBe(input + '\n'); expect(formatXml(formatXml(input))).toBe(input + '\n');
});
it.each([
  `<r note="xml:space='preserve'"><a/><b/></r>`,
  `<r xmlns:other="urn:other" other:space="preserve"><a/><b/></r>`,
])('ignores ordinary attribute values and other namespaces when finding xml:space: %s', input => {
  expect(formatXml(input)).toBe(input.replace('><a/><b/>', '>\n  <a/>\n  <b/>\n') + '\n');
});
it('inherits preserve, allows an explicit default reset, and preserves surrounding protected text byte for byte', () => {
  const before = '<r xml:space="preserve"> \r\n<inherited><a/><b/></inherited>\t';
  const after = ' \r </r>\n';
  const input = before + `<reset note="xml:space='preserve'" xml:space="de&#102;ault"><x/><nested><a/><b/></nested><hold xml:space="preserve"><a/><b/></hold></reset>` + after;
  const expected = before + `<reset note="xml:space='preserve'" xml:space="de&#102;ault">\n    <x/>\n    <nested>\n      <a/>\n      <b/>\n    </nested>\n    <hold xml:space="preserve"><a/><b/></hold>\n  </reset>` + after;
  expect(formatXml(input)).toBe(expected); expect(formatXml(expected)).toBe(expected);
});
it('matches parsed attributes to raw elements past comments, PI, CDATA and self-closing elements', () => {
  const protectedSource = `<keep note="xml:space='default'" xml:space="preserve">\r\n<a/><b/>\t</keep>`;
  const input = `<r><!-- <fake xml:space="default"/> --><?probe a?><empty xml:space="default"/><data><![CDATA[<fake/>]]></data>${protectedSource}<tail><a/></tail></r>`;
  const output = formatXml(input);
  expect(output).toContain(protectedSource); expect(output).toContain('\n  <tail>\n    <a/>\n  </tail>'); expect(formatXml(output)).toBe(output);
});
it('formats HTML tag internals and preserves all text, raw content, comments and attribute values', () => {
  const input = '<!doctype html><html><head><style> .a{ color:red } </style><script>globalThis.pwned = true</script></head><body><div   z=" a  b "  a=hello >Hello <b>world</b> !</div><pre> x\n  y </pre><textarea> a\n b </textarea><!--keep--></body></html>';
  const output = formatHtml(input);
  expect(output).not.toBe(input); expect(output).toContain('<div z=" a  b " a=hello>'); expect(output).toContain('Hello <b>world</b> !'); expect(output).toContain('<pre> x\n  y </pre>'); expect(output).toContain('<script>globalThis.pwned = true</script>'); expect(formatHtml(output)).toBe(output); expect((globalThis as any).pwned).toBeUndefined();
});
it.each([
  ['javascript', '// 保留\nconst x={a:1};globalThis.pwned=true;'], ['jsx', 'const C=()=> <main a="b">中文</main>'],
  ['typescript', 'interface T{x:number};const a:T={x:1}'], ['tsx', 'const C=(p:{x:number})=><main>{p.x}</main>'], ['css', '/*keep*/ .x{--z: 1;color:red;color:blue;background:url(https://example.invalid/x)}'],
] as const)('formats %s idempotently without executing', async (language, input) => {
  const output = await formatText(language, input); expect(output).not.toBe(input); expect(await formatText(language, output)).toBe(output); expect((globalThis as any).pwned).toBeUndefined();
});
