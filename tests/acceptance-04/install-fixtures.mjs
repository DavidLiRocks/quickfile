import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pdfSample } from '../pdf/samples.ts';

const root = await mkdtemp(path.join(await realpath(tmpdir()), 'qf040-install-'));
const markdown = '# QF040 Preview Marker\n\nThe installed Quick Look extension should render this body.\n\n| Step | State |\n| --- | --- |\n| DMG | checked |\n';
const files = {
  'Open Markdown.md': markdown,
  'Open Long Extension.markdown': markdown,
  'Open PDF.pdf': pdfSample({ pages: 4 }),
  'Open JSON.json': '{"fixture":"AC040-08 synthetic JSON"}\n',
  'Keep Text Default.txt': 'QF040 unselected-type control.\n',
};
for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(root, name), bytes, { flag: 'wx' });
await writeFile(path.join(root, 'quicklook-inputs.json'), JSON.stringify(['Open Markdown.md', 'Open Long Extension.markdown'].map(name => path.join(root, name))) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ root, files: Object.keys(files), quicklookInputs: path.join(root, 'quicklook-inputs.json') }));
