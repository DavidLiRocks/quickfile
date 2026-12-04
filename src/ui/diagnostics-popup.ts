import { appI18n, uiText } from '../i18n/app';
import type { Diagnostic, DiagnosticAction } from '../app/diagnostic-store';
import { errorMessage } from './messages';

interface DiagnosticRow {
  readonly node: HTMLLIElement; readonly message: HTMLParagraphElement; readonly location: HTMLElement;
  readonly details: HTMLElement;
  readonly actionsRoot: HTMLElement; readonly actions: Map<string, HTMLButtonElement>;
}
/** Optional diagnostic details. Authority and popup lifetime stay in the workspace. */
export class DiagnosticsPopup {
  private readonly diagnosticList = document.createElement('ul');
  private readonly diagnosticTitle = document.createElement('strong');
  private readonly diagnosticRows = new Map<string, DiagnosticRow>();
  private disposed = false;
  constructor(private readonly popup: HTMLElement, private readonly options: {
    run: (action: DiagnosticAction['run']) => void;
    place: (parent: HTMLElement, children: readonly HTMLElement[]) => void;
    reposition: () => void;
  }) {}
  render(issues: readonly Diagnostic[]): void {
    if (this.disposed) return;
    const focused = document.activeElement instanceof HTMLElement && this.popup.contains(document.activeElement) ? document.activeElement : null;
    const keep = new Set<string>(), rows: HTMLLIElement[] = [];
    for (const issue of issues) {
      const key = JSON.stringify([issue.documentId, issue.category, issue.id ?? issue.code]); keep.add(key);
      let row = this.diagnosticRows.get(key);
      if (!row) {
        row = { node: document.createElement('li'), message: document.createElement('p'), location: document.createElement('small'), details: document.createElement('dl'), actionsRoot: document.createElement('div'), actions: new Map() };
        row.details.className = 'rw-diagnostic-details'; row.node.append(row.message, row.location, row.details, row.actionsRoot); this.diagnosticRows.set(key, row);
      }
      this.updateDiagnosticRow(row, issue); rows.push(row.node);
    }
    for (const key of this.diagnosticRows.keys()) if (!keep.has(key)) this.diagnosticRows.delete(key);
    this.diagnosticTitle.textContent = uiText("toolbar.diagnostics"); this.diagnosticList.className = 'rw-diagnostics';
    this.options.place(this.diagnosticList, rows); this.options.place(this.popup, [this.diagnosticTitle, this.diagnosticList]); this.options.reposition();
    // Reordering may blur a surviving node; removal falls back inside the open
    // panel. Outside owners never receive an unsolicited focus change.
    if (focused && document.activeElement !== focused) {
      const target = this.popup.contains(focused) ? focused : this.popup.querySelector<HTMLElement>('button') ?? this.popup;
      target.focus({ preventScroll: true });
    }
  }
  private updateDiagnosticRow(row: DiagnosticRow, issue: Diagnostic): void {
    row.node.dataset.severity = issue.severity; const location = issue.location;
    const keyed = issue as Diagnostic & { messageKey?: string; messageParams?: Readonly<Record<string, string | number>> };
    const localized = keyed.messageKey ? appI18n.message(keyed.messageKey, keyed.messageParams) : errorMessage({ code: issue.code, messageKey: `error.${issue.code.toLowerCase()}`, scope: 'document', operationId: issue.operationId ?? 'diagnostic', retryable: false });
    row.message.textContent = (issue.occurrences ?? 1) > 1 ? uiText('diagnostics.repeated', { message: localized, count: issue.occurrences ?? 1 }) : localized;
    row.location.hidden = location?.line === undefined;
    row.location.textContent = location?.line === undefined ? '' : location.column === undefined ? uiText('diagnostics.line', { line: location.line }) : uiText('diagnostics.location', { line: location.line, column: location.column });
    const categories = { read: uiText("diagnostics.read"), edit: uiText("diagnostics.edit"), parse: uiText("diagnostics.parse"), format: uiText("diagnostics.format"), resource: uiText("diagnostics.resources"), save: uiText("diagnostics.save"), system: uiText("diagnostics.system") };
    const entries: Array<[string, string | number | undefined]> = [[uiText("diagnostics.category"), categories[issue.category]], [uiText("diagnostics.code"), issue.code], [uiText('common.details'), issue.message], [uiText("diagnostics.reason"), issue.detail?.resourceReason],
      [uiText("diagnostics.resource"), location?.resourceLabel ?? issue.detail?.resourceLabel], [uiText("diagnostics.reference"), issue.detail?.resourceBase], [uiText("diagnostics.operation"), issue.operationId]];
    if (issue.detail?.limit !== undefined) entries.push([uiText("diagnostics.limit"), issue.detail.limit]);
    if (issue.detail?.actual !== undefined) entries.push([uiText("diagnostics.actual"), issue.detail.actual]);
    row.details.replaceChildren(...entries.filter(([, value]) => value !== undefined && value !== '').flatMap(([label, value]) => {
      const term = document.createElement('dt'), description = document.createElement('dd'); term.textContent = label; description.textContent = typeof value === 'number' ? appI18n.number(value) : String(value); description.dir = 'auto'; description.style.unicodeBidi = 'isolate'; return [term, description];
    }));
    const keep = new Set<string>(), ordinals = new Map<string, number>(), buttons: HTMLButtonElement[] = [];
    for (const action of issue.actions ?? []) {
      const ordinal = ordinals.get(action.label) ?? 0; ordinals.set(action.label, ordinal + 1);
      const key = JSON.stringify([action.label, ordinal]); keep.add(key); let button = row.actions.get(key);
      if (!button) { button = document.createElement('button'); button.type = 'button'; row.actions.set(key, button); }
      const keyedAction = action as typeof action & { labelKey?: string; labelParams?: Readonly<Record<string, string | number>> };
      button.textContent = keyedAction.labelKey ? appI18n.message(keyedAction.labelKey, keyedAction.labelParams) : action.label; button.onclick = () => { if (!this.disposed && this.popup.contains(button!)) this.options.run(action.run); }; buttons.push(button);
    }
    for (const key of row.actions.keys()) if (!keep.has(key)) row.actions.delete(key);
    this.options.place(row.actionsRoot, buttons);
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const row of this.diagnosticRows.values()) for (const button of row.actions.values()) button.onclick = null;
    this.diagnosticRows.clear(); this.popup.replaceChildren();
  }
}
