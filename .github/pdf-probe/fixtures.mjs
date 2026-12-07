import { readFile, mkdir, writeFile, copyFile, cp } from 'node:fs/promises';
import path from 'node:path';
import '../../scripts/generate-fixtures.mjs';
import { pdfSample } from '../../tests/pdf/samples.ts';
const root = path.join(process.argv[2], 'site');
await mkdir(root, { recursive: true });
const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
await writeFile(path.join(root, 'csp.txt'), config.app.security.csp);
await copyFile('.github/pdf-probe/probe.mjs', path.join(root, 'probe.mjs'));
await writeFile(path.join(root, 'index.html'), '<!doctype html><meta charset=utf-8><script type=module src=/probe.mjs></script>');
for (const [kind, build] of [['modern', 'build'], ['legacy', 'legacy/build']]) {
  for (const file of ['pdf.mjs', 'pdf.worker.mjs']) {
    await copyFile(`node_modules/pdfjs-dist/${build}/${file}`, path.join(root, `${kind}-${file}`));
  }
}
for (const dir of ['cmaps', 'standard_fonts', 'wasm']) await cp(`node_modules/pdfjs-dist/${dir}`, path.join(root, 'pdf', dir), { recursive: true });
await writeFile(path.join(root, 'sample.pdf'), pdfSample({ pages: 4, padding: 88_000 }));
for (const file of ['cjk.pdf', 'bug_jpx.pdf']) await copyFile('public/samples/' + file, path.join(root, file));
