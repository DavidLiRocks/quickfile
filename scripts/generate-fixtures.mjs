import { mkdir, writeFile, copyFile } from 'node:fs/promises';
// 200 pages, ~10 MiB. Deterministic valid offsets, real page streams, no private data.
const objects = ['', '<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
const pages = [];
const streams = [];
for (let page = 1; page <= 200; page++) {
  const id = objects.length; pages.push(`${id} 0 R`);
  objects.push('');
  const stream = `BT /F1 24 Tf 50 720 Td (QuickFile range sample - page ${page}) Tj ET\n%${'p'.repeat(52000)}\n`;
  streams.push({id, stream});
}
// Keep the flat page dictionaries together. Interleaving a large stream after each
// dictionary makes PDF.js' last-page validation read all 200 sparse dictionaries.
for(const {id,stream} of streams) {
  objects[id] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`;
  objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
}
objects[2] = `<< /Type /Pages /Count 200 /Kids [${pages.join(' ')}] >>`;
let pdf = '%PDF-1.7\n'; const offsets = [0];
for (let i = 1; i < objects.length; i++) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
const startxref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
// CJK Type0 font forces the local UniJIS-UCS2-H packed CMap path.
const cjkObjects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
  '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [5 0 R] >>',
  '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 6 0 R /DW 1000 >>',
  '<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
];
const cjkStream = 'BT /F1 30 Tf 20 100 Td <65E5672C8A9E> Tj ET\n';
cjkObjects.push(`<< /Length ${cjkStream.length} >>\nstream\n${cjkStream}endstream`);
let cjk = '%PDF-1.7\n'; const cjkOffsets = [0];
cjkObjects.forEach((obj,i) => { cjkOffsets.push(cjk.length); cjk += `${i+1} 0 obj\n${obj}\nendobj\n`; });
const cjkXref = cjk.length;
cjk += `xref\n0 8\n0000000000 65535 f \n${cjkOffsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${cjkXref}\n%%EOF\n`;
await mkdir('public/samples', { recursive: true });
for(const [name, bytes] of [['range.pdf',pdf],['cjk.pdf',cjk]]) await writeFile(`public/samples/${name}`,bytes);
await copyFile('tests/fixtures/pdf/bug_jpx.pdf','public/samples/bug_jpx.pdf');
