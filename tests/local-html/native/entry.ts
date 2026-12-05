import "../../../src/style.css";
import { invoke } from "@tauri-apps/api/core";
import { AppController } from "../../../src/app/controller";
import { TextSession } from "../../../src/app/text-session";
import { nativeClient } from "../../../src/native/client";
import { createTextNativeClient } from "../../../src/native/text-client";
import { desktopClient } from "../../../src/native/desktop-client";
import { createBulkOpenEntry } from "../../../src/native/bulk-open-client";
import { nativeDocumentSource } from "../../../src/app/native-document-source";
import { RendererRegistry } from "../../../src/app/renderer-registry";
import { registerProductRenderers } from "../../../src/app/product-renderers";
import { uiText } from "../../../src/i18n/app";
import { appTheme } from "../../../src/settings/environment";
const registry = new RendererRegistry(),
  textClient = createTextNativeClient();
const source = nativeDocumentSource(nativeClient, (error) =>
  app.shell.showError(error),
);
const app = new AppController(
  document.querySelector("#app")!,
  nativeClient,
  registry,
  source,
  { bulk: createBulkOpenEntry(), editing: { textClient, desktop: desktopClient } },
);
registerProductRenderers(
  registry,
  nativeClient,
  source,
  app.commands,
  (context) =>
    app.isRendererInteractive(context.documentId, context.generation),
  { showPdfControls: false },
);
const reporter = new TextSession({
  client: textClient,
  entryFor: (id) =>
    app.getSnapshot().documents.find((entry) => entry.id === id),
});
const result: { status: string; checks: string[]; proof?: unknown; error?: string } = { status: "boot", checks: [] };
function check(ok: unknown, label: string): void {
  if (!ok) throw new Error(label);
  result.checks.push(label);
}
async function until<T>(label: string, read: () => T | Promise<T>): Promise<NonNullable<T>> {
  const start = Date.now();
  while (Date.now() - start < 25000) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const entry = (name: string) =>
  app.getSnapshot().documents.find((entry) => entry.displayName === name);
async function report(status: string): Promise<void> {
  result.status = status;
  const document = entry("preview-report.json");
  if (!document) throw new Error("Report registration missing");
  await reporter.ensure(document, app.getSnapshot().generation);
  const current = reporter.buffers.get(document.id);
  const applied = reporter.buffers.apply(document.id, {
    changes: {
      from: 0,
      to: current.state.doc.length,
      insert: JSON.stringify(result, null, 2),
    },
  });
  if (
    !applied.accepted ||
    (await reporter.save(document.id)).status !== "committed"
  )
    throw new Error("Report save failed");
}
async function find(query: string) {
  const snapshot = app.getSnapshot();
  if (
    !snapshot.activeDocumentId ||
    !app.editing!.isInteractive(snapshot.activeDocumentId, snapshot.generation)
  )
    return undefined;
  const target = app.editing!.getSearchTarget();
  if (!target) return undefined;
  try {
    return await target.search({
      text: query,
      caseSensitive: false,
      requestId: crypto.randomUUID(),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return undefined;
    throw error;
  }
}
const activeFrame = () => document.querySelector<HTMLIFrameElement>(".rw-preview-root > div:not([inert]) iframe.html-reader");
const scriptFrame = () => document.querySelector('iframe.html-reader[src^="qf-html://"]');
const hasText = async (text: string) => (await find(text))?.matches.length === 1;
const toolbar = (enabled: boolean) => document.querySelector<HTMLButtonElement>(
  `[role="toolbar"] button[aria-label="${CSS.escape(uiText(enabled ? "preview.disableHtmlScripts" : "preview.enableHtmlScripts"))}"]:not(:disabled)`,
);

async function confirmScripts(confirm: boolean): Promise<void> {
  (await until("script toolbar action", () => toolbar(false))).click();
  const dialog = await until("script confirmation", () => document.querySelector("dialog[open]"));
  check(dialog.textContent?.includes("report.html"), "confirmation names the current report");
  const label = uiText(confirm ? "preview.enableHtmlScripts" : "common.cancel");
  const choice = [...dialog.querySelectorAll("button")].find(button => button.textContent === label);
  if (!choice) throw new Error(`Missing confirmation choice ${label}`);
  choice.click();
}

async function expectStatic(label: string): Promise<void> {
  await until(label, async () => !!activeFrame()?.srcdoc && !scriptFrame() && await hasText("Static paragraph"));
  const count = await find("Count 0");
  check(count?.matches.length === 0 && !!toolbar(false), label);
}

async function expectScripted(): Promise<HTMLIFrameElement> {
  const frame = await until("native script frame", async () => {
    const frame = activeFrame();
    return frame?.src.startsWith("qf-html://localhost/") ? frame : undefined;
  });
  check(frame.sandbox.value === "allow-scripts", "scripted preview uses the opaque sandbox and native URL");
  await until("script-generated Count 0 in the preview search", () => hasText("Count 0"));
  return frame;
}

function ask<T>(frame: HTMLIFrameElement, message: object): Promise<T> {
  const { port1, port2 } = new MessageChannel();
  let timeout: ReturnType<typeof setTimeout>;
  return new Promise<T>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error(`No reply from frame for ${JSON.stringify(message)}`)), 5000);
    port1.onmessage = event => resolve(event.data);
    frame.contentWindow!.postMessage(message, "*", [port2]);
  }).finally(() => { clearTimeout(timeout); port1.close(); });
}

