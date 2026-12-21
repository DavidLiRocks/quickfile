import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const indicator = (page: Page) => page.locator('.rw-toolbar .rw-zoom');
const presets = [50, 75, 90, 100, 110, 125, 150, 175, 200];
async function selectPdfZoom(page: Page, percent: number) {
  await indicator(page).click();
  await page.getByRole('menuitem', { name: `${percent}%`, exact: true }).click();
}
const font = (page: Page) => page.locator('.rw-source .cm-scroller');
async function open(page: Page, id: string) {
  await page.evaluate(id => window.productTest.open([id]), id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar&share=enabled&locale=en&persist-session');
  await page.waitForFunction(() => !!window.productTest);
});

async function restart(page: Page) {
  await page.evaluate(() => window.productTest.nativeClose('quit'));
  await page.waitForFunction(() => window.productTest.closeGate()?.allowed);
  await page.reload();
  await page.waitForFunction(() => window.productTest?.snapshot().pending === null);
}

test('zoom saves in the background without closing preview search', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.command('find'));
  const search = page.locator('.qf-preview-find input[type=search]');
  await search.fill('Original');
  await page.evaluate(() => window.productTest.command('zoom-in'));
  await expect.poll(() => page.evaluate(() => window.productTest.savedSession().documents[0]?.viewState))
    .toMatchObject({ kind: 'markdown', zoomPercent: 110 });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('Original');
});

test('normal exit restores each text document’s zoom, including split preview and a subsequent reset', async ({ page }) => {
  await open(page, 'plain');
  await page.keyboard.press('Meta+-');
  await open(page, 'code');
  await page.keyboard.press('Meta+=');
  await open(page, 'html');
  await page.keyboard.press('Meta+-');
  await page.keyboard.press('Meta+-');
  await open(page, 'md');
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  await page.keyboard.press('Meta+=');
  await page.keyboard.press('Meta+=');
  await restart(page);

  await expect(indicator(page)).toHaveText('125%');
  await expect(font(page)).toHaveCSS('font-size', '16.25px');
  await expect(page.locator('.qf-md-preview-content p').first()).toHaveCSS('font-size', '20px');
  for (const [id, percent] of [['plain', 90], ['code', 110], ['html', 75]] as const) {
    await page.evaluate(id => window.productTest.app().activate(id), id);
    await expect(indicator(page)).toHaveText(`${percent}%`);
  }
  await expect(page.locator('iframe.html-reader')).toHaveCSS('transform', 'matrix(0.75, 0, 0, 0.75, 0, 0)');
  await indicator(page).click();
  await restart(page);
  await expect(page.locator('iframe.html-reader')).toBeVisible();
  await expect(indicator(page)).toBeHidden();
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(indicator(page)).toHaveText('125%');
});

test('closing a document removes its saved zoom even when the same file is reopened', async ({ page }) => {
  await open(page, 'md');
  await page.keyboard.press('Meta+=');
  await expect(indicator(page)).toHaveText('110%');
  await page.evaluate(() => window.productTest.app().close('md'));
  await open(page, 'md');
  await expect(indicator(page)).toBeHidden();
  await expect(page.locator('.qf-md-preview-content p').first()).toHaveCSS('font-size', '16px');
});

test('zoom resets on the first mouse release across a preview refresh without stealing focus', async ({ page }) => {
  await open(page, 'md');
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  const editor = page.locator('.cm-content'), zoom = indicator(page);
  await editor.click();
  await page.keyboard.press('Meta+=');
  await zoom.hover();
  await page.mouse.down();
  await page.evaluate(() => window.productTest.app().editing!.workspace.setPreviewStatus({ documentId: 'md' }));
  await page.mouse.up();
  await expect(zoom).toBeHidden();
  await expect(font(page)).toHaveCSS('font-size', '13px');
  await expect(editor).toBeFocused();
});

