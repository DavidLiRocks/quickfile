import { appI18n, uiText } from '../i18n/app';
import type { SettingsExitChoice } from '../settings/exit';
/** Preference-only decision. It grants no document discard or native exit. */
export function chooseSettingsExit(): Promise<SettingsExitChoice> {
  const dialog = document.createElement('dialog'); dialog.className = 'rw-dialog';
  const title = document.createElement('h2'), hint = document.createElement('p'), actions = document.createElement('div');
  title.id = `settings-exit-${crypto.randomUUID()}`; dialog.setAttribute('aria-labelledby', title.id); actions.className = 'rw-dialog-actions';
  const choices = [
    { key: 'common.retry', value: 'retry' }, { key: 'settings.sessionOnly', value: 'session' }, { key: 'common.cancel', value: 'cancel' },
  ] as const;
  const buttons = choices.map(() => { const button = document.createElement('button'); button.type = 'button'; actions.append(button); return button; });
  dialog.append(title, hint, actions); document.body.append(dialog);
  const render = () => { title.textContent = uiText('settings.quitTitle'); hint.textContent = uiText('settings.quitHint');
    dialog.dir = appI18n.snapshot().direction; choices.forEach((choice, index) => { buttons[index].textContent = uiText(choice.key); }); };
  render(); const unsubscribe = appI18n.subscribe(render);
  return new Promise(resolve => {
    let done = false;
    const finish = (choice: SettingsExitChoice) => { if (done) return; done = true; unsubscribe(); if (dialog.open) dialog.close(); dialog.remove(); resolve(choice); };
    choices.forEach((choice, index) => buttons[index].addEventListener('click', () => finish(choice.value)));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish('cancel'); });
    dialog.addEventListener('close', () => finish('cancel'));
    try { dialog.showModal(); buttons[2].focus(); } catch { finish('cancel'); }
  });
}
