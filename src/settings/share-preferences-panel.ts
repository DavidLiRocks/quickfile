import type { I18nService } from '../i18n/service';
import type { SharePreferences } from './share-preferences';

export function createSharePreferencesPanel(host: HTMLElement, i18n: I18nService, preferences: SharePreferences) {
  const doc = host.ownerDocument;
  const group = doc.createElement('div');
  group.className = 'qf-settings-group';
  const row = doc.createElement('div');
  row.className = 'qf-settings-row';
  const copy = doc.createElement('div');
  const label = doc.createElement('label');
  const hint = doc.createElement('p');
  const checkbox = doc.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = host.id + '-execute-immediately';
  checkbox.className = 'qf-settings-checkbox';
  label.htmlFor = checkbox.id;
  hint.id = checkbox.id + '-hint';
  checkbox.setAttribute('aria-describedby', hint.id);
  checkbox.addEventListener('click', event => {
    if (checkbox.getAttribute('aria-disabled') === 'true') event.preventDefault();
  });
  checkbox.addEventListener('change', () => { void preferences.setExecuteImmediately(checkbox.checked); });

  copy.append(label, hint);
  row.append(copy, checkbox);
  group.append(row);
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

  function render(): void {
    const state = preferences.snapshot();
    const failed = state.status === 'read-failed' || state.status === 'write-failed';
    const busy = state.status === 'saving' || state.status === 'loading';
    checkbox.checked = state.executeImmediately === true;
    checkbox.indeterminate = state.executeImmediately === undefined;
    checkbox.disabled = state.executeImmediately === undefined;
    checkbox.setAttribute('aria-disabled', String(state.status !== 'ready'));
    label.textContent = i18n.message('settings.executeImmediately');
    hint.textContent = i18n.message('settings.executeImmediatelyHint');
    const message = {
      idle: '',
      loading: 'settings.sharePreferencesReading',
      ready: state.confirmed?.revision ? 'settings.saved' : '',
      saving: 'settings.pending',
      'read-failed': state.errorCode === 'SETTINGS_VERSION' ? 'error.settings_version' : 'settings.sharePreferencesReadFailed',
      'write-failed': 'settings.sharePreferencesWriteFailed',
    }[state.status];
    const text = message ? i18n.message(message) : '';
    if (status.textContent !== text) status.textContent = text;
    const retryFocused = doc.activeElement === retry;
    const showRetry = failed || busy && retryFocused;
    if (!showRetry && retryFocused) checkbox.focus();
    retry.hidden = !showRetry;
    retry.setAttribute('aria-disabled', String(busy));
    retry.textContent = i18n.message('common.retry');
  }

  render();
  return { render, dispose: preferences.subscribe(render) };
}
