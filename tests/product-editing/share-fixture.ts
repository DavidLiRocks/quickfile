import type { ShareAction, ShareDependencies, ShareLimits, SharePlan, SharePort, SharePreferenceSource, ShareResult, ShareTarget } from '../../src/share/flow';

const devMessage: ShareTarget = { id: 'message', name: 'Fixture Messenger', group: 'message' };
const devAgent: ShareTarget = { id: 'agent', name: 'Fixture Agent', group: 'agents' };
const draftOnly: ShareTarget = { id: 'draft', name: 'Fixture Draft Agent', group: 'agents' };
let preference: ReturnType<SharePreferenceSource['snapshot']> = { status: 'ready', executeImmediately: true, runRevision: 0 };
let discovery: Awaited<ReturnType<SharePort['discover']>> = { targets: [devMessage, devAgent, draftOnly], partial: false };
let result: ShareResult | 'transport-error' = { state: 'accepted' };
let status: ShareResult = { state: 'accepted' };
let submitWait: Promise<void> | undefined;
let releaseSubmit: (() => void) | undefined;
let discoverWait: Promise<void> | undefined;
let releaseDiscover: (() => void) | undefined;
const listeners = new Set<() => void>();
const calls = { discover: 0, prepared: [] as string[], submitted: [] as Parameters<SharePlan['submit']>[0][], checked: [] as string[] };

export const shareDependencies: ShareDependencies = {
  preferences: {
    snapshot: () => preference,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async refresh() {},
  },
  port: {
    async discover() { calls.discover++; const reply = discovery; await discoverWait; return reply; },
    async prepare(file, target) {
      calls.prepared.push(file.documentId);
      const limits = { messageBytes: 256, selectionBytes: 64 * 1024 };
      const actions: Partial<Record<ShareAction, ShareLimits>> = target === devMessage ? { compose: limits } :
        target === draftOnly ? { draft: limits } : { run: limits, draft: limits };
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

export const shareTest = {
  calls: () => structuredClone(calls),
  settings(value: typeof preference) { preference = value; for (const listener of listeners) listener(); },
  result(value: typeof result) { result = value; },
  receipt(value: ShareResult) { status = value; },
  holdSubmit() { submitWait = new Promise(resolve => { releaseSubmit = resolve; }); },
  releaseSubmit() { releaseSubmit?.(); submitWait = undefined; },
  holdDiscover() { discoverWait = new Promise(resolve => { releaseDiscover = resolve; }); },
  releaseDiscover() { releaseDiscover?.(); discoverWait = undefined; },
  targets(empty: boolean, partial: boolean) { discovery = { targets: empty ? [] : [devMessage, devAgent, draftOnly], partial }; },
};
