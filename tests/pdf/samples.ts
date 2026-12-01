/** Deterministic, offline PDF fixtures; the large one is ~10 MiB without a checked-in binary. */
export function pdfSample(options: { pages?: number; padding?: number; outline?: boolean; scan?: boolean; encrypted?: boolean; pageRotation?: 90 | 270; transferFilter?: boolean } = {}): Uint8Array {
  const count = options.pages ?? 200;
  const objects: string[] = []; const reserve = () => { objects.push(''); return objects.length; };
  const set = (id: number, body: string) => { objects[id - 1] = body; };
  const catalog = reserve(), pagesRoot = reserve(), font = reserve();
  // Keep page dictionaries together, as in an optimized PDF. A flat page tree with
  // dictionaries scattered through streams forces PDF.js to range-read every chunk
  // just to resolve one late page reference, independent of the adapter's fetch policy.
  const pages = Array.from({ length: count }, () => ({ page: reserve(), stream: 0 }));
  for (const page of pages) page.stream = reserve();
  const annotations = Array.from({ length: 6 }, reserve);
  const outline = options.outline ? { root: reserve(), first: reserve(), duplicate: reserve(), middle: reserve(), bad: reserve() } : undefined;
  const encrypt = options.encrypted ? reserve() : undefined;
  const image = options.scan ? reserve() : undefined;
  if (image) set(image, '<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 129 >>\nstream\n' + '30303030c0c0c0c0c0c0c0c030303030'.repeat(4) + '>\nendstream');
  set(font, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  set(catalog, `<< /Type /Catalog /Pages ${pagesRoot} 0 R ${outline ? `/Outlines ${outline.root} 0 R /Names << /Dests << /Names [(middle) [${pages[Math.min(149, count - 1)].page} 0 R /FitH 700]] >> >>` : ''} /OpenAction << /S /JavaScript /JS (globalThis.PDF_ACTIVE_EXECUTED = true) >> >>`);
  set(pagesRoot, `<< /Type /Pages /Count ${count} /Kids [${pages.map(p => `${p.page} 0 R`).join(' ')}] >>`);
  for (let i = 0; i < count; i++) {
    const mixed = i % 11 === 7; const rotated = i === 9;
    const width = mixed ? 792 : 612, height = mixed ? 612 : 792;
    const transferFilter = options.transferFilter ? '/ExtGState << /Transfer << /TR << /FunctionType 2 /Domain [0 1] /C0 [0.1] /C1 [0.9] /N 1 >> >> >>' : '';
    set(pages[i].page, `<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${width} ${height}] ${rotated ? `/Rotate ${options.pageRotation ?? 90}` : ''} /Resources << /Font << /F1 ${font} 0 R >> ${image ? `/XObject << /Scan ${image} 0 R >>` : ''} ${transferFilter} >> /Contents ${pages[i].stream} 0 R ${i === 0 ? `/Annots [${annotations.map(a => `${a} 0 R`).join(' ')}]` : ''} >>`);
    const content = options.scan ? 'q 400 0 0 650 50 50 cm /Scan Do Q\n' : `BT /F1 18 Tf 50 ${height - 60} Td (Fast File PDF page ${i + 1}) Tj 0 -35 Td (Selectable offline text ${i + 1}) Tj ET\n`;
    const padding = options.padding ? `%${'x'.repeat(options.padding)}\n` : '';
    const stream = (options.transferFilter ? '/Transfer gs\n' : '') + content + padding;
    set(pages[i].stream, `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }
  const actions = [
    `/Dest [${pages[Math.min(149, count - 1)].page} 0 R /XYZ 0 692 null]`,
    '/A << /S /URI /URI (https://example.com/reader) >>',
    '/A << /S /JavaScript /JS (app.launchURL\\(\\"https://example.com/script\\", true\\)) >>',
    '/A << /S /Launch /F (https://example.com/launch) >>',
    '/A << /S /GoToR /F (https://example.com/remote.pdf) /D [0 /Fit] >>',
    '/A << /S /URI /URI (javascript:alert\\(1\\)) >>',
  ];
  annotations.forEach((id, i) => set(id, `<< /Type /Annot /Subtype /Link /Rect [50 ${620 - i * 35} 250 ${645 - i * 35}] /Border [0 0 1] ${actions[i]} >>`));
  if (outline) {
    set(outline.root, `<< /Type /Outlines /First ${outline.first} 0 R /Last ${outline.bad} 0 R /Count 4 >>`);
    set(outline.first, `<< /Title (Start) /Parent ${outline.root} 0 R /Dest [${pages[0].page} 0 R /Fit] /Next ${outline.middle} 0 R /First ${outline.duplicate} 0 R /Last ${outline.duplicate} 0 R /Count 1 >>`);
    set(outline.duplicate, `<< /Title (Start duplicate) /Parent ${outline.first} 0 R /Dest [${pages[0].page} 0 R /Fit] >>`);
    set(outline.middle, `<< /Title (Middle) /Parent ${outline.root} 0 R /Dest (middle) /Prev ${outline.first} 0 R /Next ${outline.bad} 0 R >>`);
    set(outline.bad, `<< /Title (Broken bookmark) /Parent ${outline.root} 0 R /Dest [9999 /Fit] /Prev ${outline.middle} 0 R >>`);
  }
  if (encrypt) set(encrypt, `<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> /P -4 >>`);
  let output = '%PDF-1.7\n'; const offsets = [0];
  objects.forEach((body, i) => { offsets.push(output.length); output += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = output.length;
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) output += `${String(offset).padStart(10, '0')} 00000 n \n`;
  output += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R ${encrypt ? `/Encrypt ${encrypt} 0 R /ID [<${'ab'.repeat(16)}> <${'ab'.repeat(16)}>]` : ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(output);
}
