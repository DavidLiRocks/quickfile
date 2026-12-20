import type { I18nService } from '../i18n/service';
import type { SettingsDialogOptions } from './dialog';

const SAVING_HINT_DELAY_MS = 400;

export function createSharePreferencesPanel(host: HTMLElement, i18n: I18nService, preferences: NonNullable<SettingsDialogOptions['sharePreferences']>) {
  const doc = host.ownerDocument;
  const group = doc.createElement('div');
  group.className = 'qf-settings-group';
  function option(id: string, onChange: (checked: boolean) => void) {
    const row = doc.createElement('div');
    row.className = 'qf-settings-row';
    const copy = doc.createElement('div');
    const label = doc.createElement('label');
    const hint = doc.createElement('p');
    const checkbox = doc.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = host.id + '-' + id;
    checkbox.className = 'qf-settings-switch';
    checkbox.setAttribute('role', 'switch');
    label.htmlFor = checkbox.id;
    hint.id = checkbox.id + '-hint';
    checkbox.setAttribute('aria-describedby', hint.id);
    checkbox.addEventListener('click', event => {
      if (checkbox.getAttribute('aria-disabled') === 'true') event.preventDefault();
    });
    checkbox.addEventListener('change', () => onChange(checkbox.checked));
    copy.append(label, hint);
    row.append(copy, checkbox);
    group.append(row);
    return { label, hint, checkbox };
  }
  const beta = option('enabled', value => { void preferences.setEnabled(value); });
  const execution = option('execute-immediately', value => { void preferences.setExecuteImmediately(value); });
  const feedback = doc.createElement('div');
  feedback.className = 'qf-settings-preference-result';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const retry = doc.createElement('button');
  retry.type = 'button';
  retry.className = 'qf-settings-retry';
  retry.addEventListener('click', () => {
    if (retry.getAttribute('aria-disabled') !== 'true') void preferences.retry();
  });
  feedback.append(status, retry);
  host.append(group, feedback);

  let savingTimer: ReturnType<typeof setTimeout> | undefined;
  let showSaving = false;

  function render(): void {
    const state = preferences.snapshot();
    const failed = state.status === 'read-failed' || state.status === 'write-failed';
    const busy = state.status === 'saving' || state.status === 'loading';
    beta.checkbox.checked = state.enabled === true;
    beta.checkbox.disabled = state.enabled === undefined;
    beta.checkbox.setAttribute('aria-disabled', String(state.status !== 'ready'));
    beta.label.textContent = i18n.message('settings.enableShareWith');
    beta.hint.textContent = i18n.message('settings.enableShareWithHint');
    execution.checkbox.checked = state.executeImmediately === true;
    execution.checkbox.indeterminate = state.executeImmediately === undefined;
    execution.checkbox.disabled = !state.active;
    execution.checkbox.setAttribute('aria-disabled', String(!state.active || state.status !== 'ready'));
    execution.label.textContent = i18n.message('settings.executeImmediately');
    execution.hint.textContent = i18n.message('settings.executeImmediatelyHint');
    if (state.status !== 'saving') {
      clearTimeout(savingTimer);
      savingTimer = undefined;
      showSaving = false;
    } else if (savingTimer === undefined && !showSaving) {
      savingTimer = setTimeout(() => {
        savingTimer = undefined;
        showSaving = true;
        render();
      }, SAVING_HINT_DELAY_MS);
    }
    const message = {
      idle: '',
      loading: 'settings.sharePreferencesReading',
      ready: '',
      saving: showSaving ? 'settings.pending' : '',
      'read-failed': state.errorCode === 'SETTINGS_VERSION' ? 'error.settings_version' : 'settings.sharePreferencesReadFailed',
      'write-failed': 'settings.sharePreferencesWriteFailed',
    }[state.status];
    const text = message ? i18n.message(message) : '';
    if (status.textContent !== text) status.textContent = text;
    const retryFocused = doc.activeElement === retry;
    const showRetry = failed || busy && retryFocused;
    if (!showRetry && retryFocused) beta.checkbox.focus();
    retry.hidden = !showRetry;
    retry.setAttribute('aria-disabled', String(busy));
    retry.textContent = i18n.message('common.retry');
  }

  render();
  const unsubscribe = preferences.subscribe(render);
  return { render, dispose() { clearTimeout(savingTimer); unsubscribe(); } };
}
