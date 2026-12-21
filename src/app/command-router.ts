import type { NativeClient } from '../native/client';
import { readerError, ReaderFailure } from '../domain/errors';
import type { RenderContext } from '../renderers/contracts';
import type { RegisteredDocument } from '../domain/document';
import type { EditorAction } from '../ui/editor-menu';
import type { ViewCommand } from '../ui/view-menu';

export type SearchCommand = 'find' | 'replace';
export type AppCommand = 'open' | 'recent-generated' | 'close' | 'pin' | 'save' | 'reload' | 'undo' | 'redo' | 'settings' | 'listSearch' | SearchCommand;
export interface CommandIntent { command: AppCommand | EditorAction | ViewCommand; operationId: string }
type Origin = 'keyboard' | 'native' | 'ui';

export function searchShortcut(event: KeyboardEvent): SearchCommand | undefined {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.shiftKey || event.metaKey === event.ctrlKey) return;
  const key = event.key.toLowerCase();
  if (!event.altKey && key === 'f') return 'find';
  if (navigator.platform.startsWith('Mac')) {
    // Option can change event.key to “ƒ” even when the F key was pressed.
    if (event.metaKey && event.altKey && (event.code === 'KeyF' || key === 'f')) return 'replace';
  } else if (event.ctrlKey && !event.altKey && key === 'h') return 'replace';
}

/** Both native menus and DOM shortcuts enter here. Only a cross-origin echo is
 * coalesced; distinct repeated commands from the same origin remain usable. */
export class CommandGate {
  private readonly seen = new Set<string>();
  private previous?: { command: CommandIntent['command']; origin: Origin; at: number };
  constructor(private readonly now = () => performance.now()) {}
  accept(intent: CommandIntent, origin: Origin): boolean {
    if (this.seen.has(intent.operationId)) return false;
    this.seen.add(intent.operationId);
    if (this.seen.size > 256) this.seen.delete(this.seen.values().next().value!);
    const at = this.now(), previous = this.previous;
    if (previous?.command === intent.command && previous.origin !== origin && origin !== 'ui'
      && previous.origin !== 'ui' && at - previous.at < 250) return false;
    this.previous = { command: intent.command, origin, at };
    return true;
  }
}

export class CommandRouter {
  private readonly gate: CommandGate;
  private linkEpoch = 0;
  private linkLifecycle?: { begin(): void; resolve(operation: () => Promise<RegisteredDocument>, current: () => boolean): Promise<RegisteredDocument>;
    resolveIntent?(readToken:string,linkId:string,gestureId:string,current:()=>boolean):Promise<RegisteredDocument>;
    revealLine?(document: RegisteredDocument, lineNumber: number): Promise<void> };
  constructor(private readonly actions: Pick<Record<AppCommand, () => void>, 'open' | 'close' | 'pin'> & Partial<Record<AppCommand, () => void>>, now = () => performance.now()) {
    this.gate = new CommandGate(now);
  }

  dispatch(intent: CommandIntent, origin: Origin): void {
    if (this.gate.accept(intent, origin) && Object.hasOwn(this.actions, intent.command)) this.actions[intent.command as AppCommand]?.();
  }

  configureLinks(lifecycle: NonNullable<CommandRouter['linkLifecycle']>): void { this.linkLifecycle = lifecycle; }
  beginLinkIntent(): void { this.linkEpoch++; this.linkLifecycle?.begin(); }
  invalidateLinks(): void { this.linkEpoch++; }

  /** Link facades keep the existing linkId/gesture API, with a single liveness
   * check for the actual interactive body (including a retained reload body). */
  links(client: NativeClient, context: RenderContext, interactive: () => boolean) {
    const gestures = new Map<string, number>();
    // The same file can be cited at multiple lines in this renderer.
    const lineNumbers = new Map<string, number>();
    const check = () => {
      context.signal.throwIfAborted();
      if (!interactive()) throw new ReaderFailure(readerError('CANCELLED', 'link-command'));
    };
    return {
      registerLink: async (readToken: string, reference: string) => {
        const link = await client.registerLink(readToken, reference);
        if (link.kind === 'local' && link.lineNumber !== undefined) lineNumbers.set(link.linkId, link.lineNumber);
        return link;
      },
      issueLinkGesture: async (readToken: string, linkId: string) => {
        const epoch = this.linkEpoch;
        check(); const result = await client.issueLinkGesture(readToken, linkId); check();
        if (epoch !== this.linkEpoch) throw new DOMException('Superseded link', 'AbortError');
        gestures.set(result, epoch); return result;
      },
      resolveDocumentLink: async (readToken: string, linkId: string, gestureId: string) => {
        const epoch = gestures.get(gestureId); gestures.delete(gestureId);
        check();
        if (epoch !== this.linkEpoch) throw new DOMException('Superseded link', 'AbortError');
        if (!this.linkLifecycle) throw new Error('LINK_TRANSACTION_REQUIRED');
        const current = () => !context.signal.aborted && interactive() && epoch === this.linkEpoch;
        const document = await (this.linkLifecycle.resolveIntent
          ? this.linkLifecycle.resolveIntent(readToken, linkId, gestureId, current)
          : this.linkLifecycle.resolve(() => client.resolveDocumentLink(readToken, linkId, gestureId), current));
        // Publishing the target normally disposes the source renderer.
        const line = lineNumbers.get(linkId);
        if (line !== undefined && epoch === this.linkEpoch) await this.linkLifecycle.revealLine?.(document, line);
        return document;
      },
      openExternalLink: async (readToken: string, linkId: string, gestureId: string) => {
        const epoch = gestures.get(gestureId); gestures.delete(gestureId);
        check(); if (epoch !== this.linkEpoch) throw new DOMException('Superseded link', 'AbortError');
        await client.openExternalLink(readToken, linkId, gestureId); check();
      },
    };
  }
}
