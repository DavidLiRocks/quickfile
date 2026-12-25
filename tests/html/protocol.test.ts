import { describe, it, expect } from 'vitest';
import { validHtmlEnvelope, acceptHtmlMessage, HtmlMessageRateLimit } from '../../src/renderers/html/product-protocol';
const token = 'a'.repeat(32);
const message = { version: 1, sessionToken: token, generation: 7, type: 'POSITION', payload: { anchorId: 'qf-a-abc-1', ratio: .5, fallbackRatio: .3, headingId: null } };
describe('opaque product message policy', () => {
  it('binds source/token/generation and checks exact finite bounded fields', () => {
    const source = {} as Window;
    expect(acceptHtmlMessage({ source, data: message }, source, token, 7)).toBe(true);
    for (const candidate of [ { ...message, sessionToken: 'x'.repeat(32) }, { ...message, generation: 8 },
      { ...message, url: '/private/path' }, { ...message, payload: { ...message.payload, ratio: NaN } },
      { ...message, payload: { ...message.payload, ratio: 1.1 } }, { ...message, payload: { ...message.payload, anchorId: 'x'.repeat(9000) } },
      { ...message, type: 'OPEN' }, { ...message, payload: { ...message.payload, path: '/tmp/a' } } ]) {
      expect(acceptHtmlMessage({ source, data: candidate }, source, token, 7)).toBe(false);
    }
    expect(acceptHtmlMessage({ source: {} as Window, data: message }, source, token, 7)).toBe(false);
  });
  it('only allows directional commands, registered identifier shapes and bounded request IDs', () => {
    expect(validHtmlEnvelope({ ...message, type: 'MEASURE', requestId: 'qf-r-1', payload: {} }, 'parent')).toBe(true);
    expect(validHtmlEnvelope({ ...message, type: 'NAVIGATE', requestId: 'qf-r-2', payload: { anchorId: 'qf-a-abc-1', ratio: 0, fallbackRatio: 0 } }, 'parent')).toBe(true);
    for (const value of [ { ...message, type: 'MEASURE', payload: {} }, { ...message, type: 'LINK', payload: { linkId: 'https://bad.invalid' } },
      { ...message, type: 'LINK', payload: { linkId: 'qf-l-1', url: 'https://bad.invalid' } } ]) expect(validHtmlEnvelope(value, 'parent')).toBe(false);
  });
  it('allows only the host to request rendered text, with no content in the command', () => {
    const read = { ...message, type: 'READ_TEXT', requestId: 'qf-r-3', payload: {} };
    expect(validHtmlEnvelope(read, 'parent')).toBe(true);
    expect(validHtmlEnvelope(read, 'frame')).toBe(false);
    expect(validHtmlEnvelope({ ...read, requestId: undefined }, 'parent')).toBe(false);
    expect(validHtmlEnvelope({ ...read, payload: { text: 'unsolicited' } }, 'parent')).toBe(false);
  });
  it('accepts bounded print snapshots only from the current report, without native options', () => {
    const source = {} as Window;
    const data = { ...message, type: 'PRINT', payload: { html: '<p>print</p>' } };
    expect(acceptHtmlMessage({ source, data }, source, token, 7)).toBe(true);
    expect(validHtmlEnvelope(data, 'parent')).toBe(false);
    expect(acceptHtmlMessage({ source, data }, source, token, 8)).toBe(false);
    expect(validHtmlEnvelope({ ...data, requestId: 'qf-r-1' }, 'frame')).toBe(false);
    for (const payload of [{}, { html: '' }, { html: 'a'.repeat(20 * 1024 * 1024 + 1) }, { html: 'x', silent: true }]) {
      expect(validHtmlEnvelope({ ...data, payload }, 'frame')).toBe(false);
    }
  });
  it('rejects retired selection messages in both directions', () => {
    expect(validHtmlEnvelope({ ...message, type: 'SHARE_SELECTION', payload: { enabled: true } }, 'parent')).toBe(false);
    const selection = { left: 2, top: 2, right: 20, bottom: 18, text: 'text', tooLarge: false };
    expect(validHtmlEnvelope({ ...message, type: 'SELECTION', payload: { sequence: 1, selection } }, 'frame')).toBe(false);
  });
  it('rejects legacy internal anchor and request IDs on the live bridge', () => {
    expect(validHtmlEnvelope({ ...message, payload: { ...message.payload, anchorId: 'ff-a-abc-1' } }, 'frame')).toBe(false);
    expect(validHtmlEnvelope({ ...message, type: 'MEASURE', requestId: 'ff-r-1', payload: {} }, 'parent')).toBe(false);
  });
  it('limits position and click floods independently', () => {
    const rate = new HtmlMessageRateLimit();
    for (let i = 0; i < 30; i++) expect(rate.accept('POSITION', 1)).toBe(true);
    expect(rate.accept('POSITION', 1)).toBe(false);
    for (let i = 0; i < 8; i++) expect(rate.accept('LINK', 1)).toBe(true);
    expect(rate.accept('LINK', 1)).toBe(false); expect(rate.accept('POSITION', 1001)).toBe(true);
  });
});
