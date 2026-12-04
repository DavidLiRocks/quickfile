import { DEFAULT_SETTINGS, validateContract, type AppSettingsV1, type SettingsReadResult, type SplitPreference, type WriteSettingsRequest } from '../contracts/v03';
import { ReaderFailure, readerError, type ReaderError } from '../domain/errors';
import type { SettingsService as ReadingSettingsService } from '../ui/reading-preferences';
import { canonicalJsonFingerprint } from '../contracts/canonical-json';

export interface SettingsPort {
  read(): Promise<SettingsReadResult>;
  write(request: WriteSettingsRequest): Promise<AppSettingsV1>;
}
type Fields = Pick<AppSettingsV1, 'theme' | 'locale' | 'split'>;
type Field = keyof Fields;
type Intent = { sequence: number; value: Fields[Field] };
export type PersistenceStatus = 'saved' | 'pending' | 'failed' | 'uncertain' | 'readonly';
export interface SettingsState {
  readonly desired: Readonly<AppSettingsV1>;
  readonly committed: Readonly<AppSettingsV1>;
  readonly desiredSequence: number;
  readonly status: PersistenceStatus;
  readonly writable: boolean;
  readonly diagnostics: readonly ReaderError[];
  readonly error?: ReaderError;
}
export type FlushResult = { status: 'saved' } | { status: 'failed' | 'uncertain' | 'readonly'; error?: ReaderError };
function copy(v: AppSettingsV1): Readonly<AppSettingsV1> { return Object.freeze({ ...v, split: Object.freeze({ ...v.split }) }); }
function same(a: unknown, b: unknown): boolean { return canonicalJsonFingerprint(a) === canonicalJsonFingerprint(b); }
function settingsError(code: string): ReaderError { return readerError(code, 'settings-service', { scope: 'session', retryable: true }); }
function failure(cause: unknown): ReaderError | undefined {
  const candidate = cause instanceof ReaderFailure ? cause.error : cause;
  return validateContract('error', candidate) ? candidate : undefined;
}

/** One in-flight request and one coalesced latest intent. get() is the M1 desired-value port. */
export class SettingsService implements ReadingSettingsService {
  private committed: Readonly<AppSettingsV1>;
  private desired: Readonly<AppSettingsV1>;
  private sequence = 0;
  private readonly intents = new Map<Field, Intent>();
  private readonly listeners = new Set<() => void>();
  private status: PersistenceStatus;
  private error?: ReaderError;
  private diagnostics: readonly ReaderError[];
  private writable: boolean;
  private running?: Promise<void>;
  private flight?: { request: WriteSettingsRequest; intents: Map<Field, Intent> };

