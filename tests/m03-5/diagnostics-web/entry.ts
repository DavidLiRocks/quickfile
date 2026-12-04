import '../deferred-editor-web/entry';
import { appI18n } from '../../../src/i18n/app';
const h = window.deferredEditorTest;
const testing = { ...h, appI18n, diagnostics: h.workspace.diagnostics };
declare global { interface Window { diagnosticsTest: typeof testing } }
window.diagnosticsTest = testing;
