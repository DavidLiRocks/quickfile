import { it, expect } from 'vitest';
import { acceptFrameMessage } from '../../src/renderers/html/protocol';
it('authenticates source, generation and schema independently of opaque origin', () => {
  const source = {} as Window;
  const valid = { source, data:{version:1,sessionToken:'session',generation:2,type:'POSITION',payload:{anchorId:'anchor-1',top:0}} };
  expect(acceptFrameMessage(valid,source,'session',2)).toBe(true);
  for (const change of [{sessionToken:'old'},{generation:1},{version:2},{type:'OPEN'},{path:'/secret'},{payload:{anchorId:'a',top:NaN}}]) expect(acceptFrameMessage({...valid,data:{...valid.data,...change}},source,'session',2)).toBe(false);
  expect(acceptFrameMessage({...valid,source:{} as Window},source,'session',2)).toBe(false);
});
