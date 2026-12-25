import { defineConfig } from "vite";
import { readFile, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { htmlRunnerPlugin } from "../html/runner-plugin";
import { reportScripts } from "./report";
const product = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"))
  .app.security.csp as string;
const rust = await readFile("src-tauri/src/html_preview.rs", "utf8");
const policy = /let mut policy = format!\("([^"]+)"/
  .exec(rust)![1]
  .replaceAll(
    "qf-html: http://qf-html.localhost",
    "http://127.0.0.1:1496/__html-preview/",
  );
const pages = new Map<string, { html: string; inlineScripts: string[]; interactive: boolean }>();
const script = `const base=document.currentScript.src; const root=document.getElementById('root');
setTimeout(()=>{root.innerHTML='<h1>Local application</h1><button>Count 0</button><img alt="local">'; root.querySelector('img').src=new URL('pixel.svg',base).href;let n=0;root.querySelector('button').onclick=e=>e.target.textContent='Count '+(++n); root.dataset.origin=self.origin;try{parent.document.body.dataset.pwn='yes'}catch{root.dataset.isolated='yes'};root.dataset.ipc=String('__TAURI_INTERNALS__' in window);fetch('https://blocked.invalid/fetch').catch(()=>root.dataset.network='blocked')},10)`;
const resources: Record<string, { body: string; type: string }> = {
  "assets/app.js": { body: script, type: "text/javascript" },
  ...Object.fromEntries(Object.entries(reportScripts).map(([name, body]) => [name, { body, type: "text/javascript" }])),
  "assets/style.css": {
    body: "body{margin:19px;background:rgb(237,247,235)}h1{color:rgb(20,90,30)}",
    type: "text/css",
  },
  "assets/pixel.svg": {
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>',
    type: "image/svg+xml",
  },
};
const sampleRoot = process.env.QUICKFILE_HTML_SAMPLE
  ? await realpath(resolve(process.env.QUICKFILE_HTML_SAMPLE, ".."))
  : undefined;
export default defineConfig({
  cacheDir: "node_modules/.cache/quickfile-local-html-vite",
  optimizeDeps: { entries: ["tests/local-html/fixture.html"], include: ["parse5", "css-tree"] },
  server: { hmr: false, watch: null },
  worker: { format: "es" },
  plugins: [
    htmlRunnerPlugin(),
    {
      name: "native-html-protocol-fixture",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          const path = new URL(request.url ?? "/", "http://fixture.invalid")
            .pathname;
          if (path === "/tests/local-html/fixture.html")
            response.setHeader("Content-Security-Policy", product);
          if (path === "/__html-preview-create" && request.method === "POST") {
            let body = "";
            // Large reports can split a UTF-8 character across request chunks.
            request.setEncoding("utf8");
            request.on("data", (chunk) => {
              body += chunk;
            });
            request.on("end", () => {
              const id = randomUUID();
              pages.set(id, JSON.parse(body));
              response.end(id);
            });
            return;
          }
          if (path.startsWith("/__html-preview-close/")) {
            pages.delete(path.split("/").at(-1)!);
            response.end();
            return;
          }
          if (path === "/__html-preview-stats") {
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ active: pages.size }));
            return;
          }
          const match = /^\/__html-preview\/([^/]+)\/(.*)$/.exec(path);
          if (!match) {
            next();
            return;
          }
          const page = pages.get(match[1]);
          if (!page) {
            response.statusCode = 404;
            response.end("missing");
            return;
          }
          const reference = decodeURIComponent(match[2]);
          const interactive = reference === "__document__.html" && page.interactive;
          response.setHeader("Content-Security-Policy", policy.replaceAll("{remote}", interactive ? " https:" : "")
            + (interactive ? "; script-src-attr 'unsafe-inline'" : ""));
          response.setHeader("Referrer-Policy", "no-referrer");
          response.setHeader("Cache-Control", "no-store");
          response.setHeader("X-Content-Type-Options", "nosniff");
          response.setHeader("Access-Control-Allow-Origin", "*");
          if (reference === "__document__.html") {
            response.setHeader("Content-Type", "text/html; charset=utf-8");
            response.end(page.html);
            return;
          }
          const inline = /^__qf_inline_(0|[1-9]\d*)\.js$/.exec(reference);
          if (inline) {
            const source = page.inlineScripts[Number(inline[1])];
            response.statusCode = source === undefined ? 404 : 200;
            response.setHeader("Content-Type", "text/javascript; charset=utf-8");
            response.end(source ?? "missing");
            return;
          }
          if (reference === "__qf_bridge.js") {
            void readFile("public/runtime/html-product-bridge.js").then(
              (bytes) => {
                response.setHeader(
                  "Content-Type",
                  "text/javascript; charset=utf-8",
                );
                response.end(bytes);
              },
              next,
            );
            return;
          }
          if (!sampleRoot) {
            const resource = resources[reference];
            response.statusCode = resource ? 200 : 404;
            response.setHeader("Content-Type", resource?.type ?? "text/plain");
            response.end(resource?.body ?? "missing");
            return;
          }
          void (async () => {
            const file = await realpath(resolve(sampleRoot, reference));
            if (!file.startsWith(sampleRoot + sep))
              throw new Error("OUTSIDE_ROOT");
            const type = file.endsWith(".js")
              ? "text/javascript"
              : file.endsWith(".css")
                ? "text/css"
                : file.endsWith(".jpg")
                  ? "image/jpeg"
                  : file.endsWith(".woff2")
                    ? "font/woff2"
                    : "application/octet-stream";
            response.setHeader("Content-Type", type);
            response.end(await readFile(file));
          })().catch(() => {
            response.statusCode = 404;
            response.end("missing");
          });
        });
      },
    },
  ],
});