// Keep the observer on another document's scope so it stays live when the report lease ends.
const observerScript = `addEventListener('message', event => {
  const port = event.ports[0];
  if (event.source !== parent || !port || event.data?.type !== 'read-script') return;
  const script = document.createElement('script');
  script.onload = () => { script.remove(); port.postMessage(true); };
  script.onerror = () => { script.remove(); port.postMessage(false); };
  script.src = event.data.url;
  document.head.append(script);
});`;

async function createObserver() {
  const other = entry("other.html");
  if (!other?.registrationId) throw new Error("Observer document registration missing");
  const scope = await textClient.openResources({ documentId: other.id, registrationId: other.registrationId }, app.getSnapshot().generation);
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.sandbox.add("allow-scripts");
  let id: string | undefined;
  const close = async () => {
    frame.remove();
    try { if (id) await nativeClient.closeHtmlPreview(id); }
    finally { await textClient.closeResources(scope.resourceScopeToken); }
  };
  try {
    id = await nativeClient.createHtmlPreview(scope.resourceScopeToken, '<!doctype html><script src="__qf_inline_0.js"></script>', [observerScript]);
    frame.src = `qf-html://localhost/${id}/__document__.html`;
    let ready = false;
    frame.addEventListener("load", () => { ready = true; }, { once: true });
    document.body.append(frame);
    await until("native protocol observer", () => ready);
    return {
      read: (url: string) => ask<boolean>(frame, { type: "read-script", url }),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function run() {
  await invoke("show_main_window", { theme: appTheme.snapshot().effective });
  await app.initialize();
  await until("opened fixture files", () => entry("report.html") && entry("other.html") && entry("preview-report.json"));
  await until("native IPC and open queue", async () => !(await desktopClient.listPendingOpenEvents()).events.length);
  const reportId = entry("report.html")!.id, otherId = entry("other.html")!.id;
  await app.activate(reportId);
  const observer = await createObserver();
  async function leasedScript(frame: HTMLIFrameElement): Promise<string> {
    const url = new URL("__qf_inline_0.js", frame.src).href;
    check(await observer.read(url), "live virtual script is readable through native protocol");
    return url;
  }
  async function expectExpired(url: string, label: string): Promise<void> {
    await until(label, async () => !scriptFrame() && await observer.read(url) === false);
    check(true, label);
  }
  try {
    const frame = await expectScripted();
    check(!!toolbar(true), "HTML runs in the isolated preview by default");
    const url = await leasedScript(frame);
    await until("classic and module script order", () => hasText("head, body, external, select, deferred, module"));
    check(true, "classic and module scripts ran in report order");
    const interact = <T>(action: string) => ask<T>(frame, { type: "quickfile-native-report", action, appUrl: location.href });
    check(await interact("click") === "Count 1" && await hasText("Count 1"), "generated onclick handler updates the preview DOM");
    check(await interact("authored-click") === "Authored click worked", "authored onclick handler updates the preview DOM");
    const proof = await interact<Record<string, unknown>>("observe");
    result.proof = proof;
    check(proof.origin === "null" && proof.parentDomBlocked && proof.parentIpcBlocked && proof.ownIpcAbsent,
      "preview cannot read the parent DOM or use the main application IPC");
    check(proof.fetchRejected && proof.connectBlocked, "response CSP blocked a fetch to the loopback canary");
    check(proof.localWidth === 80 && proof.outsideWidth === 0, "local asset decoded and out-of-directory symlink was denied");
    check(proof.bodyHandlerRan && proof.scriptUrlRemoved, "body load handler ran and javascript URL remained filtered");
    const appUrl = location.href;
    for (const action of ["navigate", "navigate-to-app", "navigate-top"]) {
      check(await interact(action) === "Count 1" && location.href === appUrl && activeFrame() === frame && await hasText("Count 1"),
        `navigation rejected: ${action}`);
    }
    (await until("return to static toolbar action", () => toolbar(true))).click();
    await expectStatic("explicit revocation returns to static preview");
    await expectExpired(url, "revocation invalidates the previous virtual script URL");
    await confirmScripts(false);
    await expectStatic("cancelling confirmation keeps the preview static");

    await confirmScripts(true);
    const switchUrl = await leasedScript(await expectScripted());
    await app.activate(otherId);
    await until("other document", () => hasText("Other report"));
    await expectExpired(switchUrl, "switching documents invalidates the previous virtual script URL");
    await app.activate(reportId);

    const closeUrl = await leasedScript(await expectScripted());
    await app.close(reportId);
    check(!entry("report.html"), "product close removes the report");
    await expectExpired(closeUrl, "closing the report invalidates the previous virtual script URL");
  } finally {
    await observer.close();
  }
  await report("passed");
}
void run().catch(async (error) => {
  result.error = String(error);
  await report("failed").catch(() => {});
});
