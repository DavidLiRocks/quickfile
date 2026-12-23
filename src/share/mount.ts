import type { DocumentState } from '../app/document-store';
import type { TextSession } from '../app/text-session';
import type { DocumentEntry } from '../domain/document';
import type { ShareDependencies } from './flow';
import { ShareUI, type ShareUIOptions } from './share-ui';

type ShareMount = Pick<ShareUIOptions, 'canConfirm'> & {
  slots: Omit<ShareUIOptions, 'canConfirm' | 'state'>;
  snapshot(): DocumentState;
  active(): DocumentEntry | undefined;
  session?: TextSession;
};

export function mountShare({ slots, snapshot, active, session, canConfirm }: ShareMount, share: ShareDependencies) {
  const { preferences } = share;
  const generation = () => snapshot().generation;
  const options: ShareUIOptions = { ...slots, canConfirm, state: () => {
    const entry = active();
    const buffers = session?.buffers;
    return { entry, generation: generation(), dirty: !!entry && !!buffers?.has(entry.id) && buffers.get(entry.id).dirty };
  } };

  let current: ShareUI | undefined;
  let closing = false;
  function sync() {
    const { active } = preferences.snapshot();
    if (!active) {
      current?.dispose();
      current = undefined;
    } else if (!current) {
      current = new ShareUI(options, share);
      current.setClosing(closing);
    }
  }
  const unsubscribe = preferences.subscribe(sync);
  sync();
  if (preferences.snapshot().status === 'idle') void preferences.refresh();
  return {
    update() { current?.update(); },
    closeTransient() { current?.closeTransient(); },
    closeLayer() { return current?.closeLayer() ?? false; },
    setClosing(value: boolean) { closing = value; current?.setClosing(value); },
    dispose() { unsubscribe(); current?.dispose(); },
  };
}

export type MountedShare = ReturnType<typeof mountShare>;
