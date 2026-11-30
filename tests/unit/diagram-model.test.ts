import { describe, it, expect } from 'vitest';
import { parseDot } from '../../src/renderers/diagrams/dot-model';
import { validateInput } from '../../src/renderers/diagrams/contracts';
describe('real DOT parser before WASM layout', () => {
  it('expands subgraph edges and coalesces strict duplicates', () => {
    expect(parseDot('digraph { {a;b} -> {c;d} -> e }')).toMatchObject({itemCount:7,edgeCount:6});
    expect(parseDot('strict graph { a--b; b--a; a--b }')).toMatchObject({itemCount:2,edgeCount:1});
    expect(parseDot(`// comment\nstrict graph { ${'a--b;'.repeat(600)} }`)).toMatchObject({itemCount:2,edgeCount:1});
  });
  it('counts implicit vertices and ignores arrows in quoted labels/comments', () => {
    expect(parseDot('digraph { // a->b\n a [label="hello -> world"]; a->b->c }')).toMatchObject({itemCount:3,edgeCount:2});
    expect(parseDot('digraph { "x"+"1"; "x"+"2"; <b>; }')).toMatchObject({itemCount:3,edgeCount:0});
  });
  it('blocks model explosions and active attributes before layout', () => {
    expect(()=>parseDot(`digraph { { ${Array.from({length:21},(_,i)=>`a${i}`).join(';')} } -> { ${Array.from({length:20},(_,i)=>`b${i}`).join(';')} } }`)).toThrow('DIAGRAM_MODEL_LIMIT');
    for (const source of ['digraph { a[image="http://bad"] }','digraph { a[URL="javascript:bad"] }','digraph { a["image"="bad"] }','digraph { a["im"+"age"="bad"] }','digraph { a[label=<<IMG SRC="bad"/>>] }']) expect(()=>parseDot(source),source).toThrow();
  });
  it('checks UTF-8 bytes and lines before parsing', () => {
    expect(()=>validateInput('中'.repeat(11000))).toThrow('DIAGRAM_INPUT_LIMIT');
    expect(()=>validateInput('\n'.repeat(1000))).toThrow('DIAGRAM_INPUT_LIMIT');
  });
});
