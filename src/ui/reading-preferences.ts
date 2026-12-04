import type { AppSettingsV1, SplitPreference } from '../contracts/v03';
/** M04 supplies native CAS/persistence. This port exposes the latest desired UI value. */
export interface SettingsService {
  get(): Readonly<AppSettingsV1>;
  setSplit(value: SplitPreference): void;
  subscribe(listener: () => void): () => void;
}
export function copySplit(value: SplitPreference): SplitPreference {
  if (value.mode === 'minimum') return Object.freeze({ mode: 'minimum' });
  if (!Number.isFinite(value.sourceRatio) || value.sourceRatio <= 0 || value.sourceRatio >= 1) throw new TypeError('Invalid split preference');
  return Object.freeze({ mode: 'ratio', sourceRatio: value.sourceRatio });
}
/** Process-local fallback only. Legacy localStorage/session ratios are never read or made authoritative. */
export class MemorySettingsService implements SettingsService {
  private value: Readonly<AppSettingsV1>;
  private readonly listeners = new Set<() => void>();
  constructor(value: AppSettingsV1 = { schemaVersion: 1, revision: 0, theme: 'auto', locale: 'auto', split: { mode: 'minimum' } }) {
    this.value = Object.freeze({ ...value, split: copySplit(value.split) });
  }
  get(): Readonly<AppSettingsV1> { return this.value; }
  setSplit(value: SplitPreference): void {
    this.value = Object.freeze({ ...this.value, split: copySplit(value) });
    for (const listener of this.listeners) listener();
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}
export const readingSettings: SettingsService = new MemorySettingsService();
