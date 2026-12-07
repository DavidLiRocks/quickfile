import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { appI18n } from '../i18n/app';
import { I18nService, type MessageParams } from '../i18n/service';
import { updateCatalogs } from './update-messages';
import './app-update.css';

export interface UpdateCloseProof {
  sessionRevision: number;
  settingsRevision: number;
  preferenceRevision: number;
}

interface UpdateState {
  currentVersion: string;
  stateRevision: number;
  manualCheckGeneration: number;
  downloadId: string | null;
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error';
  candidate: { id: string; version: string; notes: string } | null;
  preferences: { revision: number; autoUpdate: boolean } | null;
  startupNotice: string | null;
  error: string | null;
  received: number;
  total: number | null;
  automaticDownload: boolean;
}

const messageFor = (code: string) => {
  switch (code) {
    case 'UPDATE_RATE_LIMIT': return 'update.rateLimit';
    case 'UPDATE_ASSET_MISSING': return 'update.missing';
    case 'UPDATE_NETWORK':
    case 'UPDATE_DOWNLOAD_INTERRUPTED': return 'update.network';
    case 'UPDATE_UNAVAILABLE': return 'update.unavailable';
    case 'UPDATE_RECOVERY_REQUIRED': return 'update.recovery';
    case 'UPDATE_RECOVERED': return 'update.recovered';
    case 'UPDATE_QUICK_LOOK_REGISTRATION': return 'update.extension';
    case 'UPDATE_SIGNATURE_INVALID':
    case 'UPDATE_CODE_SIGNATURE':
    case 'UPDATE_BUNDLE_INVALID':
    case 'UPDATE_ARCHIVE_INVALID':
    case 'UPDATE_ARCHIVE_TOO_LARGE': return 'update.validation';
    case 'UPDATE_DESTINATION_READONLY':
    case 'UPDATE_DESTINATION_UNSUPPORTED': return 'update.destination';
    case 'UPDATE_CANCELLED':
    case 'UPDATE_FINDER_PENDING':
    case 'UPDATE_FINDER_HANDOFF':
    case 'UPDATE_CLOSE_UNSAVED':
    case 'UPDATE_CANDIDATE_EXPIRED': return 'update.deferred';
    default: return 'update.failed';
  }
};

export class AppUpdate {
  private readonly i18n = new I18nService({ languages: ['en'], catalogs: updateCatalogs });
  private readonly panel = document.createElement('section');
  private readonly heading = document.createElement('h2');
  private readonly currentVersion = document.createElement('p');
  private readonly progress = document.createElement('progress');
  private readonly status = document.createElement('p');
  private readonly notes = document.createElement('p');
  private readonly notice = document.createElement('p');
  private readonly actions = document.createElement('div');
  private readonly cleanups: UnlistenFn[] = [];
  private state?: UpdateState;
  private visible = false;
  private suspended = false;
  private disposed = false;
  private actionError?: string;
  private busy = false;

  constructor(parent: HTMLElement) {
    this.panel.className = 'qf-app-update';
    this.panel.hidden = true;
    this.heading.id = 'qf-app-update-title';
    this.panel.setAttribute('aria-labelledby', this.heading.id);
    this.progress.setAttribute('aria-labelledby', this.heading.id);
    this.currentVersion.className = 'qf-app-update-current-version';
    this.notes.className = 'qf-app-update-notes';
    this.status.setAttribute('role', 'status');
    this.panel.append(this.heading, this.currentVersion, this.status, this.progress, this.notes, this.notice, this.actions);
    parent.append(this.panel);
    const localize = () => {
      const { locale } = appI18n.snapshot();
      void this.i18n.setPreference(locale);
      this.render();
    };
    this.cleanups.push(appI18n.subscribe(localize));
    localize();
  }

  async start(): Promise<void> {
    const unlisten = await listen<UpdateState>('quickfile:update-state', event => this.receive(event.payload));
    if (this.disposed) { unlisten(); return; }
    this.cleanups.push(unlisten);
    this.receive(await invoke<UpdateState>('read_update_state'));
    await invoke('start_app_updater');
  }

  get preferenceRevision(): number | undefined { return this.state?.preferences?.revision; }

  setClosing(closing: boolean): void {
    this.suspended = closing;
    this.render();
  }

