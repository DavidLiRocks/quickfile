import type { DocumentState } from '../app/document-store';
import type { TextSession } from '../app/text-session';
import type { DocumentEntry } from '../domain/document';
import { AgentQueue } from './agent-queue';
import { createAgentSource } from './agent-source';
import { shareFile, type ShareDependencies } from './flow';
import { ShareUI, type ShareUIOptions } from './share-ui';

type ShareMount = Pick<ShareUIOptions, 'surfaces' | 'canConfirm'> & {
  slots: Omit<ShareUIOptions, 'surfaces' | 'canConfirm' | 'state'>;
  snapshot(): DocumentState;
  active(): DocumentEntry | undefined;
  session?: TextSession;
};

export function mountShare({ slots, snapshot, active, session, surfaces, canConfirm }: ShareMount, share: ShareDependencies) {
  const { preferences, port } = share;
  const generation = () => snapshot().generation;
  let queue: AgentQueue | undefined;
  if (session && port.readAgentResult) {
    queue = new AgentQueue({
      prepare: port.prepare.bind(port), status: port.status.bind(port), readAgentResult: port.readAgentResult.bind(port),
      releaseAgentResult: port.releaseAgentResult?.bind(port),
      openCodexChat: port.openCodexChat?.bind(port),
    },
      createAgentSource(session, generation), id => {
        const entry = snapshot().documents.find(document => document.id === id);
        return shareFile(entry, session.buffers.has(id) && session.buffers.get(id).dirty);
      }, () => { void preferences.refresh(); });
  }
  const options: ShareUIOptions = { ...slots, surfaces, canConfirm, state: () => {
    const entry = active();
    const buffers = session?.buffers;
    return { entry, generation: generation(), dirty: !!entry && !!buffers?.has(entry.id) && buffers.get(entry.id).dirty };
  } };

  // Keep accepted tasks and their receipts across toggles. Only an opted-in
  // window owns selection listeners, keyboard shortcuts and share controls.
  let current: ShareUI | undefined;
  let closing = false;
  function sync() {
    const { active } = preferences.snapshot();
    if (!active) {
      queue?.setPaused(true);
      current?.dispose();
      current = undefined;
    } else if (!current) {
      current = new ShareUI(options, share, queue);
      current.setClosing(closing);
    }
  }
  const unsubscribe = preferences.subscribe(sync);
  sync();
  if (preferences.snapshot().status === 'idle') void preferences.refresh();
  const ui = {
    update() { current?.update(); },
    closeTransient() { current?.closeTransient(); },
    closeLayer() { return current?.closeLayer() ?? false; },
    setClosing(value: boolean) { closing = value; current?.setClosing(value); },
    dispose() { unsubscribe(); current?.dispose(); },
  };
  return { ui, queue };
}

export type MountedShare = ReturnType<typeof mountShare>['ui'];
