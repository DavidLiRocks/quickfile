import { invoke } from '@tauri-apps/api/core';
import { isNative } from '../native/client';
import type { ViewMode } from '../domain/document';
import type { ZoomCommand } from '../app/command-router';

export type DocumentViewCommand = `view-${ViewMode}` | 'view-sync' | 'view-wrap';
export type ShellViewCommand = 'view-sidebar' | 'view-outline' | 'view-focus-mode';
export type ViewCommand = DocumentViewCommand | ShellViewCommand;

// Each owner updates just its part of the native menu. Null means unavailable.
export class ViewMenu<T extends ViewCommand | ZoomCommand> {
  private sent?: Record<T, boolean | null>;
  update(state: Record<T, boolean | null>, force = false): void {
    if (!isNative()) return;
    if (!force && this.sent && (Object.keys(state) as T[]).every(key => this.sent![key] === state[key])) return;
    this.sent = state;
    void invoke('sync_view_menu', { state }).catch(() => {
      if (this.sent === state) this.sent = undefined;
    });
  }
}
