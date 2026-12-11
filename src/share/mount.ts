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
  const ui = new ShareUI({ ...slots, surfaces, canConfirm, state: () => {
    const entry = active();
    const buffers = session?.buffers;
    return { entry, generation: generation(), dirty: !!entry && !!buffers?.has(entry.id) && buffers.get(entry.id).dirty };
  } }, share, queue);
  return { ui, queue };
}
