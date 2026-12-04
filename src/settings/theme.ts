import type { AppSettingsV1 } from '../contracts/v03';
export type EffectiveTheme = 'light' | 'dark';
export function resolveTheme(preference: AppSettingsV1['theme'], systemDark: boolean): EffectiveTheme {
  return preference === 'auto' ? systemDark ? 'dark' : 'light' : preference;
}
export interface ThemeSnapshot { readonly preference: AppSettingsV1['theme']; readonly effective: EffectiveTheme; readonly epoch: number }
export interface ThemeProvider { snapshot(): Readonly<{ effective: EffectiveTheme; epoch: number }>; subscribe(listener: (theme: Readonly<{ effective: EffectiveTheme; epoch: number }>) => void): () => void }
export interface SystemAppearance { readonly matches: boolean; addEventListener(type: 'change', listener: () => void): void; removeEventListener(type: 'change', listener: () => void): void }

/** Apply to the application root before mounting the shell. Does not touch HTML/PDF document DOM. */
export class ThemeService {
  private preference: AppSettingsV1['theme'];
  private effective: EffectiveTheme;
  private epoch = 0;
  private disposed = false;
  private readonly listeners = new Set<(theme: ThemeSnapshot) => void>();
  private readonly changed = () => this.update();
  constructor(preference: AppSettingsV1['theme'], private readonly media: SystemAppearance, private readonly root?: HTMLElement) {
    this.preference = preference; this.effective = resolveTheme(preference, media.matches); this.apply(); media.addEventListener('change', this.changed);
  }
  snapshot(): ThemeSnapshot { return Object.freeze({ preference: this.preference, effective: this.effective, epoch: this.epoch }); }
  setPreference(preference: AppSettingsV1['theme']): void { if (preference === this.preference) return; this.preference = preference; this.update(true); }
  private update(preferenceChanged = false): void {
    if (this.disposed) return;
    const effective = resolveTheme(this.preference, this.media.matches), changed = effective !== this.effective;
    if (!changed && !preferenceChanged) return;
    if (changed) this.epoch++;
    this.effective = effective; this.apply(); for (const listener of this.listeners) listener(this.snapshot());
  }
  private apply(): void { if (this.root) { this.root.dataset.theme = this.effective; this.root.style.colorScheme = this.effective; } }
  subscribe(listener: (theme: ThemeSnapshot) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  /** Engines retain their own document/generation check as well as this theme epoch check. */
  isCurrent(stamp: Pick<ThemeSnapshot, 'effective' | 'epoch'>): boolean { return stamp.epoch === this.epoch && stamp.effective === this.effective; }
  dispose(): void { this.disposed = true; this.media.removeEventListener('change', this.changed); this.listeners.clear(); }
}
