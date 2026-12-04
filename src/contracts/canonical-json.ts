/** Canonical identity for decoded JSON requests: object order is irrelevant; types and array order matter. */
export function canonicalJsonFingerprint(value: unknown): string {
  const ancestors = new Set<object>();
  const invalid = (): never => { throw new Error('IPC_PAYLOAD_INVALID'); };
  function encode(item: unknown): string {
    if (item === null) return 'null';
    if (typeof item === 'string' || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'number') return Number.isFinite(item) ? JSON.stringify(item) : invalid();
    if (typeof item !== 'object' || ancestors.has(item)) return invalid();
    const prototype = Object.getPrototypeOf(item);
    if ((!Array.isArray(item) && prototype !== Object.prototype && prototype !== null)
      || Object.getOwnPropertySymbols(item).length > 0) return invalid();
    ancestors.add(item);
    try {
      const keys = Object.keys(item);
      if (Array.isArray(item)) {
        if (keys.length !== item.length || keys.some((key, index) => key !== String(index))) return invalid();
        return '[' + item.map(encode).join(',') + ']';
      }
      const object = item as Record<string, unknown>;
      return '{' + keys.sort().map(key => JSON.stringify(key) + ':' + encode(object[key])).join(',') + '}';
    } finally { ancestors.delete(item); }
  }
  return encode(value);
}