test('zoom reset still activates if its label is redrawn during the click', async ({ page }) => {
  await open(page, 'md');
  await page.keyboard.press('Meta+=');
  const zoom = indicator(page);
  await zoom.hover();
  await page.mouse.down();
  await zoom.evaluate(button => {
    const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode()!;
    text.parentNode!.replaceChild(text.cloneNode(), text);
  });
  await page.mouse.up();
  await expect(zoom).toBeHidden();
});

test('one mouse release resets zoom even if the toolbar reinserts the pressed button', async ({ page }) => {
  await open(page, 'md');
  await page.keyboard.press('Meta+=');
  const zoom = indicator(page);
  await zoom.hover();
  await page.mouse.down();
  await zoom.evaluate(button => {
    const parent = button.parentElement!, next = button.nextSibling;
    button.remove();
    parent.insertBefore(button, next);
  });
  await page.mouse.up();
  await expect(zoom).toBeHidden();
  await expect(page.locator('.qf-md-preview-content p').first()).toHaveCSS('font-size', '16px');
});

test('a cancelled press, right click or release from outside the percentage does not reset zoom', async ({ page }) => {
  await open(page, 'md');
  await page.keyboard.press('Meta+-');
  const zoom = indicator(page);
  await zoom.click({ button: 'right' });
  await expect(zoom).toHaveText('90%');
  await zoom.hover();
  await page.mouse.down();
  await expect(zoom).toBeVisible();
  await page.mouse.move(600, 400);
  await page.mouse.up();
  await expect(zoom).toHaveText('90%');
  await page.mouse.down();
  await zoom.hover();
  await page.mouse.up();
  await expect(zoom).toHaveText('90%');
  await zoom.click();
  await expect(zoom).toBeHidden();
});

test('toolbar zoom remains visible until one click resets to 100% without a popup', async ({ page }) => {
  await open(page, 'md');
  await page.clock.install();
  const zoom = indicator(page);
  await expect(zoom).toBeHidden();
  await page.keyboard.press('Meta+=');
  await page.clock.fastForward(5000);
  await expect(zoom).toBeVisible();
  await expect(zoom).toHaveText('110%');
  await zoom.hover();
  await expect(zoom).toHaveAttribute('title', 'Reset to 100%');
  await expect(zoom).toHaveAccessibleName('Reset to 100%');
  for (const attribute of ['aria-haspopup', 'aria-expanded', 'aria-controls']) {
    await expect(zoom).not.toHaveAttribute(attribute);
  }
  await zoom.click();
  await expect(zoom).toBeHidden();
  await expect(page.locator('.rw-popover')).toBeHidden();
  await expect(page.locator('.qf-md-preview-content p').first()).toHaveCSS('font-size', '16px');
  await page.keyboard.press('Meta+-');
  await expect(zoom).toHaveText('90%');
  await zoom.click();
  await expect(zoom).toBeHidden();
  await expect(page.locator('.rw-popover')).toBeHidden();
});

test('switching back from PDF restores the one-step zoom button and keyboard activation', async ({ page }) => {
  await open(page, 'md');
  await page.keyboard.press('Meta+=');
  const zoom = indicator(page);
  await open(page, 'pdf');
  await expect(zoom).toHaveAttribute('aria-haspopup', 'menu');
  await selectPdfZoom(page, 100);
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(zoom).toHaveText('110%');
  await expect(zoom).toHaveAttribute('title', 'Reset to 100%');
  await expect(zoom).not.toHaveAttribute('aria-haspopup');
  await zoom.press('Enter');
  await expect(zoom).toBeHidden();
  await expect(page.locator('.rw-toolbar button:focus')).toHaveCount(1);
  await expect(page.locator('.rw-popover')).toBeHidden();
});

