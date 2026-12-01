import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
const lock = JSON.parse(await readFile('package-lock.json','utf8'));
const notices = [];
for(const [directory,metadata] of Object.entries(lock.packages)) {
  if(!directory || metadata.dev) continue;
  let pkg;
  try { pkg=JSON.parse(await readFile(`${directory}/package.json`,'utf8')); } catch { continue; }
  const licenses=[];
  for(const name of (await readdir(directory)).filter(n=>/^(?:licen[cs]e|copying|notice|third[._-]party[._-]notices?)(?:[._-]|$)/i.test(n))) {
    try { licenses.push({name,text:await readFile(`${directory}/${name}`,'utf8')}); } catch { /* Directories are not license texts. */ }
  }
  notices.push({package:pkg.name,version:pkg.version,license:pkg.license ?? metadata.license ?? 'SEE LICENSE',licenses});
}
const sequence=await readFile('src/vendor/sequence-diagram.js');
const fontNotice = sequence.toString('utf8').match(/\/\*!\s*\n \* The following copyright notice[\s\S]*?\*\//)?.[0];
if (!fontNotice) throw new Error('SEQUENCE_FONT_NOTICE_MISSING');
notices.push({package:'js-sequence-diagrams',version:'2.0.1 vendored',license:'BSD-2-Clause; bundled Daniel-Bold font CC-BY-ND-3.0',source:'https://bramp.github.io/js-sequence-diagrams/',sha256:createHash('sha256').update(sequence).digest('hex'),licenses:[{name:'LICENCE',text:await readFile('src/vendor/sequence-diagram.LICENSE','utf8')},{name:'Daniel-Bold font attribution',text:fontNotice}],notice:'Simple rendering uses system monospace; no WebFont loader or network font is invoked.'});
// The prebuilt Go formatter embeds code whose notices are not in the npm
// wrapper's MIT license. Include the verified upstream texts in the product.
const goRuntimeLicenses = await Promise.all(['Go-LICENSE', 'TinyGo-LICENSE', 'LLVM-LICENSE'].map(async name => {
  const bytes = await readFile(`src/formatters/licenses/${name}`);
  return { name, sha256:createHash('sha256').update(bytes).digest('hex'), text:bytes.toString('utf8') };
}));
notices.push({package:'@wasm-fmt/gofmt embedded runtime',version:lock.packages['node_modules/@wasm-fmt/gofmt'].version,
  license:'BSD-3-Clause; Apache-2.0 WITH LLVM-exception',source:'https://github.com/wasm-fmt/gofmt',
  licenses:goRuntimeLicenses,notice:'Bundled Go/TinyGo/LLVM notices supplement the npm wrapper license; no user Go installation is used.'});
// The final executable includes Rust crates as well as the frontend. Resolve
// production features for the supported target; the optional test driver is absent.
const cargo = process.env.CARGO ?? path.join(homedir(), '.cargo', 'bin', 'cargo');
const metadata = JSON.parse(execFileSync(cargo, ['metadata', '--manifest-path', 'src-tauri/Cargo.toml', '--locked', '--format-version', '1', '--filter-platform', 'aarch64-apple-darwin'], { encoding:'utf8', maxBuffer:16*1024*1024 }));
const resolved = new Set(metadata.resolve.nodes.map(node => node.id));
for (const pkg of metadata.packages.filter(pkg => pkg.source && resolved.has(pkg.id))) {
  const directory = path.dirname(pkg.manifest_path), licenses=[];
  const names = new Set((await readdir(directory)).filter(name => /^(?:licen[cs]e|copying|notice|unlicense|copyright)(?:[._-]|$)/i.test(name)));
  if (pkg.license_file) names.add(pkg.license_file);
  for (const name of [...names].sort()) {
    try { licenses.push({name,text:await readFile(path.resolve(directory,name),'utf8')}); } catch { /* License directories are not text files. */ }
  }
  notices.push({package:pkg.name,version:pkg.version,ecosystem:'cargo',license:pkg.license ?? 'SEE LICENSE',source:pkg.repository ?? pkg.source,licenses});
}
await mkdir('public', { recursive:true });
await writeFile('public/third-party-notices.json',JSON.stringify(notices,null,2)+'\n');
