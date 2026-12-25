import type { FlushResult } from './service';
import { validateContract } from '../contracts/v03';
import { ReaderFailure } from '../domain/errors';

export type UpdateConnectionMode = 'system' | 'direct';

export interface UpdatePreferencesV1 {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly autoUpdate: boolean;
  readonly connectionMode: UpdateConnectionMode;
}

export interface WriteUpdatePreferencesRequest {
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly autoUpdate: boolean;
  readonly connectionMode: UpdateConnectionMode;
}

export interface UpdatePreferencesPort {
  read(): Promise<UpdatePreferencesV1>;
  write(request: WriteUpdatePreferencesRequest): Promise<UpdatePreferencesV1>;
}

function exactRecord(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function revision(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isConnectionMode(value: unknown): value is UpdateConnectionMode {
  return value === 'system' || value === 'direct';
}

export function isUpdatePreferences(value: unknown): value is UpdatePreferencesV1 {
  return exactRecord(value, ['schemaVersion', 'revision', 'autoUpdate', 'connectionMode'])
    && value.schemaVersion === 1 && revision(value.revision) && typeof value.autoUpdate === 'boolean' && isConnectionMode(value.connectionMode);
}

export function isWriteUpdatePreferencesRequest(value: unknown): value is WriteUpdatePreferencesRequest {
  return exactRecord(value, ['operationId', 'expectedRevision', 'autoUpdate', 'connectionMode'])
    && typeof value.operationId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.operationId)
    && revision(value.expectedRevision) && typeof value.autoUpdate === 'boolean' && isConnectionMode(value.connectionMode);
}

export function nativeUpdatePreferencesPort(invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>): UpdatePreferencesPort {
  async function call(command: string, args?: Record<string, unknown>): Promise<UpdatePreferencesV1> {
    let result: unknown;
    try { result = await invoke(command, args); }
    catch (cause) {
      if (validateContract('error', cause)) throw new ReaderFailure(cause);
      throw cause;
    }
    if (!isUpdatePreferences(result)) throw new TypeError('IPC_PAYLOAD_INVALID');
    return result;
  }
  return {
    read: () => call('read_update_preferences'),
    async write(request) {
      if (!isWriteUpdatePreferencesRequest(request)) throw new TypeError('IPC_PAYLOAD_INVALID');
      return call('write_update_preferences', { request });
    },
  };
}

type Intent =
  | { field: 'autoUpdate'; value: boolean }
  | { field: 'connectionMode'; value: UpdateConnectionMode };
type Status = 'idle' | 'loading' | 'ready' | 'saving' | 'read-failed' | 'write-failed';
interface State {
  readonly confirmed?: UpdatePreferencesV1;
  readonly status: Status;
  readonly errorCode?: string;
}

/** Window-owned persistence. Closing the dialog does not cancel a user's write. */
export class UpdatePreferences {
  private state: State = { status: 'idle' };
  private intent?: Intent;
  private running?: Promise<void>;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly port: UpdatePreferencesPort) {}

  snapshot(): State { return this.state; }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  refresh(): Promise<void> {
    return this.running ?? this.run('loading', () => this.readLatest());
  }

  setAutoUpdate(value: boolean): Promise<void> {
    return this.set('autoUpdate', value);
  }

  setConnectionMode(value: UpdateConnectionMode): Promise<void> {
    return this.set('connectionMode', value);
  }

  private set<K extends Intent['field']>(field: K, value: UpdatePreferencesV1[K]): Promise<void> {
    const confirmed = this.state.confirmed;
    if (this.running || !confirmed) return this.running ?? Promise.resolve();
    if (this.intent !== undefined) {
      this.intent = { field, value } as Intent;
      return this.reconcile();
    }
    if (value === confirmed[field]) return Promise.resolve();
    const intent = this.intent = { field, value } as Intent;
    return this.run('saving', () => this.write(confirmed, intent));
  }

  async retry(): Promise<FlushResult> {
    await this.reconcile();
    return this.flush();
  }

  async flush(): Promise<FlushResult> {
    while (this.intent !== undefined && this.running) await this.running;
    if (this.intent === undefined) return { status: 'saved' };
    return { status: this.state.errorCode === 'SETTINGS_UNCERTAIN' ? 'uncertain' : 'failed' };
  }

  private reconcile(): Promise<void> {
    return this.running ?? this.run(this.intent === undefined ? 'loading' : 'saving', async () => {
      await this.readLatest();
      if (this.state.confirmed && this.intent !== undefined) await this.write(this.state.confirmed, this.intent);
    });
  }

  private run(status: 'loading' | 'saving', action: () => Promise<void>): Promise<void> {
    this.state = { confirmed: this.state.confirmed, status };
    const task = Promise.resolve().then(action).finally(() => {
      this.running = undefined;
      this.emit();
    });
    this.running = task;
    this.emit();
    return task;
  }

  private async readLatest(): Promise<void> {
    try {
      const value = await this.port.read();
      if (!isUpdatePreferences(value)) throw new TypeError('IPC_PAYLOAD_INVALID');
      if (this.intent && value[this.intent.field] === this.intent.value) this.intent = undefined;
      this.state = { confirmed: Object.freeze({ ...value }), status: this.intent === undefined ? 'ready' : 'write-failed' };
    } catch (cause) {
      this.state = { status: 'read-failed', errorCode: cause instanceof ReaderFailure ? cause.error.code : undefined };
    }
  }

  private async write(current: UpdatePreferencesV1, intent: Intent): Promise<void> {
    const autoUpdate = intent.field === 'autoUpdate' ? intent.value : current.autoUpdate;
    const connectionMode = intent.field === 'connectionMode' ? intent.value : current.connectionMode;
    try {
      const result = await this.port.write({
        operationId: crypto.randomUUID(),
        expectedRevision: current.revision,
        autoUpdate,
        connectionMode,
      });
      // The controls only send changes. Same-value writes are native no-ops.
      if (!isUpdatePreferences(result) || result.revision !== current.revision + 1
        || result.autoUpdate !== autoUpdate || result.connectionMode !== connectionMode) {
        throw new TypeError('IPC_PAYLOAD_INVALID');
      }
      this.intent = undefined;
      this.state = { confirmed: Object.freeze({ ...result }), status: 'ready' };
    } catch (cause) {
      this.state = { confirmed: current, status: 'write-failed', errorCode: cause instanceof ReaderFailure ? cause.error.code : 'SETTINGS_UNCERTAIN' };
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try { listener(); } catch (cause) { console.error('Update preferences subscriber failed', cause); }
    }
  }
}
