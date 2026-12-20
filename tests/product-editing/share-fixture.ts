import type { ShareDependencies, SharePlan, SharePort, ShareResult, ShareTarget } from '../../src/share/flow';
import { shareText } from '../../src/share/messages';
import { SharePreferences, type SharePreferencesV1 } from '../../src/settings/share-preferences';

const feishu: ShareTarget = { id: 'feishu', get name() { return shareText('feishu'); }, group: 'message' };
const teams: ShareTarget = { id: 'teams', name: 'Microsoft Teams', group: 'message' };
const wechat: ShareTarget = { id: 'wechat', get name() { return shareText('wechat'); }, group: 'message' };
const devMessage: ShareTarget = { id: 'message', name: 'Fixture Messenger', group: 'message' };
const devAgent: ShareTarget = { id: 'agent', name: 'Fixture Agent', group: 'agents' };
const draftOnly: ShareTarget = { id: 'draft', name: 'Fixture Draft Agent', group: 'agents' };
const codex: ShareTarget = { id: 'codex', name: 'Codex', group: 'agents' };
const params = new URLSearchParams(location.search);
let stored: SharePreferencesV1 = { schemaVersion: 1, revision: 0, enabled: params.get('share') === 'enabled', executeImmediately: true };
let readFailed = false;
let writeWait: Promise<void> | undefined;
let releaseWrite: (() => void) | undefined;
export const preferences = new SharePreferences({
  async read() { if (readFailed) throw new Error('Synthetic preference read failure'); return stored; },
  async write(request) {
    await writeWait;
    if (request.expectedRevision !== stored.revision) throw new Error('Synthetic revision conflict');
    return stored = { schemaVersion: 1, revision: stored.revision + 1, enabled: request.enabled, executeImmediately: request.executeImmediately };
  },
});
let discovery: Awaited<ReturnType<SharePort['discover']>> = { targets: [devMessage, devAgent, draftOnly], partial: false };
let result: ShareResult | 'transport-error' = { state: 'accepted' };
let status: ShareResult = { state: 'accepted' };
let prepareWait: Promise<void> | undefined;
let releasePrepare: (() => void) | undefined;
let settingsFail = false;
let submitWait: Promise<void> | undefined;
let releaseSubmit: (() => void) | undefined;
let discoverWait: Promise<void> | undefined;
let releaseDiscover: (() => void) | undefined;
const calls = { discover: 0, settings: 0, prepared: [] as string[], submitted: [] as Parameters<SharePlan['submit']>[0][], checked: [] as string[] };
const outputs = new Map<string, string>();
const releasedResults: string[] = [];
const openedCodexChats: string[] = [];

export const shareDependencies: ShareDependencies = {
  preferences,
  port: {
    async discover() { calls.discover++; const reply = discovery; await discoverWait; return reply; },
    async weChatServiceAvailable() {
      return discovery.targets.includes(wechat);
    },
    async openWeChatSettings() {
      calls.settings++;
      if (settingsFail) throw new Error('Synthetic settings failure');
    },
    async prepare(file, target) {
      calls.prepared.push(file.documentId);
      await prepareWait;
      const limits = { messageBytes: 256, selectionBytes: 64 * 1024 };
      const actions: SharePlan['actions'] = target === wechat || target === feishu || target === teams ? { compose: { messageBytes: 0, selectionBytes: 0 } } :
        target === devMessage ? { compose: limits } :
        target === draftOnly ? { draft: limits, run: 'targetUnsupported' } : { run: limits, draft: limits };
      return {
        actions,
        async submit(input) {
          calls.submitted.push(input);
          await submitWait;
          if (result === 'transport-error') throw new Error('Fixture lost response');
          return result;
        },
      };
    },
    async status(operationId) { calls.checked.push(operationId); return status; },
  },
};

