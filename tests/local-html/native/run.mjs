import { spawn } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  realpath,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const root = path.resolve(import.meta.dirname, "../../..");
const sample = process.env.FAST_FILE_HTML_SAMPLE;
if (!sample)
  throw new Error(
    "Set FAST_FILE_HTML_SAMPLE explicitly; the user file is read only.",
  );
const temporary = await mkdtemp(path.join(os.tmpdir(), "ff-html-native-")),
  target = "/tmp/fast-file-m2d-target";
const frontend = path.join(temporary, "web"),
  name = "Fast File Preview Probe",
  installed = path.join(temporary, name + ".app");
const evidence = path.join(
  root,
  "test-results/bug-preview/native-" + Date.now(),
);
await mkdir(evidence, { recursive: true });
const logs = [],
  result = {
    scope:
      "default native handler and product modules, isolated test scheduling frontend",
    temporary,
    status: "started",
  };
const env = {
  ...process.env,
  CARGO_TARGET_DIR: target,
  PATH: `${os.homedir()}/.cargo/bin:${process.env.PATH}`,
};
function cmd(command, args, timeout = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env,
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", reject);
    child.on("exit", (code) => {
      logs.push({ command, args, code, stdout, stderr });
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} ${code}: ${stderr.slice(-3000)}`));
    });
  });
}
async function poll(read, timeout = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Native result poll timed out");
}
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
result.userFileBefore = hash(await readFile(sample));
let pid, executable;
try {
  await cmd(path.join(root, "node_modules/.bin/vite"), [
    "build",
    "--config",
    "tests/local-html/native/vite.config.ts",
    "--outDir",
    frontend,
  ]);
  const config = path.join(temporary, "tauri.conf.json");
  await writeFile(
    config,
    JSON.stringify({
      productName: name,
      identifier: "dev.fast-file.preview-probe.p" + Date.now(),
      build: { beforeBuildCommand: "", frontendDist: frontend },
      bundle: { targets: ["app"] },
    }),
  );
  await cmd(path.join(root, "node_modules/.bin/tauri"), [
    "build",
    "--debug",
    "--bundles",
    "app",
    "--config",
    config,
  ]);
  await cmd("/usr/bin/ditto", [
    path.join(target, "debug/bundle/macos", name + ".app"),
    installed,
  ]);
  executable = await realpath(path.join(installed, "Contents/MacOS/fast-file"));
  const probe = path.join(temporary, "probe.html"),
    report = path.join(temporary, "preview-report.json");
  await writeFile(report, "{}");
  await mkdir(path.join(temporary, "assets"));
  await writeFile(
    probe,
    '<html><head><link rel="stylesheet" href="./assets/style.css"><script defer src="./assets/probe.js"></script></head><body><div id="root"></div></body></html>',
  );
  await writeFile(
    path.join(temporary, "assets/style.css"),
    "body{margin:19px}",
  );
  await writeFile(
    path.join(temporary, "assets/pixel.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>',
  );
  await writeFile(
    path.join(temporary, "assets/probe.js"),
    `const base=document.currentScript.src;const root=document.getElementById('root');root.innerHTML='<h1>Local native application</h1><button>Count 0</button><img>';const img=root.querySelector('img');img.src=new URL('pixel.svg',base).href;const button=root.querySelector('button');button.addEventListener('click',()=>button.textContent='Count 1');button.click();const proof={type:'LOCAL_HTML_PROOF',origin:self.origin,ipc:'__TAURI_INTERNALS__' in window,count:button.textContent,margin:getComputedStyle(document.body).marginTop};try{parent.document.body}catch{proof.parentBlocked=true}try{top.location.href='https://blocked.invalid/top'}catch{proof.topBlocked=true}try{const worker=new Worker('https://blocked.invalid/worker.js');worker.onerror=()=>proof.workerBlocked=true}catch{proof.workerBlocked=true}fetch('https://blocked.invalid/fetch').catch(()=>proof.networkBlocked=true);img.onload=()=>{proof.imageWidth=img.naturalWidth;setTimeout(()=>parent.postMessage(proof,'*'),100)};addEventListener('message',e=>{if(e.source===parent&&e.data.type==='TRY_NAVIGATION')location.href=e.data.url});`,
  );
  await cmd("/usr/bin/open", [
    "-n",
    "--stderr",
    path.join(evidence, "stderr.log"),
    "-a",
    installed,
    sample,
    probe,
    report,
  ]);
  pid = await poll(
    async () =>
      Number(
        (await cmd("/bin/ps", ["-axo", "pid=,command="]))
          .split("\n")
          .map((row) => row.trim().match(/^(\d+)\s+(.*)$/))
          .find((row) => row && row[2] === executable)?.[1],
      ) || false,
  );
  result.runtime = await poll(async () => {
    const value = JSON.parse(await readFile(report, "utf8"));
    if (value.status === "failed") throw new Error(JSON.stringify(value));
    return value.status === "passed" && value;
  }, 60000);
  try {
  await cmd(
    "/usr/bin/osascript",
    ["-e", `tell application "${installed}" to quit`],
    10000,
  );
  } catch (error) {
    // AppKit can return user-cancelled while the asynchronous product gate finishes.
    result.quitAppleEvent = String(error);
  }
  await poll(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, 15000);
  pid = undefined;
  result.userFileAfter = hash(await readFile(sample));
  assert.equal(result.userFileAfter, result.userFileBefore);
  result.status = "passed";
} catch (error) {
  result.status = "failed";
  result.error = String(error);
  process.exitCode = 1;
} finally {
  result.userFileAfter = hash(await readFile(sample));
  if (result.userFileAfter !== result.userFileBefore) {
    result.status = "failed";
    result.error = "User file bytes changed";
    process.exitCode = 1;
  }
  if (pid) {
    try {
      const current = (
        await cmd("/bin/ps", ["-p", String(pid), "-o", "command="])
      ).trim();
      if (current === executable) process.kill(pid, "SIGTERM");
    } catch {
      /* The owned process has already ended. */
    }
  }
  await writeFile(
    path.join(evidence, "build.json"),
    JSON.stringify(logs, null, 2),
  );
  await writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}