  constructor(private readonly port: SettingsPort, initial: SettingsReadResult,
    private readonly operationId: () => string = () => crypto.randomUUID(),
    private readonly listenerError: (cause: unknown) => void = cause => console.error('Settings subscriber failed', cause)) {
    if (!validateContract('settingsRead', initial)) throw new TypeError('IPC_PAYLOAD_INVALID');
    this.committed = this.desired = copy(initial.value); this.writable = initial.writable;
    this.diagnostics = Object.freeze([...initial.diagnostics]); this.status = initial.writable ? 'saved' : 'readonly';
  }
  static async load(port: SettingsPort): Promise<SettingsService> {
    let initial: SettingsReadResult;
    try { initial = await port.read(); if (!validateContract('settingsRead', initial)) throw new Error('IPC_PAYLOAD_INVALID'); }
    catch { initial = { value: DEFAULT_SETTINGS, writable: false, diagnostics: [settingsError('SETTINGS_READ_FAILED')] }; }
    return new SettingsService(port, initial);
  }
  get(): Readonly<AppSettingsV1> { return this.desired; }
  snapshot(): SettingsState { return Object.freeze({ desired: this.desired, committed: this.committed, desiredSequence: this.sequence,
    status: this.status, writable: this.writable, diagnostics: this.diagnostics, ...(this.error ? { error: this.error } : {}) }); }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  setSplit(split: SplitPreference): void { this.set({ split }); }
  setTheme(theme: AppSettingsV1['theme']): void { this.set({ theme }); }
  setLocale(locale: AppSettingsV1['locale']): void { this.set({ locale }); }
  private set(patch: Partial<Fields>): void {
    const next = { ...this.desired, ...patch };
    if (!validateContract('settings', next)) throw new TypeError('Invalid settings');
    const fields = (Object.keys(patch) as Field[]).filter(field => !same(next[field], this.desired[field]));
    if (!fields.length) return;
    if (!Number.isSafeInteger(this.sequence + 1)) throw new RangeError('Settings intent exhausted');
    this.sequence++;
    this.desired = copy(next);
    for (const field of fields) this.intents.set(field, { sequence: this.sequence, value: this.desired[field] });
    // A new selection must not discard the exact identity of a possibly committed request.
    if (this.status !== 'uncertain') { this.error = undefined; this.status = this.writable ? 'pending' : 'readonly'; }
    this.emit(); this.start();
  }
  private emit(): void { for (const listener of this.listeners) { try { listener(); } catch (cause) { this.listenerError(cause); } } }
  private rebuild(): void {
    const next = { ...this.committed };
    for (const [field, intent] of this.intents) Object.assign(next, { [field]: intent.value });
    this.desired = copy(next);
  }
  private start(): void {
    if (this.running || !this.writable || this.status === 'failed' || this.status === 'uncertain') return;
    this.running = Promise.resolve().then(() => this.pump()).finally(() => { this.running = undefined; if (this.status === 'pending') this.start(); });
  }
  private async pump(): Promise<void> {
    let conflicts = 0;
    while (this.writable) {
      if (!this.flight) {
        for (const [field, intent] of this.intents) if (same(intent.value, this.committed[field])) this.intents.delete(field);
        this.rebuild();
        if (!this.intents.size) { this.status = 'saved'; this.error = undefined; this.emit(); return; }
        const { revision: _revision, ...value } = this.desired;
        const request = { operationId: this.operationId(), expectedRevision: this.committed.revision, value };
        if (!validateContract('writeSettings', request)) { this.stop('IPC_PAYLOAD_INVALID'); return; }
        this.flight = { request, intents: new Map(this.intents) };
      }
      const flight = this.flight;
      this.status = 'pending'; this.emit();
      let ack: AppSettingsV1;
      try {
        ack = await this.port.write(flight.request);
        if (!validateContract('settings', ack) || ack.revision < flight.request.expectedRevision
          || ack.revision > flight.request.expectedRevision + 1
          || !same({ ...ack, revision: 0 }, { ...flight.request.value, revision: 0 })) throw new Error('Invalid settings acknowledgement');
      } catch (cause) {
        const e = failure(cause);
        if (e?.code === 'SETTINGS_REVISION') {
          this.flight = undefined;
          if (++conflicts > 3) { this.stop('SETTINGS_REVISION'); return; }
          try { await this.rebase(); } catch { this.stop('SETTINGS_READ_FAILED'); return; }
          continue;
        }
        if (!e || e.code === 'SETTINGS_UNCERTAIN') {
          this.error = e ?? settingsError('SETTINGS_UNCERTAIN'); this.status = 'uncertain'; this.emit(); return;
        }
        this.flight = undefined; this.error = e; this.status = 'failed'; this.emit(); return;
      }
      this.committed = copy(ack); this.flight = undefined; conflicts = 0;
      for (const [field, sent] of flight.intents) if (this.intents.get(field)?.sequence === sent.sequence) this.intents.delete(field);
      this.rebuild(); this.error = undefined;
    }
    this.status = 'readonly'; this.emit();
  }
  private stop(code: string): void { this.error = settingsError(code); this.status = 'failed'; this.emit(); }
  private async rebase(): Promise<void> {
    const read = await this.port.read();
    if (!validateContract('settingsRead', read)) throw new TypeError('IPC_PAYLOAD_INVALID');
    this.committed = copy(read.value); this.writable = read.writable;
    this.diagnostics = Object.freeze([...read.diagnostics]); this.rebuild();
    if (!read.writable) this.status = 'readonly'; this.emit();
  }
  /** Explicit retry: uncertain requests keep their operationId; definite failures allocate a new one. */
  async retry(): Promise<FlushResult> {
    if (this.running) await this.running;
    if (!this.writable) {
      try { await this.rebase(); } catch { this.stop('SETTINGS_READ_FAILED'); return this.flushResult(); }
    }
    this.status = this.writable ? 'pending' : 'readonly'; this.error = undefined; this.start();
    return this.flush();
  }
  /** Never saves/discards a document or grants permission to quit. The leave coordinator owns drafts. */
  async flush(): Promise<FlushResult> {
    this.start(); while (this.running) await this.running;
    return this.flushResult();
  }
  private flushResult(): FlushResult {
    return this.status === 'saved' ? { status: 'saved' } : { status: this.status === 'pending' ? 'failed' : this.status, ...(this.error ? { error: this.error } : {}) };
  }
}