export function queuedShareDependencies(source: (baseVersion: string) => string | undefined): ShareDependencies {
  const port: SharePort = {
    ...shareDependencies.port,
    async prepare(file, target, signal) {
      const plan = await shareDependencies.port.prepare(file, target, signal);
      if (!('submit' in plan)) return plan;
      return { ...plan, async submit(input) {
        if (input.sourceBaseVersion) queueInputs.push(source(input.sourceBaseVersion));
        return plan.submit(input);
      } };
    },
    async readAgentResult(token) {
      const output = outputs.get(token);
      return output === undefined ? undefined : new TextEncoder().encode(output);
    },
    async releaseAgentResult(token) {
      releasedResults.push(token);
      outputs.delete(token);
    },
    async openCodexChat(threadId) { openedCodexChats.push(threadId); },
  };
  return { preferences, port };
}
const queueInputs: (string | undefined)[] = [];

let settingsDialog: import('../../src/settings/dialog').SettingsDialog | undefined;
export const shareTest = {
  async openSettings() {
    if (!settingsDialog) {
      const [{ SettingsDialog }, { SettingsService }, { DEFAULT_SETTINGS }, { appI18n }] = await Promise.all([
        import('../../src/settings/dialog'), import('../../src/settings/service'), import('../../src/contracts/v03'), import('../../src/i18n/app'),
      ]);
      const settings = await SettingsService.load({
        read: async () => ({ value: DEFAULT_SETTINGS, writable: true, diagnostics: [] }),
        write: async request => ({ ...request.value, revision: request.expectedRevision + 1 }),
      });
      settingsDialog = new SettingsDialog({
        parent: document.body, settings, i18n: appI18n, sharePreferences: preferences,
        async beforeOpen() {}, modalChanged() {}, fallbackFocus: () => document.querySelector('.sidebar-toggle'),
      });
    }
    await settingsDialog.open('share-with');
  },
  setEnabled(value: boolean) { return preferences.setEnabled(value); },
  calls: () => structuredClone(calls),
  holdSettings() { writeWait = new Promise(resolve => { releaseWrite = resolve; }); },
  releaseSettings() { releaseWrite?.(); writeWait = undefined; },
  bumpSettingsRevision() { stored = { ...stored, revision: stored.revision + 1 }; },
  settings(value: boolean) { void preferences.setExecuteImmediately(value); },
  failSettingsRead(fail: boolean) { readFailed = fail; return preferences.refresh(); },
  result(value: typeof result) { result = value; },
  receipt(value: ShareResult) { status = value; },
  output(token: string, text: string) { outputs.set(token, text); },
  releasedResults: () => [...releasedResults],
  openedCodexChats: () => [...openedCodexChats],
  queueInputs: () => [...queueInputs],
  holdPrepare() { prepareWait = new Promise(resolve => { releasePrepare = resolve; }); },
  releasePrepare() { releasePrepare?.(); prepareWait = undefined; },
  holdSubmit() { submitWait = new Promise(resolve => { releaseSubmit = resolve; }); },
  releaseSubmit() { releaseSubmit?.(); submitWait = undefined; },
  holdDiscover() { discoverWait = new Promise(resolve => { releaseDiscover = resolve; }); },
  releaseDiscover() { releaseDiscover?.(); discoverWait = undefined; },
  targets(empty: boolean, partial: boolean) { discovery = { targets: empty ? [] : [devMessage, devAgent, draftOnly], partial }; },
  fileTargets(first: 'Feishu' | 'Microsoft Teams', verified = true) {
    const client: ShareTarget = verified ? teams : { ...teams, reason: 'targetUnsupported' };
    discovery = { targets: first === 'Feishu' ? [feishu, wechat, client] : [client, wechat, feishu], partial: false };
  },
  wechat(enabled = true, failOpen = false) {
    settingsFail = failOpen;
    const row: ShareTarget = enabled ? wechat : { ...wechat, reason: 'wechatSharingUnavailable' };
    discovery = { targets: [row, devMessage], partial: false };
  },
  codex() { discovery = { targets: [codex], partial: false }; },
};