test('Markdown shortcuts visit every preset in both directions and stop at the limits', async ({ page }) => {
  await open(page, 'md');
  const zoom = indicator(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Meta+-');
  for (const [key, levels] of [['=', presets], ['-', [...presets].reverse()]] as const) {
    for (const percent of levels) {
      if (percent === 100) await expect(zoom).toBeHidden();
      else await expect(zoom).toHaveText(`${percent}%`);
      await page.keyboard.press(`Meta+${key}`);
    }
  }
  await expect(zoom).toHaveText('50%');
});

test('Markdown zoom keeps the same chapter at both limits and ignores unrelated chords', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', Array.from({ length: 60 }, (_, i) =>
    `## Section ${i}\n\n${'Reading paragraph. '.repeat(15)}\n\n`).join('')));
  await open(page, 'md');
  const heading = page.getByRole('heading', { name: 'Section 30', exact: true });
  await heading.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await expect(heading).toBeInViewport();
  await page.keyboard.press('Meta+Alt+-');
  await expect(indicator(page)).toBeHidden();
  for (const [key, count, percent] of [['=', 6, 200], ['-', 8, 50], ['0', 2, 100]] as const) {
    for (let i = 0; i < count; i++) await page.keyboard.press(`Meta+${key}`);
    if (percent === 100) await expect(indicator(page)).toBeHidden();
    else await expect(indicator(page)).toHaveText(`${percent}%`);
    await expect(heading).toBeInViewport();
  }
});

test('Markdown zoom follows the current document through preview, split and source', async ({ page }) => {
  await open(page, 'md');
  const paragraph = page.locator('.qf-md-preview-content p').first();
  await expect(paragraph).toHaveCSS('font-size', '16px');
  const toolbar = page.locator('.rw-toolbar'), initial = await toolbar.boundingBox();
  await page.keyboard.press('Meta+=');
  await expect(indicator(page)).toHaveText('110%');
  await expect(paragraph).toHaveCSS('font-size', '17.6px');
  expect(await toolbar.boundingBox()).toEqual(initial);
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  const width = await page.locator('.rw-source').evaluate(el => el.clientWidth);
  await expect(font(page)).toHaveCSS('font-size', '14.3px');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Meta+Shift+=');
  await expect(font(page)).toHaveCSS('font-size', '16.25px');
  await expect(paragraph).toHaveCSS('font-size', '20px');
  await indicator(page).click();
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect(font(page)).toHaveCSS('font-size', '13px');
  await expect(paragraph).toHaveCSS('font-size', '16px');
  expect(await page.locator('.rw-source').evaluate(el => el.clientWidth)).toBe(width);
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.keyboard.press('Meta+-');
  await expect(font(page)).toHaveCSS('font-size', '11.7px');
  await open(page, 'other');
  await expect(page.locator('.qf-md-preview-content')).toContainText('Second document.');
  await expect(indicator(page)).toBeHidden();
  await expect(paragraph).toHaveCSS('font-size', '16px');
  await page.evaluate(() => window.productTest.app().activate('md'));
  await expect(indicator(page)).toHaveText('90%');
  await expect(font(page)).toHaveCSS('font-size', '11.7px');
  await page.keyboard.press('Meta+0');
  await expect(font(page)).toHaveCSS('font-size', '13px');
  await expect(indicator(page)).toBeHidden();
});

for (const id of ['plain', 'code']) {
  test(`${id} zoom retains the reading line, selection and undo history`, async ({ page }) => {
    await page.evaluate(id => window.productTest.update(id,
      Array.from({ length: 600 }, (_, i) => `line ${i}`).join('\n')), id);
    await open(page, id);
    await expect(font(page)).toBeVisible();
    const readingLine = () => page.evaluate(() => {
      const source = window.productTest.app().editing!.workspace.editor.sourceViewport;
      return source.yToLine(source.geometry().scrollTop);
    });
    await page.evaluate(() => {
      const { view, sourceViewport } = window.productTest.app().editing!.workspace.editor;
      view.focus();
      const anchor = view.state.doc.line(305).from;
      view.dispatch({ selection: { anchor, head: anchor + 4 } });
      sourceViewport.scrollTo(sourceViewport.lineToY(300));
    });
    await expect.poll(readingLine).toBeCloseTo(300, 0);
    const before = await page.evaluate(id => window.productTest.buffer(id), id);
    await page.keyboard.press('Meta+=');
    await expect(font(page)).toHaveCSS('font-size', '14.3px');
    await expect.poll(readingLine).toBeCloseTo(300, 0);
    const metrics = await page.evaluate(() => {
      const view = window.productTest.app().editing!.workspace.editor.view;
      const height = (selector: string) => view.dom.querySelector(selector)!.getBoundingClientRect().height;
      return { selected: view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
        line: height('.cm-line'), gutter: height('.cm-lineNumbers .cm-gutterElement:not(:first-child)') };
    });
    expect(metrics.selected).toBe('line');
    expect(metrics.gutter).toBeCloseTo(metrics.line, 0);
    await page.keyboard.press('Meta+0');
    await expect(font(page)).toHaveCSS('font-size', '13px');
    await expect.poll(readingLine).toBeCloseTo(300, 0);
    expect(await page.evaluate(id => window.productTest.buffer(id), id)).toEqual(before);
    await page.keyboard.type('x');
    await page.keyboard.press('Meta+-');
    await indicator(page).click();
    await page.keyboard.press('Meta+z');
    expect(await page.evaluate(id => window.productTest.buffer(id).text, id)).toBe(before.text);
  });
}

