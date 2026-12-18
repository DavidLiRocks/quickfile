import manifest from './file-types.json';
import { isSourceOnly, type DocumentKind, type ViewMode } from './document';

export type CodeLanguage = 'json' | 'xml' | 'javascript' | 'jsx' | 'typescript' | 'tsx' | 'css' | 'python' | 'go';
export interface FileType {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly language: CodeLanguage | null;
  readonly extensions: readonly string[];
  readonly names: readonly string[];
  readonly icon: string;
  readonly defaultMode: ViewMode;
  readonly outline: 'none' | 'headings' | 'bookmarks';
  readonly format: boolean;
}

export const FILE_TYPES: readonly FileType[] = Object.freeze(manifest.map(type => Object.freeze({
  ...type, extensions: Object.freeze([...type.extensions]), names: Object.freeze([...type.names]),
}))) as readonly FileType[];
export const PICKER_EXTENSIONS = Object.freeze(FILE_TYPES.flatMap(type => type.extensions));
export const PICKER_NAMES = Object.freeze(FILE_TYPES.flatMap(type => type.names));

export function fileTypeForName(name: string): FileType | null {
  if (!name || /[\\/\0]/.test(name)) return null;
  const named = FILE_TYPES.find(type => type.names.includes(name));
  if (named) return named;
  const dot = name.lastIndexOf('.');
  if (dot < 1) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return FILE_TYPES.find(type => type.extensions.includes(extension)) ?? null;
}

export function validLanguage(kind: DocumentKind, language: unknown): language is CodeLanguage | null {
  return kind === 'code'
    ? FILE_TYPES.some(type => type.kind === kind && type.language === language)
    : language === null;
}

/** Product capability declaration; renderer/buffer availability must be checked separately. */
export function capabilitiesFor(kind: DocumentKind, language: CodeLanguage | null = null) {
  const type = FILE_TYPES.find(type => type.kind === kind && type.language === language);
  if (!type) throw new TypeError('Unknown document type/language');
  const editable = kind !== 'pdf';
  return Object.freeze({ editable, save: editable, search: true, replace: editable,
    wrap: editable, viewModes: Object.freeze(isSourceOnly(kind) ? ['source'] as const : editable ? ['preview', 'source', 'split'] as const : ['preview'] as const),
    formatSource: type.format, formatPreview: false, outline: type.outline,
    defaultMode: type.defaultMode, icon: type.icon });
}
