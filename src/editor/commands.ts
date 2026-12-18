import { executeBaseCommand, type BaseCommand } from './base-commands';
import type { ApplyResult, BufferStore } from './buffers';
import { markdownSpec, markdownTree, type InsertForm, type Level, type MarkdownAction } from './markdown-tools';

export type SourceCommand = BaseCommand
  | { type: 'markdown'; action: MarkdownAction | InsertForm | 'link' }
  | { type: 'heading'; level: Level };

export function markdownCommand(action: MarkdownAction | InsertForm): BaseCommand {
  return { type: 'markdown-edit', prepare: state => {
    if (typeof action === 'object' && action.action === 'table' &&
        (!Number.isInteger(action.rows) || !Number.isInteger(action.columns) ||
         action.rows < 1 || action.rows > 100 || action.columns < 1 || action.columns > 32)) return null;
    const tree = markdownTree(state);
    return tree && markdownSpec(state, tree, action);
  } };
}

export function executeSourceCommand(store: BufferStore, id: string, command: SourceCommand): ApplyResult {
  if (command.type === 'heading') return executeBaseCommand(store, id, markdownCommand(`heading-${command.level}`));
  if (command.type === 'markdown') return executeBaseCommand(store, id, markdownCommand(
    command.action === 'link' ? { action: 'link', address: 'url', label: '' } : command.action));
  return executeBaseCommand(store, id, command);
}