test('PDF reset is fixed 100% and follows the same zoom steps and bounds as the toolbar', async ({ page }) => {
  await open(page, 'pdf');
  const zoom = page.locator('.rw-zoom'), fit = page.getByRole('button', { name: 'Fit Page' });
  await expect(zoom).toHaveText(/\d+%/);
  await fit.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  const fitted = parseInt((await zoom.innerText()), 10);
  await page.keyboard.press('Meta+=');
  await expect(zoom).toHaveText(`${presets.find(percent => percent > fitted)}%`);
  await selectPdfZoom(page, 100);
  await expect(zoom).toHaveText('100%');
  await expect(fit).toHaveAttribute('aria-pressed', 'false');
  for (const percent of [90, 75, 50, 50]) {
    await page.keyboard.press('Meta+-');
    await expect(zoom).toHaveText(`${percent}%`);
  }
  await expect(page.locator('.rw-feedback')).toBeHidden();
  await page.keyboard.press('Meta+0');
  await expect(zoom).toHaveText('100%');
  await expect(indicator(page)).toHaveCount(1);
  await page.keyboard.press('Meta+=');
  await expect(zoom).toHaveText('110%');
  await page.getByRole('button', { name: 'Zoom In', exact: true }).click();
  await expect(zoom).toHaveText('125%');
  await page.getByRole('button', { name: 'Zoom Out', exact: true }).click();
  await expect(zoom).toHaveText('110%');
  await page.keyboard.press('Meta+-');
  await expect(zoom).toHaveText('100%');
  await zoom.click();
  const picker = page.getByRole('menu', { name: 'PDF zoom' });
  await expect(picker.getByRole('menuitem')).toHaveText(presets.map(percent => `${percent}%`));
  await picker.getByRole('menuitem', { name: '110%', exact: true }).click();
  await expect(zoom).toHaveText('110%');
});

test('static HTML zoom keeps the pane size and original reading paragraph in split view', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('html', Array.from({ length: 100 }, (_, i) =>
    `<h2>Part ${i}</h2><p>${'An example sentence. '.repeat(16)}</p>`).join('')));
  await open(page, 'html');
  const frame = page.locator('iframe.html-reader');
  await expect(frame).toBeVisible();
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  const heading = frame.contentFrame().getByText('Part 50', { exact: true });
  await heading.evaluate(el => el.scrollIntoView());
  await expect(heading).toBeInViewport();
  const width = (await frame.boundingBox())!.width;
  await page.evaluate(() => window.productTest.command('zoom-in'));
  await expect(font(page)).toHaveCSS('font-size', '14.3px');
  await expect(frame).toHaveCSS('transform', 'matrix(1.1, 0, 0, 1.1, 0, 0)');
  expect((await frame.boundingBox())!.width).toBeCloseTo(width, 0);
  await expect(heading).toBeInViewport();
  await indicator(page).click();
  await expect(font(page)).toHaveCSS('font-size', '13px');
  await expect(heading).toBeInViewport();
});
