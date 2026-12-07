import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type AssociationRestriction = 'unknownType' | 'broadType' | 'differentFormat' | 'filenameOnly'
  | 'browserDefault' | 'conflictingDefaults' | 'installedReleaseRequired' | 'historyUnavailable';

export type AssociationStatus = 'waiting' | 'pending' | 'confirmed' | 'alreadyCurrent' | 'observed'
  | 'unconfirmed' | 'cancelled' | 'denied' | 'failed' | 'targetUnavailable' | 'notSent' | 'changed' | 'busy' | 'historyUnavailable';

export interface AssociationReport {
  operationId: string;
  status: AssociationStatus;
}

export interface AssociationHandler {
  handlerId: string;
  name: string;
  location: string | null;
  quickFile: boolean;
  previous: boolean;
  current: boolean;
}

export interface AssociationRow {
  rowId: string;
  contentType: string | null;
  name: string;
  extensions: readonly string[];
  systemExtensions: readonly string[];
  filenames: readonly string[];
  restriction: AssociationRestriction | null;
  current: AssociationHandler | null;
  rolesDiffer: boolean;
  pending: boolean;
  activity: AssociationReport | null;
}

export interface AssociationCatalog {
  catalogRevision: string;
  rows: readonly AssociationRow[];
}

export interface AssociationRequest {
  operationId: string;
  rowId: string;
  catalogRevision: string;
  expectedHandler: string | null;
  handlerId: string;
}

export interface AssociationPort {
  list(): Promise<AssociationCatalog>;
  handlers(rowId: string, catalogRevision: string): Promise<readonly AssociationHandler[]>;
  set(request: AssociationRequest): Promise<AssociationReport>;
  bindHtmlFile(): Promise<boolean>;
  subscribe(refresh: () => void): Promise<() => void>;
}

export const nativeAssociationPort: AssociationPort = {
  list: () => invoke('list_file_associations'),
  handlers: (rowId, catalogRevision) => invoke('list_association_handlers', { rowId, catalogRevision }),
  set: request => invoke('set_file_association', { request }),
  bindHtmlFile: () => invoke('bind_local_html_file'),
  subscribe: refresh => listen('quickfile:file-associations-changed', refresh),
};
