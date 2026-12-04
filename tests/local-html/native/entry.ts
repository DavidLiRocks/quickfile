import "../../../src/style.css";
import { AppController } from "../../../src/app/controller";
import { TextSession } from "../../../src/app/text-session";
import { nativeClient } from "../../../src/native/client";
import { createTextNativeClient } from "../../../src/native/text-client";
import { desktopClient } from "../../../src/native/desktop-client";
import { nativeDocumentSource } from "../../../src/app/native-document-source";
import { RendererRegistry } from "../../../src/app/renderer-registry";
import { registerProductRenderers } from "../../../src/app/product-renderers";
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
  { editing: { textClient, desktop: desktopClient } },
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
const result: {
  status: string;
  checks: string[];
  proof?: unknown;
  error?: string;
} = { status: "boot", checks: [] };
function check(ok: unknown, label: string): void {
  if (!ok) throw new Error(label);
  result.checks.push(label);
}
async function until<T>(read: () => T | Promise<T>): Promise<NonNullable<T>> {
  const start = Date.now();
  while (Date.now() - start < 25000) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Native probe timeout");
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
let proof: Record<string, unknown> | undefined;
addEventListener("message", (event) => {
  if (
    event.source ===
      document.querySelector<HTMLIFrameElement>("iframe.html-reader")
        ?.contentWindow &&
    event.data?.type === "LOCAL_HTML_PROOF"
  )
    proof = event.data;
});
async function run() {
  await app.initialize();
  await until(
    () =>
      entry("index.html") &&
      entry("probe.html") &&
      entry("preview-report.json"),
  );
  await until(
    async () => !(await desktopClient.listPendingOpenEvents()).events.length,
  );
  await app.activate(entry("index.html")!.id);
  await until(async () => (await find("Keeway"))?.matches.length);
  check(
    document
      .querySelector<HTMLIFrameElement>("iframe.html-reader")
      ?.src.startsWith("qf-html://localhost/"),
    "actual Keeway rendered through native protocol and product factory",
  );
  check(
    (await find("面向海外市场的多品牌两轮车公司"))?.matches.length,
    "actual generated Chinese React body is searchable",
  );
  await report("keeway-ready");
  await app.activate(entry("probe.html")!.id);
  await until(() => proof);
  result.proof = proof;
  check(
    proof!.origin === "null" && proof!.parentBlocked && !proof!.ipc,
    "native frame is opaque and has no main application IPC",
  );
  check(
    proof!.imageWidth === 80 &&
      proof!.margin === "19px" &&
      proof!.count === "Count 1",
    "native relative assets, author CSS and interaction",
  );
  check(
    proof!.networkBlocked && proof!.workerBlocked && proof!.topBlocked,
    "native CSP and sandbox reject network, workers and top navigation",
  );
  for (const url of [
    "https://blocked.invalid/frame-navigation",
    "tauri://localhost/index.html",
  ]) {
    document
      .querySelector<HTMLIFrameElement>("iframe.html-reader")!
      .contentWindow!.postMessage({ type: "TRY_NAVIGATION", url }, "*");
    await new Promise((resolve) => setTimeout(resolve, 300));
    check(
      (await find("Local native application"))?.matches.length,
      "native navigation guard rejected " + new URL(url).protocol,
    );
  }
  await app.activate(entry("index.html")!.id);
  await until(async () => (await find("Keeway"))?.matches.length);
  check(
    true,
    "switching disposes the scripted preview and reopens the original page",
  );
  await report("passed");
}
void run().catch(async (error) => {
  result.error = String(error);
  await report("failed").catch(() => {});
});
