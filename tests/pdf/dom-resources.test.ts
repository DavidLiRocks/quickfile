import { describe, expect, it, vi } from 'vitest';
import { createPdfDomResources } from '../../src/renderers/pdf/dom-resources';

function fixture() {
  const fonts = new Set<FontFace>(); const connected = new Set<object>();
  const document = { fonts, adoptedStyleSheets: [] as CSSStyleSheet[],
    createElement: vi.fn((tag: string) => {
      const element = { tagName: tag.toUpperCase(), disabled: false, remove: vi.fn(() => { connected.delete(element); }) };
      return element;
    }),
    createElementNS(_namespace: string, tag: string) { expect(this).toBe(document); return { tagName: tag }; },
  };
  return { document: document as unknown as HTMLDocument, fonts, connected };
}
const face = () => ({ family: 'same-document-font-name' }) as FontFace;
const sheet = () => ({}) as CSSStyleSheet;

describe('instance-owned PDF DOM resources', () => {
  it('preserves the shell and retained PDF when a same-document reload candidate fails', () => {
    const { document, fonts, connected } = fixture(); const shellFace = face(), oldFace = face(), candidateFace = face(); fonts.add(shellFace);
    const shellSheet = sheet(); document.adoptedStyleSheets.push(shellSheet);
    const old = createPdfDomResources(document), candidate = createPdfDomResources(document);
    const oldSheet = sheet(), candidateSheet = sheet();
    old.ownerDocument.fonts.add(oldFace); candidate.ownerDocument.fonts.add(candidateFace);
    old.ownerDocument.adoptedStyleSheets.push(oldSheet); candidate.ownerDocument.adoptedStyleSheets.push(candidateSheet);
    const oldStyle = old.ownerDocument.createElement('style'), candidateStyle = candidate.ownerDocument.createElement('style');
    connected.add(oldStyle); connected.add(candidateStyle);
    const oldFilter = { destroy: vi.fn() }, candidateFilter = { destroy: vi.fn() };
    old.ownFilterFactory(oldFilter); candidate.ownFilterFactory(candidateFilter);
    candidate.dispose(); candidate.dispose();
    expect(fonts).toEqual(new Set([shellFace, oldFace])); expect(document.adoptedStyleSheets).toEqual([shellSheet, oldSheet]);
    expect(connected).toEqual(new Set([oldStyle])); expect(oldFilter.destroy).not.toHaveBeenCalled(); expect(candidateFilter.destroy).toHaveBeenCalledTimes(1);
    old.dispose(); expect(fonts).toEqual(new Set([shellFace])); expect(document.adoptedStyleSheets).toEqual([shellSheet]); expect(connected.size).toBe(0);
  });
  it('keeps the newer instance after stale FontLoader stylesheet assignment and old-instance disposal', () => {
    const { document, fonts } = fixture(); const old = createPdfDomResources(document), newer = createPdfDomResources(document);
    const oldSheet = sheet(), newSheet = sheet(), newFace = face();
    old.ownerDocument.adoptedStyleSheets.push(oldSheet);
    const staleSnapshot = old.ownerDocument.adoptedStyleSheets;
    newer.ownerDocument.adoptedStyleSheets.push(newSheet); newer.ownerDocument.fonts.add(newFace);
    old.ownerDocument.adoptedStyleSheets = staleSnapshot.filter(value => value !== oldSheet);
    expect(document.adoptedStyleSheets).toEqual([newSheet]);
    expect(old.ownerDocument.fonts.delete(newFace)).toBe(false); old.ownerDocument.fonts.clear(); old.dispose();
    expect(document.adoptedStyleSheets).toEqual([newSheet]); expect(fonts.has(newFace)).toBe(true);
    newer.dispose(); expect(fonts.size).toBe(0);
  });
  it('suppresses late font/sheet additions and reclaims a late style/factory after hard termination', async () => {
    const { document, fonts, connected } = fixture(); const scope = createPdfDomResources(document); scope.dispose();
    scope.ownerDocument.fonts.add(face()); scope.ownerDocument.adoptedStyleSheets.push(sheet());
    const style = scope.ownerDocument.createElement('style'); connected.add(style);
    expect(style.disabled).toBe(true); await Promise.resolve();
    const factory = { destroy: vi.fn() }; scope.ownFilterFactory(factory);
    expect(fonts.size).toBe(0); expect(document.adoptedStyleSheets).toEqual([]); expect(connected.size).toBe(0); expect(factory.destroy).toHaveBeenCalledTimes(1);
  });
  it('releases fonts and styles even if the public filter destructor fails', () => {
    const { document, fonts, connected } = fixture(); const scope = createPdfDomResources(document);
    scope.ownerDocument.fonts.add(face()); scope.ownerDocument.adoptedStyleSheets.push(sheet());
    const style = scope.ownerDocument.createElement('style'); connected.add(style);
    scope.ownFilterFactory({ destroy() { throw new Error('filter failure'); } });
    expect(() => scope.dispose()).toThrow(AggregateError);
    expect(fonts.size).toBe(0); expect(document.adoptedStyleSheets).toEqual([]); expect(connected.size).toBe(0);
  });
  it('preserves native method receivers and reclaims only resources registered through its facade', () => {
    const { document, fonts } = fixture(); const scope = createPdfDomResources(document); const registered = face();
    expect(scope.ownerDocument.fonts.add(registered)).toBe(scope.ownerDocument.fonts);
    expect(scope.ownerDocument.fonts.has(registered)).toBe(true);
    expect(scope.ownerDocument.createElementNS('test', 'svg').tagName).toBe('svg');
    scope.ownerDocument.fonts.delete(registered); expect(fonts.size).toBe(0); scope.dispose();
  });
});
