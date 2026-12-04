import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { CONTRACT_COMMANDS, SUPPORTED_LOCALES, sameWatch, validateContract, type ContractValues, type WatchHandle } from '../../src/contracts/v03';
import fixtures from './fixtures/contracts.json';
import schema from '../../src/contracts/app-settings-v1.schema.json';
describe('0.3 Rust/TS shared wire corpus', () => {
  for (const row of fixtures) test(row.id, () => {
    let accepted: boolean | undefined;
    expect(() => { accepted = validateContract(row.kind as keyof ContractValues, row.value); }).not.toThrow();
    expect(accepted).toBe(row.valid);
  });
  test('published settings schema matches the checked TS locale/range/unknown-field boundary', () => {
    expect(schema.properties.locale.enum).toEqual(['auto',...SUPPORTED_LOCALES]);
    expect(schema.properties.revision.maximum).toBe(Number.MAX_SAFE_INTEGER);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['schemaVersion','revision','theme','locale','split']);
  });
  test('Rust and TS declare the same fifteen commands including adoption', () => {
    const rust = readFileSync('src-tauri/src/contracts03.rs', 'utf8').match(/pub const COMMANDS[^=]*=\s*\[([^;]+)\];/)![1];
    expect([...rust.matchAll(/"([a-z_]+)"/g)].map(x => x[1])).toEqual(CONTRACT_COMMANDS);
  });
  test('late A → B → A and re-registration handles never match current binding', () => {
    const a = (fixtures.find(x => x.id === 'watch')!.value as { binding: WatchHandle }).binding;
    for (const stale of [{ ...a, activationEpoch: a.activationEpoch + 2 }, { ...a, registrationId: 'new' }, { ...a, watchId: 'new' }, { ...a, documentId: 'other' }]) expect(sameWatch(a, stale)).toBe(false);
    expect(sameWatch(a, { ...a })).toBe(true);
  });
});
