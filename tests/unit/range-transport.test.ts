import { describe, it, expect, vi } from 'vitest';
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ PDFDataRangeTransport: class {
  onDataRange = vi.fn(); constructor(..._args: unknown[]) {}
} }));
import { NativeRangeTransport } from '../../src/renderers/pdf/range-transport';

describe('native PDF ranges', () => {
  it('accounts a concurrently inserted duplicate cache key only once',async()=>{
    const resolves:Array<(bytes:ArrayBuffer)=>void>=[];
    const source={size:1024*1024,read:vi.fn(()=>new Promise<ArrayBuffer>(resolve=>resolves.push(resolve))),close:vi.fn(async()=>{})};
    const transport=new NativeRangeTransport(source,new Uint8Array());
    transport.requestDataRange(0,262144);transport.requestDataRange(0,262144);
    expect(source.read).toHaveBeenCalledTimes(2);
    resolves[0](new ArrayBuffer(262144));await vi.waitFor(()=>expect(transport.metrics.requests).toBe(1));
    resolves[1](new ArrayBuffer(262144));await vi.waitFor(()=>expect(transport.metrics.requests).toBe(2));
    expect(transport.metrics.cacheBytes).toBe(262144);
    transport.requestDataRange(0,262144);await vi.waitFor(()=>expect(transport.metrics.cacheHits).toBe(1));
    expect(source.read).toHaveBeenCalledTimes(2);expect(transport.metrics.cacheBytes).toBe(262144);
    await transport.dispose();expect(transport.metrics.cacheBytes).toBe(0);expect(source.close).toHaveBeenCalledTimes(1);
  });
  it('splits merged requests at IPC limit, uses two slots and caches bounded copies', async () => {
    let active = 0, peak = 0;
    const reads: number[] = [];
    const source = { size:20*1024*1024, close:vi.fn(async()=>{}), read:vi.fn(async (_offset:number,length:number) => {
      reads.push(length); peak=Math.max(peak,++active); await new Promise(r=>setTimeout(r,1)); active--; return new ArrayBuffer(length);
    }) };
    const transport = new NativeRangeTransport(source,new Uint8Array(262144));
    transport.requestDataRange(0,6*1024*1024); transport.requestDataRange(6*1024*1024,12*1024*1024);
    await vi.waitFor(()=>expect(transport.metrics.requests).toBe(12));
    expect(peak).toBe(2); expect(Math.max(...reads)).toBe(1024*1024);
    expect(transport.metrics.cacheBytes).toBe(8*1024*1024);
    expect(transport.onDataRange).toHaveBeenCalledTimes(2);
    expect(vi.mocked(transport.onDataRange).mock.calls.map(args=>[args[0],(args[1] as Uint8Array).byteLength])).toEqual([[0,6*1024*1024],[6*1024*1024,6*1024*1024]]);
    transport.requestDataRange(11*1024*1024,12*1024*1024);
    await vi.waitFor(()=>expect(transport.metrics.cacheHits).toBe(1));
    expect(source.read).toHaveBeenCalledTimes(12);
    await transport.dispose(); await transport.dispose(); expect(source.close).toHaveBeenCalledTimes(1);
  });
  it('aborts active reads and queued work without delivering stale bytes', async () => {
    let resolve!: (value:ArrayBuffer)=>void;
    const source = { size:4*1024*1024, close:vi.fn(async()=>{}), read:vi.fn((_o:number,_l:number,signal:AbortSignal)=>new Promise<ArrayBuffer>(r=>{ resolve=r; expect(signal.aborted).toBe(false); })) };
    const transport = new NativeRangeTransport(source,new Uint8Array());
    transport.requestDataRange(0,262144); transport.requestDataRange(262144,524288); transport.requestDataRange(524288,786432);
    await transport.dispose(); resolve(new ArrayBuffer(262144)); await Promise.resolve(); await Promise.resolve();
    expect(source.read).toHaveBeenCalledTimes(2); expect(transport.onDataRange).not.toHaveBeenCalled(); expect(source.close).toHaveBeenCalledTimes(1);
  });
  it('fails closed for invalid and short ranges, releases the lease', async () => {
    for (const short of [false,true]) {
      const source = { size:1024, read:vi.fn(async()=>new ArrayBuffer(1)), close:vi.fn(async()=>{}) };
      const transport=new NativeRangeTransport(source,new Uint8Array()); const failure=vi.fn(); transport.onFailure(failure);
      transport.requestDataRange(short ? 0 : -1,100);
      await vi.waitFor(()=>expect(failure).toHaveBeenCalledTimes(1));
      transport.requestDataRange(0,100); await transport.dispose(); expect(source.close).toHaveBeenCalledTimes(1);
      expect(source.read).toHaveBeenCalledTimes(short ? 1 : 0);
    }
  });
});