  closeFailed(code: string): void {
    this.actionError = code;
    this.visible = true;
    this.render();
  }

  dispose(): void {
    this.disposed = true;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.i18n.dispose();
    this.panel.remove();
  }

  private text(key: string, params?: MessageParams): string {
    return (key === 'update.check' ? appI18n : this.i18n).message(key, params);
  }

  private receive(next: UpdateState): void {
    if (this.disposed || this.state && next.stateRevision <= this.state.stateRevision) return;
    const previous = this.state;
    this.state = next;
    if (next.manualCheckGeneration > (previous?.manualCheckGeneration ?? 0)) {
      this.visible = true;
      this.actionError = undefined;
    }
    if ((next.candidate && next.candidate.id !== previous?.candidate?.id) || next.startupNotice && next.startupNotice !== previous?.startupNotice) {
      this.visible = true;
    }
    this.render();
  }

  private button(key: string, run: () => void, disabled = false): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = this.text(key);
    button.disabled = disabled;
    button.addEventListener('click', run);
    return button;
  }

  private run(command: string, args: Record<string, unknown> = {}): void {
    if (this.busy) return;
    this.actionError = undefined;
    this.busy = true;
    this.render();
    void invoke(command, args).catch((cause: unknown) => {
      this.actionError = typeof cause === 'string' ? cause : 'UPDATE_FAILED';
    }).finally(() => { this.busy = false; this.render(); });
  }

  private render(): void {
    const state = this.state;
    this.panel.hidden = !this.visible || this.suspended || !state;
    if (this.panel.hidden || !state) return;
    const candidate = state.candidate;
    const title = candidate ? this.text('update.version', { version: candidate.version }) : this.text('update.title');
    if (this.heading.textContent !== title) this.heading.textContent = title;
    const currentVersion = this.text('update.currentVersion', { version: state.currentVersion });
    if (this.currentVersion.textContent !== currentVersion) this.currentVersion.textContent = currentVersion;
    const code = this.actionError ?? state.error;
    this.notice.hidden = !state.startupNotice;
    this.notice.textContent = state.startupNotice ? this.text(messageFor(state.startupNotice)) : '';
    const key = code ? messageFor(code) : `update.${state.phase}`;
    const status = state.phase !== 'available' && state.phase !== 'idle' || code ? this.text(key) : '';
    if (this.status.textContent !== status) this.status.textContent = status;
    this.status.hidden = !status;
    this.notes.hidden = !candidate?.notes;
    if (this.notes.textContent !== (candidate?.notes ?? '')) this.notes.textContent = candidate?.notes ?? '';
    this.progress.hidden = state.phase !== 'downloading';
    if (state.total && state.phase === 'downloading') { this.progress.max = state.total; this.progress.value = state.received; }
    else this.progress.removeAttribute('value');

    const operation = () => ({ operationId: crypto.randomUUID() });
    const working = ['checking', 'installing'].includes(state.phase);
    const keys = [
      candidate && (['available', 'error'].includes(state.phase)
        || state.automaticDownload && ['downloading', 'verifying'].includes(state.phase)) ? 'download' : '',
      candidate && state.phase === 'ready' && state.downloadId ? 'restart' : '',
      !working && (state.phase === 'error' || !state.candidate || state.startupNotice === 'UPDATE_QUICK_LOOK_REGISTRATION') ? 'check' : '',
      candidate || code || state.startupNotice ? 'release' : '',
      'later',
    ].filter(Boolean);
    // Progress events must preserve focus and selectable release notes.
    const signature = JSON.stringify([keys, candidate?.id, state.downloadId, this.busy, appI18n.snapshot().locale]);
    if (this.actions.dataset.signature === signature) return;
    this.actions.dataset.signature = signature;
    const commands: Record<string, () => void> = {
      download: () => this.run('download_app_update', { ...operation(), candidateId: candidate?.id }),
      restart: () => this.run('request_update_restart', { ...operation(), candidateId: candidate?.id, downloadId: state.downloadId }),
      check: () => this.run('check_app_update', operation()),
      release: () => this.run('open_update_release'),
      later: () => { this.visible = false; this.render(); },
    };
    this.actions.replaceChildren(...keys.map(key => this.button(`update.${key}`, commands[key], this.busy && key !== 'later')));
  }
}
