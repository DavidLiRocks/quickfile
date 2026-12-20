import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { appI18n } from '../i18n/app';
import { I18nService, type MessageParams } from '../i18n/service';
import { updateCatalogs } from './update-messages';
import { appTheme } from '../settings/environment';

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
  candidate: { id: string; version: string; notes: string; published: number | null } | null;
  preferences: { revision: number; autoUpdate: boolean; connectionMode: 'system' | 'direct' } | null;
  startupNotice: string | null;
  error: string | null;
  received: number;
  total: number | null;
  automaticDownload: boolean;
  automaticPending: boolean;
  suppressed: boolean;
}

const messageFor = (code: string) => {
  switch (code) {
    case 'UPDATE_REMINDER_FAILED': return 'update.reminderFailed';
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

type Action = 'download' | 'restart' | 'check' | 'release' | 'close' | 'skip' | 'later' | 'cancel' | 'toggle';
interface Intent { id: number; action: Action }
interface Button { action: Action; label: string; primary?: boolean }
export interface UpdatePresentation {
  id: number;
  sequence: number;
  dark: boolean;
  compact: boolean;
  title: string;
  focus: boolean;
  content: {
    locale: string;
    direction: 'ltr' | 'rtl';
    heading: string;
    current: string;
    status: string;
    notice: string;
    notes: string;
    version: string;
    date: string;
    progress: number | null;
    size: string;
    future?: { checked: boolean; label: string };
    buttons: Button[];
    busy: boolean;
  };
}

function shouldNotify(state: UpdateState): boolean {
  if (!state.candidate || state.suppressed) return false;
  return state.phase === 'available' && !state.automaticPending
    || state.phase === 'ready' && state.automaticDownload;
}

const transferring = (state: UpdateState) => state.phase === 'downloading' || state.phase === 'verifying';

/** Main-window owner. The secondary window has no access to documents, settings
 * commands or the close gate. Never re-open a minimized window on progress. */
export class AppUpdate {
  private readonly i18n = new I18nService({ languages: ['en'], catalogs: updateCatalogs });
  private readonly cleanups: UnlistenFn[] = [];
  private readonly prompted = new Set<string>();
  private state?: UpdateState;
  private visible = false;
  private compact = false;
  private suspended = false;
  private disposed = false;
  private busy = false;
  private focus = false;
  private id = 0;
  private sequence = 0;
  private actionError?: string;
  private published = false;
  private pending = Promise.resolve();

  constructor(private readonly refreshPreferences: () => Promise<void> | undefined) {
    const localize = () => {
      void this.i18n.setPreference(appI18n.snapshot().locale);
      this.render();
    };
    this.cleanups.push(appI18n.subscribe(localize), appTheme.subscribe(() => this.render()));
    localize();
  }

  async start(): Promise<void> {
    const actions = await listen<Intent>('quickfile:update-action', event => void this.act(event.payload));
    if (this.disposed) { actions(); return; }
    this.cleanups.push(actions);
    const unlisten = await listen<UpdateState>('quickfile:update-state', event => this.receive(event.payload));
    if (this.disposed) { unlisten(); return; }
    this.cleanups.push(unlisten);
    this.receive(await invoke<UpdateState>('read_update_state'));
    if (!this.disposed) await invoke('start_app_updater');
  }

  get preferenceRevision(): number | undefined { return this.state?.preferences?.revision; }

  setClosing(closing: boolean): void {
    if (this.suspended && !closing && this.visible) this.id++;
    this.suspended = closing;
    this.render();
  }

  closeFailed(code: string): void {
    this.actionError = code;
    this.show(false, true);
    this.render();
  }

  dispose(): void {
    this.disposed = true;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.i18n.dispose();
    this.render();
  }

  private show(compact: boolean, focus: boolean): void {
    this.visible = true;
    this.compact = compact;
    this.focus = focus;
    this.id++;
  }

  private receive(next: UpdateState): void {
    if (this.disposed || this.state && next.stateRevision <= this.state.stateRevision) return;
    const previous = this.state;
    this.state = next;
    const manual = next.manualCheckGeneration > (previous?.manualCheckGeneration ?? 0);
    const notice = next.startupNotice && next.startupNotice !== previous?.startupNotice;
    const version = next.candidate?.version;
    if (manual || notice) {
      this.actionError = undefined;
      this.show(transferring(next), manual);
    } else if (this.visible) {
      if (next.candidate?.id !== previous?.candidate?.id) {
        this.actionError = undefined;
        this.id++;
      }
      if (transferring(next)) this.compact = true;
      if (!next.candidate || next.phase === 'available' || next.phase === 'checking') this.compact = false;
      if (next.phase === 'available' && next.suppressed && previous?.downloadId) this.visible = false;
    } else if (version && shouldNotify(next) && !this.prompted.has(version)) {
      this.show(false, false);
    }
    if (this.visible && version && ['ready', 'available'].includes(next.phase)) this.prompted.add(version);
    this.render();
  }

  private async act({ id, action }: Intent): Promise<void> {
    const state = this.state;
    if (!state || this.disposed || this.suspended || !this.visible || this.busy || id !== this.id) return;
    const { candidate, downloadId, preferences } = state;
    const candidateId = candidate?.id;
    const operationId = crypto.randomUUID();
    const content = this.content(state);
    if (action === 'close') {
      if (!this.compact || state.phase === 'error') { this.visible = false; this.render(); }
      return;
    }
    // A cancel click may arrive immediately after verification finished.
    const justReady = action === 'cancel' && this.compact && state.phase === 'ready';
    if (!justReady && (action === 'toggle' ? !content.future : !content.buttons.some(button => button.action === action))) return;
    this.busy = true;
    this.actionError = undefined;
    this.render();
    try {
      switch (action) {
        case 'toggle':
          if (preferences) {
            await invoke('write_update_preferences', { futureFor: candidateId,
              request: {
                operationId,
                expectedRevision: preferences.revision,
                autoUpdate: !preferences.autoUpdate,
                connectionMode: preferences.connectionMode,
              } });
            await this.refreshPreferences();
          }
          break;
        case 'download':
          await invoke('download_app_update', { operationId, candidateId });
          break;
        case 'restart':
          await invoke('request_update_restart', { operationId, candidateId, downloadId });
          break;
        case 'check': await invoke('check_app_update', { operationId }); break;
        case 'release': await invoke('open_update_release'); break;
        case 'cancel':
        case 'later':
        case 'skip':
          await invoke('dismiss_app_update', { action, candidateId, downloadId });
          if (id === this.id) this.visible = false;
          break;
      }
    } catch (cause) {
      this.actionError = action === 'toggle' ? 'UPDATE_PREFERENCE_FAILED'
        : typeof cause === 'string' ? cause : 'UPDATE_FAILED';
      this.visible = true;
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private text(key: string, params?: MessageParams): string {
    return this.i18n.message('update.' + key, params);
  }

  private content(state: UpdateState): UpdatePresentation['content'] {
    const { locale, direction } = appI18n.snapshot();
    const { candidate, phase, preferences } = state;
    const available = !!candidate && phase === 'available';
    const ready = !!candidate && phase === 'ready';
    const code = this.actionError ?? state.error;
    const error = code === 'UPDATE_PREFERENCE_FAILED' ? appI18n.message('settings.updatePreferencesWriteFailed')
      : code ? this.i18n.message(messageFor(code)) : '';
    const buttons: Button[] = [];
    const add = (action: Action, label: string, primary = false) => buttons.push({ action, label, primary });
    if (state.startupNotice === 'UPDATE_QUICK_LOOK_REGISTRATION' && (available || ready) && !this.compact) {
      add('check', appI18n.message('update.check'));
    }
    if (transferring(state)) {
      add('cancel', appI18n.message('common.cancel'));
    } else if (available || ready) {
      if (!this.compact) {
        add('skip', this.text('skip'));
        if (available) add('later', this.text('later'));
        else add('close', this.text('onQuit'));
      }
      if (available) add('download', this.text('download'), true);
      if (ready && state.downloadId) add('restart', this.text('restart'), true);
    } else {
      if (code || state.startupNotice) add('release', this.text('release'));
      add('close', appI18n.message('common.close'));
      if (phase === 'error' && candidate && !['UPDATE_DESTINATION_READONLY', 'UPDATE_DESTINATION_UNSUPPORTED',
        'UPDATE_RECOVERY_REQUIRED'].includes(code ?? '')) add('download', this.text('retry'), true);
      else if (phase !== 'checking' && phase !== 'installing') add('check', appI18n.message('update.check'), true);
    }
    const version = candidate?.version ?? '';
    const heading = this.compact ? this.text(ready ? 'readyShort' : phase === 'error' ? 'failedShort' : phase)
      : candidate && (available || ready) ? this.text(ready ? 'readyVersion' : 'version', { version }) : this.text('title');
    const status = error || (this.compact ? ''
      : available ? this.text('question') : phase === 'idle' ? '' : this.text(phase));
    const mb = (bytes: number) => this.i18n.number(bytes / 1_000_000, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' MB';
    const size = phase === 'downloading' ? mb(state.received) + (state.total ? ' / ' + mb(state.total) : '') : '';
    return {
      locale, direction, heading, status, size, buttons, busy: this.busy,
      current: this.text('currentVersion', { version: state.currentVersion }),
      notice: state.startupNotice ? this.i18n.message(messageFor(state.startupNotice)) : '',
      notes: this.compact ? '' : candidate?.notes ?? '', version,
      date: candidate?.published ? new Date(candidate.published * 1000).toLocaleDateString(locale,
        { year: 'numeric', month: 'short', day: 'numeric' }) : '',
      progress: ready ? 1 : phase === 'downloading' && state.total ? Math.min(1, state.received / state.total) : null,
      future: available && preferences ? { checked: preferences.autoUpdate, label: this.text('future') } : undefined,
    };
  }

  private render(): void {
    let view: UpdatePresentation | null = null;
    if (this.visible && !this.suspended && !this.disposed && this.state) {
      view = { id: this.id, sequence: ++this.sequence, dark: appTheme.snapshot().effective === 'dark',
        compact: this.compact, title: this.compact ? this.text('updating') : '', focus: this.focus,
        content: this.content(this.state) };
    } else if (!this.published) return;
    this.published = !!view;
    // Serialize lazy creation, updates and hide. Coalesce progress while a
    // window is being created, without losing the last state or a close.
    this.pending = this.pending.then(async () => {
      if (view && (view.sequence !== this.sequence || !this.published)) return;
      await invoke('publish_update_window', { view });
    }).catch(cause => console.error('QuickFile update window', cause));
  }
}
