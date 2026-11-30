import { readerError, ReaderFailure } from '../domain/errors';
import { LIMITS } from '../domain/limits';

function invalid(code = 'RESOURCE_TYPE'): never {
  throw new ReaderFailure(readerError(code, 'resource-data', { scope: 'resource' }));
}

export function parseDataImage(reference: string): Readonly<{ mime: string; bytes: Uint8Array<ArrayBuffer> }> {
  if (reference.length > LIMITS.resourceBytes * 3 + 256) return invalid('RESOURCE_BUDGET');
  const comma = reference.indexOf(',');
  if (comma < 0) return invalid();
  const parameters = reference.slice(5, comma).toLowerCase().split(';');
  if (reference.slice(0, 5).toLowerCase() !== 'data:'
    || !['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(parameters[0])
    || parameters.slice(1).some(parameter => parameter !== 'base64' && parameter !== 'charset=utf-8')
    || new Set(parameters).size !== parameters.length) return invalid();
  const mime = parameters[0], payload = reference.slice(comma + 1);
  let bytes: Uint8Array<ArrayBuffer>;
  if (parameters.includes('base64')) {
    if (payload.length > Math.ceil(LIMITS.resourceBytes * 4 / 3) + 4) return invalid('RESOURCE_BUDGET');
    if (payload.length % 4 !== 0 || !/^[a-zA-Z\d+/]*={0,2}$/.test(payload)) return invalid();
    try { bytes = Uint8Array.from(atob(payload), character => character.charCodeAt(0)); }
    catch { return invalid(); }
  } else {
    const output = new Uint8Array(Math.min(payload.length * 3, LIMITS.resourceBytes + 1));
    let used = 0;
    const encoder = new TextEncoder();
    for (let index = 0; index < payload.length;) {
      if (payload[index] === '%') {
        const pair = payload.slice(index + 1, index + 3);
        if (!/^[\da-f]{2}$/i.test(pair)) return invalid();
        output[used++] = parseInt(pair, 16); index += 3;
      } else {
        const point = payload.codePointAt(index)!;
        const encoded = point < 128 ? [point] : encoder.encode(String.fromCodePoint(point));
        for (const byte of encoded) output[used++] = byte;
        index += point > 0xffff ? 2 : 1;
      }
      if (used > LIMITS.resourceBytes) return invalid('RESOURCE_BUDGET');
    }
    bytes = output.slice(0, used);
  }
  if (bytes.length > LIMITS.resourceBytes) return invalid('RESOURCE_BUDGET');
  const begins = (prefix: readonly number[]) => prefix.every((byte, index) => bytes[index] === byte);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length));
  const valid = mime === 'image/png' ? begins([137, 80, 78, 71, 13, 10, 26, 10])
    : mime === 'image/jpeg' ? begins([255, 216, 255])
    : mime === 'image/gif' ? ['GIF87a', 'GIF89a'].includes(ascii(0, 6))
    : mime === 'image/webp' ? ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP'
    : true;
  if (!valid || !bytes.length) return invalid();
  if (mime === 'image/svg+xml') {
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return invalid('INVALID_UTF8'); }
  }
  return { mime, bytes };
}
