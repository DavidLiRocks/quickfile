import './style.css';
import { isNative, nativeClient } from './native/client';
import { AppController } from './app/controller';
import { nativeDocumentSource } from './app/native-document-source';
import { rendererRegistry } from './app/renderer-registry';
import { registerProductRenderers } from './app/product-renderers';

const root = document.querySelector<HTMLElement>('#app')!;
const source = nativeDocumentSource(nativeClient, error => app.shell.showError(error));
const app = new AppController(root, nativeClient, rendererRegistry, source);
const observer = __FAST_FILE_ACCEPTANCE__ ? (await import('./testing/acceptance-observer')).createAcceptanceObserver() : undefined;
registerProductRenderers(rendererRegistry, nativeClient, source, app.commands,
  context => app.isInteractive(context.documentId, context.generation), observer);
if (isNative()) void app.initialize();
else app.shell.showNotice('请从 Fast File 桌面应用打开本地文件。浏览器页面仅用于界面开发。');
window.addEventListener('pagehide', () => { void app.dispose(); }, { once: true });
