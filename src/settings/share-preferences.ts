import { validateContract } from '../contracts/v03';
import { ReaderFailure } from '../domain/errors';
import type { FlushResult } from './service';

export interface SharePreferencesV1 {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly enabled: boolean;
  readonly executeImmediately: boolean;
}

export interface WriteSharePreferencesRequest {
  readonly operationId: string;
  readonly expectedRevision: number;
  readonly enabled: boolean;
  readonly executeImmediately: boolean;
}

export interface SharePreferencesPort {
  read(): Promise<SharePreferencesV1>;
  write(request: WriteSharePreferencesRequest): Promise<SharePreferencesV1>;
}

function preferenceRecord(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isRevision(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isSharePreferences(value: unknown): value is SharePreferencesV1 {
  return preferenceRecord(value, ['schemaVersion', 'revision', 'enabled', 'executeImmediately'])
    && value.schemaVersion === 1 && isRevision(value.revision) && typeof value.enabled === 'boolean' && typeof value.executeImmediately === 'boolean';
}

export function isWriteSharePreferencesRequest(value: unknown): value is WriteSharePreferencesRequest {
  return preferenceRecord(value, ['operationId', 'expectedRevision', 'enabled', 'executeImmediately'])
    && typeof value.operationId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.operationId)
    && isRevision(value.expectedRevision) && typeof value.enabled === 'boolean' && typeof value.executeImmediately === 'boolean';
}

export function nativeSharePreferencesPort(invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>): SharePreferencesPort {
  async function call(command: string, args?: Record<string, unknown>): Promise<SharePreferencesV1> {
    let result: unknown;
    try { result = await invoke(command, args); }
    catch (cause) {
      if (validateContract('error', cause)) throw new ReaderFailure(cause);
      throw cause;
    }
    if (!isSharePreferences(result)) throw new TypeError('IPC_PAYLOAD_INVALID');
    return result;
  }
  return {
    read: () => call('read_share_preferences'),
    async write(request) {
      if (!isWriteSharePreferencesRequest(request)) throw new TypeError('IPC_PAYLOAD_INVALID');
      return call('write_share_preferences', { request });
    },
  };
}

type Intent = { field: 'enabled' | 'executeImmediately'; value: boolean };
type Status = 'idle' | 'loading' | 'ready' | 'saving' | 'read-failed' | 'write-failed';
export interface SharePreferencesState {
  readonly status: Status;
  readonly confirmed?: SharePreferencesV1;
  /** Displayed immediately. An outstanding choice remains visible while it awaits retry. */
  readonly enabled?: boolean;
  readonly executeImmediately?: boolean;
  /** Opt-out takes effect immediately. Opt-in requires a confirmed write. */
  readonly active: boolean;
  /** Only present when an Agent run may be offered. Revision 0 is valid. */
  readonly runRevision?: number;
  readonly errorCode?: string;
}

/** One instance per window. A write belongs to the window even when Settings closes. */
export class SharePreferences {
  private state: SharePreferencesState = { status: 'idle', active: false };
  private intent?: Intent;
  private running?: Promise<void>;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly port: SharePreferencesPort) {}

  snapshot(): SharePreferencesState { return this.state; }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  refresh(): Promise<void> {
    return this.running ?? this.run('loading', async () => { await this.read(); });
  }

  setEnabled(value: boolean): Promise<void> { return this.set('enabled', value); }
  setExecuteImmediately(value: boolean): Promise<void> { return this.set('executeImmediately', value); }

  private set(field: Intent['field'], value: boolean): Promise<void> {
    if (this.running) return this.running;
    const { confirmed, status } = this.state;
    if (status !== 'ready' || !confirmed || value === confirmed[field]) return Promise.resolve();
    const intent = this.intent = { field, value };
    return this.run('saving', () => this.write(confirmed, intent));
  }

  async retry(): Promise<FlushResult> {
    await (this.running ?? this.run(this.intent === undefined ? 'loading' : 'saving', async () => {
      const current = await this.read();
      if (current && this.intent !== undefined) await this.write(current, this.intent);
    }));
    return this.flush();
  }

  async flush(): Promise<FlushResult> {
    while (this.intent !== undefined && this.running) await this.running;
    if (this.intent === undefined) return { status: 'saved' };
    return { status: this.state.errorCode === 'SETTINGS_UNCERTAIN' ? 'uncertain' : 'failed' };
  }

  private run(status: 'loading' | 'saving', action: () => Promise<void>): Promise<void> {
    const task = Promise.resolve().then(action).finally(() => {
      this.running = undefined;
      this.emit();
    });
    this.running = task;
    this.setState(status, this.state.confirmed, this.state.errorCode);
    this.emit();
    return task;
  }

  private async read(): Promise<SharePreferencesV1 | undefined> {
    try {
      const result = await this.port.read();
      if (!isSharePreferences(result)) throw new TypeError('IPC_PAYLOAD_INVALID');
      const current = Object.freeze({ ...result });
      if (this.intent && current[this.intent.field] === this.intent.value) this.intent = undefined;
      if (this.intent === undefined) this.setState('ready', current);
      else this.setState('write-failed', current, this.state.errorCode);
      return current;
    } catch (cause) {
      this.setState('read-failed', undefined, cause instanceof ReaderFailure ? cause.error.code : undefined);
    }
  }

  private async write(current: SharePreferencesV1, intent: Intent): Promise<void> {
    const enabled = intent.field === 'enabled' ? intent.value : current.enabled;
    const executeImmediately = intent.field === 'executeImmediately' ? intent.value : current.executeImmediately;
    try {
      const result = await this.port.write({ operationId: crypto.randomUUID(), expectedRevision: current.revision, enabled, executeImmediately });
      if (!isSharePreferences(result) || result.revision !== current.revision + 1 || result.enabled !== enabled || result.executeImmediately !== executeImmediately) {
        throw new TypeError('IPC_PAYLOAD_INVALID');
      }
      this.intent = undefined;
      this.setState('ready', Object.freeze({ ...result }));
    } catch (cause) {
      this.setState('write-failed', current, cause instanceof ReaderFailure ? cause.error.code : 'SETTINGS_UNCERTAIN');
    }
  }

  private setState(status: Status, confirmed?: SharePreferencesV1, errorCode?: string): void {
    const enabled = this.intent?.field === 'enabled' ? this.intent.value : confirmed?.enabled;
    const executeImmediately = this.intent?.field === 'executeImmediately' ? this.intent.value : confirmed?.executeImmediately;
    const active = enabled === true && confirmed?.enabled === true;
    const runRevision = active && status === 'ready' && confirmed.executeImmediately ? confirmed.revision : undefined;
    this.state = Object.freeze({ status, confirmed, enabled, active, executeImmediately, runRevision, errorCode });
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch (cause) { console.error('Share preferences subscriber failed', cause); }
    }
  }
}
