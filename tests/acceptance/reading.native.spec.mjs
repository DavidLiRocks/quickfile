import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { emptySession, fixture, invoke, mdReady, results, scroll, settled, tops, outlineOpen, outlineItem } from './native-helpers.mjs';

// Root's evidence plan includes reading:[21,22]. This phase does not alter
// driver/build configuration and cannot exercise OS-trusted link activation.
describe('Actual product Markdown geometric reading evidence', () => {
  let input;
  before(async () => {
    await emptySession();
    const root = await mkdtemp(path.join(tmpdir(), 'quickfile-reading-'));
    await copyFile(fixture.files['IMG-A'], path.join(root, 'tall.png'));
    const lines = ['# Geometry acceptance', '', '[Second repeat](#repeat-1)', '', '## Start', '', ...Array.from({ length: 45 }, (_, i) => `Head paragraph ${i}\n`)];
    const samples = [];
    const append = (kind, marker, block) => { const start = lines.length; lines.push(...block, ''); samples.push({ kind, marker, start, lines: block.length }); };
    append('code', 'geometry_code_A_0', ['```text', ...Array.from({ length: 80 }, (_, i) => `geometry_code_A_${i}`), '```']);
    lines.push('## Repeat', '', ...Array.from({ length: 20 }, (_, i) => `Middle paragraph ${i}\n`));
    append('table', 'Geometry table', ['| Geometry table | Value |', '| --- | --- |', ...Array.from({ length: 30 }, (_, i) => `| row ${i} | 中文 ${i} |`)]);
    append('image', 'Geometry tall image', ['![Geometry tall image](tall.png)']);
    append('paragraph', 'GEOMETRY_LONG_PARAGRAPH', ['GEOMETRY_LONG_PARAGRAPH ' + '中文宽度变化与段落映射 '.repeat(250)]);
    append('code', 'geometry_code_B_0', ['```text', ...Array.from({ length: 30 }, (_, i) => `geometry_code_B_${i} ${'long_horizontal_'.repeat(30)}`), '```']);
    lines.push('## Repeat', '', ...Array.from({ length: 80 }, (_, i) => `Tail paragraph ${i}\n`), '## End', '', 'Visible end.');
    // Expand only our explicit filler paragraph separators; fixture line indices
    // are then derived independently from the exact bytes written to disk.
    const source = lines.join('\n'), normalizedLines = source.split('\n');
    for (const sample of samples) {
      const wanted = sample.kind === 'code' ? sample.marker : sample.kind === 'image' ? '![Geometry tall image]' : sample.kind === 'table' ? '| Geometry table' : sample.marker;
      sample.start = normalizedLines.findIndex(line => line.includes(wanted));
      if (sample.kind === 'code') sample.start -= 1;
      assert.ok(sample.start >= 0);
    }
    const file = path.join(root, 'geometry.md'); await writeFile(file, source);
    input = { file, samples, sha256: createHash('sha256').update(source).digest('hex'), sourceLines: normalizedLines.length,
      repeatedTitleLines: normalizedLines.map((line, i) => line === '## Repeat' ? i : -1).filter(i => i >= 0) };
    await writeFile(path.join(results, 'reading-input.json'), JSON.stringify(input, null, 2));
    await invoke('native_test_register', { paths: [file] }); await mdReady('Geometry acceptance');
    await browser.waitUntil(() => browser.execute(() => document.querySelector('.qf-md-preview img')?.naturalHeight === 1600), { timeout: 15000 });
    await settled();
  });
  it('N21 AC-07 actual five unequal blocks align both ways within32px, with head/middle/tail clamping recorded', async () => {
    const observed = [];
    for (const sample of input.samples) {
      const geometry = await browser.execute(sample => {
        const content = document.querySelector('.qf-md-preview-content'), source = document.querySelector('.qf-md-source'), preview = document.querySelector('.qf-md-preview');
        const node = sample.kind === 'image' ? content.querySelector('img').closest('p')
          : [...content.querySelectorAll(sample.kind === 'code' ? 'pre' : sample.kind === 'table' ? 'table' : 'p')].find(node => node.textContent.includes(sample.marker));
        if (!node) throw new Error(`Missing actual block ${sample.marker}`);
        const bounds = node.getBoundingClientRect(), lineHeight = parseFloat(getComputedStyle(source.querySelector('pre')).lineHeight);
        return { expectedSource: (sample.start + sample.lines / 2) * lineHeight,
          expectedPreview: bounds.top - content.getBoundingClientRect().top + bounds.height / 2,
          sourceMax: source.scrollHeight - source.clientHeight, previewMax: preview.scrollHeight - preview.clientHeight,
          blockHeight: bounds.height, lineHeight };
      }, sample);
      const sourceTarget = Math.min(geometry.expectedSource, geometry.sourceMax), previewTarget = Math.min(geometry.expectedPreview, geometry.previewMax);
      assert.equal(sourceTarget, geometry.expectedSource, 'Interior block fixture must be reachable without source edge clamp');
      assert.equal(previewTarget, geometry.expectedPreview, 'Interior block fixture must be reachable without preview edge clamp');
      await scroll('source', sourceTarget); const forward = await tops();
      await scroll('preview', previewTarget); const reverse = await tops();
      const row = { sample, geometry, forward, reverse, forwardErrorPx: Math.abs(forward.preview - previewTarget), reverseErrorPx: Math.abs(reverse.source - sourceTarget) };
      observed.push(row); await writeFile(path.join(results, 'N21-block-precision.json'), JSON.stringify(observed, null, 2));
      assert.ok(row.forwardErrorPx <= 32, JSON.stringify(row)); assert.ok(row.reverseErrorPx <= 32, JSON.stringify(row));
    }
    const boundaries = [];
    for (const fraction of [0, .5, 1]) for (const pane of ['source', 'preview']) {
      const max = await browser.execute(pane => { const node = document.querySelector(`.qf-md-${pane}`); return node.scrollHeight - node.clientHeight; }, pane);
      await scroll(pane, max * fraction); const actual = await tops();
      assert.ok(Number.isFinite(actual.source) && Number.isFinite(actual.preview));
      boundaries.push({ pane, fraction, actual, interpretation: fraction === 1 ? 'Each pane clamps to its own reachable viewport end; independent from interior linear interpolation' : 'No whole-document ratio used as oracle' });
    }
    await writeFile(path.join(results, 'N21-boundary-observations.json'), JSON.stringify(boundaries, null, 2));
  });
  it('N22 AC-09 AC-10 repeated outline locates both panes with sync off; synthetic link stays blocked; resize keeps anchor; trusted fragment pending CUA', async () => {
    const runId = process.env.QUICKFILE_ACCEPTANCE_RUN_ID ?? 'unscoped';
    const report = { runId, phase: 'reading', caseId: 'N22', fixtureSha256: input.sha256,
      scope: 'actual outline navigation, synthetic-link rejection and native resize; not OS-trusted fragment activation',
      trustedFragment: 'pending-root-CUA', fullAcVerdict: 'pending-all-required-subcases' };
    try {
    if (await browser.$('.qf-md-controls input').isSelected()) await browser.$('.qf-md-controls input').click();
    await outlineOpen();
    const repeats = await browser.$$('.outline-item').filter(async node => await node.getText() === 'Repeat'); assert.equal(repeats.length, 2);
    await repeats[1].click(); await settled();
    const target = await repeats[1].getAttribute('data-outline-id');
    const offset = () => browser.execute(id => {
      const heading = document.getElementById(id), preview = document.querySelector('.qf-md-preview');
      return heading.getBoundingClientRect().top - preview.getBoundingClientRect().top;
    }, target);
    const outlineOffset = await offset(); assert.ok(Math.abs(outlineOffset) <= 2);
    const expectedSource = await browser.execute(line => line * parseFloat(getComputedStyle(document.querySelector('.qf-md-source pre')).lineHeight), input.repeatedTitleLines[1]);
    const outlinePosition = await tops();
    assert.ok(Math.abs(outlinePosition.source - expectedSource) <= 32, 'Outline must navigate source even with synchronization disabled');
    report.outline = { target, expectedSource, offset: outlineOffset, position: outlinePosition };
    await (await outlineItem('Start')).click(); await settled();
    const link = await browser.$('.qf-md-preview a[data-qf-resource]');
    // The embedded WDIO click implementation scrollsIntoView then calls
    // HTMLElement.click(), producing an untrusted event. Settle its scrolling
    // precondition separately so incidental exposure is not confused with a
    // fragment navigation. Never bypass the window capture trust guard.
    await browser.execute(() => document.querySelector('.qf-md-preview a[data-qf-resource]').scrollIntoView({ block: 'center', inline: 'center' }));
    await settled();
    const beforeClick = { position: await tops(), targetOffset: await offset(), hash: await browser.execute(() => location.hash) };
    assert.ok(Math.abs(beforeClick.targetOffset) > 32, 'Negative link scene must start away from the second repeat');
    const resourceId = await link.getAttribute('data-qf-resource'); assert.ok(resourceId);
    assert.equal(await link.getAttribute('href'), null, 'Product retains an opaque resource ID, not a native default hash navigation');
    await link.click(); await settled();
    const afterClick = { position: await tops(), targetOffset: await offset(), hash: await browser.execute(() => location.hash) };
    report.syntheticLink = { channel: 'embedded-WDIO HTMLElement.click; not OS-trusted', resourceId, before: beforeClick, after: afterClick };
    assert.ok(Math.abs(afterClick.position.source - beforeClick.position.source) <= 32, 'Rejected synthetic link must not move source');
    assert.ok(Math.abs(afterClick.position.preview - beforeClick.position.preview) <= 32, 'Rejected synthetic link must not navigate preview');
    assert.ok(Math.abs(afterClick.targetOffset - beforeClick.targetOffset) <= 32, 'Rejected synthetic link must not reach the distant fragment target');
    assert.equal(afterClick.hash, beforeClick.hash);
    // Continue the independent resize scene through the existing public outline.
    // Trusted fragment success remains a separate root CUA operation.
    await repeats[1].click(); await settled();
    assert.ok(Math.abs(await offset()) <= 2);
    assert.ok(Math.abs((await tops()).source - expectedSource) <= 32);
    const anchorBefore = await offset();
    await invoke('restore_window_size', { width: 800, height: 560 }); await settled();
    const anchorAfter = await offset(); report.resize = { anchorBefore, anchorAfter, position: await tops() };
    assert.ok(Math.abs(anchorAfter - anchorBefore) <= 32, 'Real native window resize retains a known DOM heading anchor');
    assert.equal(await browser.$('.qf-md-controls input').isSelected(), false);
    await invoke('restore_window_size', { width: 1180, height: 800 }); await settled();
    } catch (cause) { report.failure = String(cause); throw cause; }
    finally {
      await writeFile(path.join(results, `reading-link-resize-${runId.replace(/[^a-zA-Z0-9-]/g, '_')}.json`), JSON.stringify(report, null, 2) + '\n');
    }
  });
});
