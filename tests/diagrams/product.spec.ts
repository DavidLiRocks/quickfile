import { expect, test, type Page } from '@playwright/test';
import english from '../../src/i18n/messages/en.json' with { type: 'json' };
import matrix from '../fixtures/diagrams/matrix.json' with { type: 'json' };
import { readFile } from 'node:fs/promises';

const open = async (page: Page, fake = false) => {
  await page.goto(`/tests/diagrams/fixture.html${fake ? '?fake' : ''}`);
  await page.waitForFunction(() => window.diagramFixture?.ready);
};
const settle = (page: Page) => page.evaluate(() => window.diagramFixture.settle());
const stats = (page: Page) => page.evaluate(() => window.diagramFixture.stats());
const calls = async (page: Page, count: number) => { await expect.poll(async () => (await stats(page)).fakeCalls.length).toBe(count); };
const reveal = async (page: Page, index: number) => {
  const preview = page.locator('.qf-md-preview');
  if (await preview.count()) await preview.dispatchEvent('pointerdown');
  await page.locator('.qf-diagram').nth(index).evaluate(node => node.scrollIntoView({ block: 'center' })); await settle(page);
};
const svg = (page: Page, index: number) => page.locator('.qf-diagram').nth(index).locator('img').evaluate(async node => (await fetch((node as HTMLImageElement).src)).text());
const definitions = (source: string, language = 'mermaid') => [{ language, source }];

test('the system architecture flowchart renders its bidirectional IPC edge through the real product service', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/documents/architecture-ipc.md', import.meta.url), 'utf8');
  await open(page); await page.evaluate(text => window.diagramFixture.mount(text), source);
  const diagram = page.locator('.qf-diagram').first(); await expect(diagram).toHaveAttribute('data-diagram-state', 'ready');
  await expect(diagram.locator('img')).toBeVisible();
  const labels = await page.evaluate(raw => new DOMParser().parseFromString(raw, 'image/svg+xml').documentElement.textContent!.replace(/\s/g, ''), await svg(page, 0));
  expect(source).toContain('Clients <-->|"主窗口 capability 白名单 IPC"| Broker');
  expect(labels).toContain('主窗口capability白名单IPC');
});

test('flowchart and graph diagrams render passive br line breaks while rejecting active br variants', async ({ page }) => {
  await open(page);
  const samples = [
    { language: 'mermaid', source: 'flowchart TD\n    A[Salary Certificate<br/>工资证明]\n\n    A --> B[信用卡申请]\n    A --> C[个人贷款]\n\n    style A fill:#dbeafe,stroke:#2563eb,color:#172554', expected: ['SalaryCertificate', '工资证明', '信用卡申请'] },
    { language: 'mermaid', source: 'graph LR\n    A[First<br>Second] -->|Edge<br  />Break| B[Done]', expected: ['First', 'Second', 'Edge', 'Break', 'Done'] },
    { language: 'mermaid', source: '%%{init: {"flowchart": {"rankSpacing": 26, "nodeSpacing": 40}}}%%\nflowchart LR\n    A[延迟 < 200ms] --> B[Please click here]\n    B --> C[a<b]', expected: ['延迟<200ms', 'Pleaseclickhere', 'a<b'] },
    { language: 'mermaid', source: 'flowchart TD\n    A["Save; click here"] --> B\n    B@{ shape: rect, label: "icon: none" }', expected: ['Save;clickhere', 'icon:none'] },
    { language: 'mermaid', source: 'stateDiagram-v2\n    [*] --> Idle\n    Idle: Waiting<BR/>Ready', expected: ['Waiting', 'Ready'] },
    { language: 'mermaid', source: 'timeline\n    2024 : Launch<br/>GA', expected: ['Launch', 'GA'] },
    { language: 'mermaid', source: 'classDiagram\n    class Reader\n    Reader : open()<br/>close()', expected: ['open()close()'] },
    { language: 'mermaid', source: '\n---\ntitle: Bounds\n---\nflowchart TD\nA["a<b and c>d"] --> B["p99<max && avg>min"]', expected: ['Bounds', 'a<bandc>d', 'p99<max&&avg>min'] },
    { language: 'mermaid', source: 'sequenceDiagram\nA->>B: a<b\nNote over B: p99<max', expected: ['a<b', 'p99<max'] },
    { language: 'mermaid', source: 'stateDiagram-v2\nA: a<b', expected: ['a<b'], nodes: 1 },
    { language: 'mermaid', source: 'pie title Sales<br/>Report\n"a<b" : 100', expected: ['SalesReport', 'a<b'] },
  ];
  await page.evaluate(values => window.diagramFixture.direct(values.map(({ language, source }) => ({ language, source }))), samples);
  for (const [index, sample] of samples.entries()) {
    await reveal(page, index);
    const block = page.locator('.qf-diagram').nth(index);
    await expect(block).toHaveAttribute('data-diagram-state', 'ready');
    const clean = await svg(page, index);
    expect(clean).not.toMatch(/<(?:script|foreignObject|image|animate)\b/i);
    const { text, nodes } = await page.evaluate(raw => {
      const doc = new DOMParser().parseFromString(raw, 'image/svg+xml');
      const text = [...doc.querySelectorAll('text')].map(n => n.textContent).join(' ').replace(/\s/g, '');
      return { text, nodes: doc.querySelectorAll('g.node').length };
    }, clean);
    if (sample.nodes !== undefined) expect(nodes).toBe(sample.nodes);
    expect(text).not.toMatch(/<br/i);
    for (const part of sample.expected) expect(text).toContain(part);
  }
  const spacing = [
    { language: 'mermaid', source: '%%{init: {"flowchart": {"rankSpacing": 8, "nodeSpacing": 8}}}%%\nflowchart TD\n    A-->B\n    B-->C' },
    { language: 'mermaid', source: '%%{init: {"flowchart": {"rankSpacing": 200, "nodeSpacing": 200}}}%%\nflowchart TD\n    A-->B\n    B-->C' },
  ];
  await page.evaluate(values => window.diagramFixture.direct(values), spacing);
  await reveal(page, 0); await reveal(page, 1);
  await expect(page.locator('.qf-diagram').nth(0)).toHaveAttribute('data-diagram-state', 'ready');
  await expect(page.locator('.qf-diagram').nth(1)).toHaveAttribute('data-diagram-state', 'ready');
  const boxHeight = (raw: string) => Number((/viewBox="[^"]*\s([\d.]+)"/.exec(raw)?.[1]) ?? 0);
  expect(boxHeight(await svg(page, 1))).toBeGreaterThan(boxHeight(await svg(page, 0)) + 150);
  const bad = [
    { language: 'mermaid', source: 'flowchart TD\nA[x<br onload="evil()">y]' },
    { language: 'mermaid', source: 'flowchart TD\nA[x<b>bold</b>y]' },
    { language: 'mermaid', source: 'flowchart TD\nA[x</br>y]' },
    { language: 'mermaid', source: 'flowchart TD\nA@{ label: "Cost {USD}", icon: "example" }' },
    { language: 'mermaid', source: 'flowchart TD\nA@{ "icon": "example" }' },
  ];
  await page.evaluate(values => window.diagramFixture.direct(values), bad);
  for (let i = 0; i < bad.length; i++) {
    await reveal(page, i);
    await expect(page.locator('.qf-diagram').nth(i)).toHaveAttribute('data-diagram-state', 'error');
    await expect(page.locator('.qf-diagram').nth(i)).toContainText(/disallowed|不允许/i);
  }
});

test('Mermaid applies state spacing independently and respects ER direction statements', async ({ page }) => {
  await open(page);
  const state = 'stateDiagram-v2\nA-->B\nA-->C\nB-->D\nC-->D';
  const er = 'erDiagram\nA ||--o{ B : has';
  const size = async (config: object, body: string) => {
    await page.evaluate(values => window.diagramFixture.direct(values), definitions(`%%{init: ${JSON.stringify(config)}}%%\n${body}`));
    await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'ready');
    const [, , width, height] = /viewBox="([^"]+)"/.exec(await svg(page, 0))![1].split(/\s+/).map(Number);
    return { width, height };
  };
  const compact = await size({ state: { rankSpacing: 8, nodeSpacing: 8 } }, state);
  expect((await size({ state: { rankSpacing: 200, nodeSpacing: 8 } }, state)).height).toBeGreaterThan(compact.height + 150);
  expect((await size({ state: { rankSpacing: 8, nodeSpacing: 200 } }, state)).width).toBeGreaterThan(compact.width + 150);
  const horizontal = { er: { layoutDirection: 'LR' } };
  const vertical = await size({ er: { layoutDirection: 'TB' } }, er);
  expect((await size(horizontal, er)).width).toBeGreaterThan(vertical.width);
  expect(await size(horizontal, er.replace('erDiagram', 'erDiagram\ndirection TB'))).toEqual(vertical);
});

test('all 24 locked semantic samples render through product slots and Blob images offline', async ({ page }, info) => {
  const external: string[] = [];
  page.on('request', request => { if (/^https?:/.test(request.url()) && !request.url().startsWith('http://127.0.0.1:1433/')) external.push(request.url()); });
  await open(page);
  const source = matrix.map(sample => `# ${sample.id}\n\n\`\`\`${sample.engine}\n${sample.source}\n\`\`\`\n`).join('\n');
  await page.evaluate(text => window.diagramFixture.mount(text), source);
  for (const [index, sample] of matrix.entries()) {
    await reveal(page, index);
    const block = page.locator('.qf-diagram').nth(index);
    await expect(block, sample.id).toHaveAttribute('data-diagram-state', 'ready');
    const clean = await svg(page, index);
    const text = await page.evaluate(raw => [...new DOMParser().parseFromString(raw, 'image/svg+xml').querySelectorAll('text')].map(node => node.textContent).join(' ').replace(/\s/g, ''), clean);
    for (const label of sample.labels) expect(text, `${sample.id}: ${label}`).toContain(label.replace(/\s/g, ''));
    expect(clean).not.toMatch(/<(?:script|foreignObject|image|animate)\b/i);
    expect(await block.locator('img').getAttribute('src')).toMatch(/^blob:/);
    expect(await block.locator('img').evaluate(n => (n as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
  expect(external).toEqual([]);
  expect((await page.evaluate(() => window.diagramFixture.headings())).length).toBe(24);
  expect((await stats(page)).events.filter(e => e.state === 'ready')).toHaveLength(24);
  await info.attach('product-matrix-timings', { body: JSON.stringify((await stats(page)).events.filter(e => e.state === 'ready'), null, 2), contentType: 'application/json' });
  await page.evaluate(() => window.diagramFixture.dispose());
  expect((await stats(page)).created).toBe((await stats(page)).revoked);
  await expect(page.locator('.qf-diagram-measurement,dialog')).toHaveCount(0);
});

test('case/first-word aliases route real DOT, flowchart and sequence grammars', async ({ page }) => {
  await open(page);
  const samples = [
    { language: 'GRAPHVIZ linenums', source: 'digraph {subgraph cluster_app {label="App"; A; B;} A->B}', text: 'App' },
    { language: 'FLOWCHART extra', source: '%% comment\nflowchart LR\nA[Mermaid]-->B[Done]', text: 'Mermaid' },
    { language: 'flowchart', source: 'st=>start: Legacy\nc=>condition: Ready?\ne=>end: Done\nst->c\nc(yes)->e\nc(no)->st', text: 'Legacy' },
    { language: 'Sequence-Diagram simple', source: 'Title: Legacy sequence\nA->B: Request\nB-->A: Reply\nNote right of B: Done', text: 'Legacy sequence' },
  ];
  await page.evaluate(values => window.diagramFixture.direct(values), samples);
  for (const [index, sample] of samples.entries()) {
    await reveal(page, index); await expect(page.locator('.qf-diagram').nth(index)).toHaveAttribute('data-diagram-state', 'ready');
    expect(await svg(page, index)).toContain(sample.text);
  }
  expect((await stats(page)).events.filter(e => e.state === 'ready').map(e => e.engine)).toEqual(['dot', 'mermaid', 'flow', 'sequence']);
});

test('ambiguous, deferred, unknown, invalid and normal code remain independent local blocks', async ({ page }) => {
  await open(page);
  const source = [
    '# Body', 'ordinary body remains readable',
    '```javascript\nconst ordinary = "flowchart LR";\n```',
    '```\nflowchart LR\nA-->B\n```',
    ...['plantuml', 'puml', 'd2', 'nomnoml'].map(language => `\`\`\`${language}\nflowchart LR\nA-->B\n\`\`\``),
    '```flowchart\nconst value = "a=>start: Guess"\n```',
    '```mermaid\nxychart-beta\n x-axis [a,b]\n bar [1,2]\n```',
    '```mermaid\nflowchart LR\n A[\n```',
    '```flow\na=>start: Healthy\nb=>end: Done\na->b\n```',
  ].join('\n\n');
  await page.evaluate(text => window.diagramFixture.mount(text), source);
  await expect(page.locator('.qf-diagram')).toHaveCount(8);
  for (let i = 0; i < 8; i++) {
    await reveal(page, i);
    await expect(page.locator('.qf-diagram').nth(i)).toHaveAttribute('data-diagram-state', i === 7 ? 'ready' : i === 6 ? 'error' : 'unsupported');
    if (i !== 7) await expect(page.locator('.qf-diagram').nth(i).locator('.qf-diagram-source')).toBeVisible();
  }
  await expect(page.locator('.qf-md-preview-content')).toContainText('ordinary body remains readable');
  expect(await page.locator('.qf-md-preview-content pre').filter({ hasText: 'ordinary =' }).count()).toBe(1);
  expect(await page.evaluate(() => window.diagramFixture.headings().map(h => h.label))).toEqual(['Body']);
});

test('real engines reject links, callbacks, resource loads and security configuration before layout', async ({ page }) => {
  await open(page); const external: string[] = [];
  page.on('request', request => { if (request.url().includes('evil.invalid')) external.push(request.url()); });
  const bad = [
    { language: 'mermaid', source: 'flowchart LR\n A-->B\n click A "https://evil.invalid/click"' },
    { language: 'mermaid', source: 'flowchart LR\n A@{ img: "https://evil.invalid/image", label: "Image" }' },
    { language: 'mermaid', source: '%%{init: {"securityLevel":"loose"}}%%\nflowchart LR\n A-->B' },
    { language: 'mermaid', source: '---\nconfig:\n securityLevel: loose\n---\nflowchart LR\n A-->B' },
    { language: 'mermaid', source: '%%{init: {}}%%---\nconfig:\n  fontFamily: monospace\n---\nflowchart LR\n A-->B' },
    { language: 'dot', source: 'digraph {a [image="https://evil.invalid/dot"]}' },
    { language: 'flow', source: 'a=>operation: Go:>https://evil.invalid/go' },
  ];
  await page.evaluate(values => window.diagramFixture.direct(values), bad);
  for (let i = 0; i < bad.length; i++) {
    await reveal(page, i); await expect(page.locator('.qf-diagram').nth(i)).toHaveAttribute('data-diagram-state', 'error');
    await expect(page.locator('.qf-diagram').nth(i)).toContainText(/不允许|不受支持|disallowed|unsupported/i);
  }
  expect(external).toEqual([]); await expect(page.locator('.qf-diagram-surface svg,.qf-diagram a')).toHaveCount(0);
});

test('input and real parser model limits fail per block and do not block a healthy diagram', async ({ page }) => {
  await open(page);
  const samples = [
    { language: 'mermaid', source: `flowchart LR\n${' '.repeat(32768)}` },
    { language: 'flow', source: 'a=>start: Start\n'.repeat(1001) },
    { language: 'mermaid', source: `flowchart LR\n${Array.from({ length: 201 }, (_, i) => `n${i}[Node]`).join('\n')}` },
    { language: 'flow', source: Array.from({ length: 201 }, (_, i) => `a${i}=>operation: Node`).join('\n') },
    { language: 'sequence', source: Array.from({ length: 201 }, (_, i) => `participant A${i}`).join('\n') },
    { language: 'dot', source: `digraph {${Array.from({ length: 201 }, (_, i) => `a${i}`).join(';')}}` },
    { language: 'dot', source: `digraph { {${Array.from({ length: 21 }, (_, i) => `a${i}`).join(';')}} -> {${Array.from({ length: 20 }, (_, i) => `b${i}`).join(';')}} }` },
    { language: 'sequence', source: 'A->B: Still readable' },
  ];
  await page.evaluate(values => window.diagramFixture.direct(values), samples);
  for (let i = 0; i < samples.length; i++) {
    await reveal(page, i); await expect(page.locator('.qf-diagram').nth(i)).toHaveAttribute('data-diagram-state', i === 7 ? 'ready' : 'error');
  }
  expect(await svg(page, 7)).toContain('Still readable');
});

test('accessible viewer fits, zooms 10–400%, scrolls, shows source and returns Escape focus without moving the document', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A-->B'));
  await calls(page, 1); await page.evaluate(() => window.diagramFixture.resolve(0, { width: 1600, height: 1200 }));
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  const expand = block.getByRole('button', { name: /放大图表/ }); await expand.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /放大图表/ }); await expect(dialog).toBeVisible();
  const range = dialog.getByRole('slider', { name: '图表缩放百分比' }); await expect(range).toHaveAttribute('min', '10'); await expect(range).toHaveAttribute('max', '400');
  await range.fill('200'); await range.dispatchEvent('input');
  expect(await dialog.locator('.qf-diagram-modal-viewport').evaluate(n => n.scrollWidth > n.clientWidth && n.scrollHeight > n.clientHeight)).toBe(true);
  await range.fill('50'); await range.dispatchEvent('input'); await expect(dialog.locator('output')).toHaveText('50%');
  await dialog.getByRole('button', { name: /适合窗口/ }).click();
  await expect(dialog.getByRole('button', { name: /适合窗口/ })).toHaveAttribute('aria-pressed', 'true');
  expect((await modalGeometry(page)).fits).toBe(true);
  await dialog.getByRole('button', { name: /查看定义/ }).click(); await expect(dialog.locator('pre')).toContainText('A-->B');
  await dialog.getByRole('button', { name: /查看图表/ }).click();
  await dialog.locator('.qf-diagram-modal-viewport').focus(); await page.keyboard.press('Tab'); await expect(dialog.getByRole('button', { name: /缩小/ })).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(dialog.locator('.qf-diagram-modal-viewport')).toBeFocused();
  const top = await page.locator('.direct-scroll').evaluate(n => n.scrollTop); await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0); await expect(expand).toBeFocused();
  expect(await page.locator('.direct-scroll').evaluate(n => n.scrollTop)).toBe(top);
  expect((await stats(page)).images).toBe(1);
});

test('review: committing the real hidden staging surface renders an already intersecting diagram without scrolling', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.diagramFixture.mount('# Staged\n\n```mermaid\nflowchart LR\n A[Staged]-->B[Visible]\n```', true));
  await settle(page);
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'pending');
  const before = await block.evaluate(element => {
    (window as any).stagedDiagram = element; const rect = element.getBoundingClientRect();
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height, visibility: getComputedStyle(element).visibility };
  });
  expect(before.visibility).toBe('hidden'); expect((await stats(page)).events.filter(e => e.state === 'rendering')).toHaveLength(0);
  await page.evaluate(() => window.diagramFixture.commitStage());
  const after = await block.evaluate(element => {
    const rect = element.getBoundingClientRect(); return { sameNode: element === (window as any).stagedDiagram, top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  });
  expect(after).toEqual({ sameNode: true, top: before.top, left: before.left, width: before.width, height: before.height });
  await expect(block).toHaveAttribute('data-diagram-state', 'ready', { timeout: 3000 });
  expect(await svg(page, 0)).toContain('Staged');
});

test('review: ancestor class visibility changes wake a pending diagram with unchanged geometry', async ({ page }) => {
  await open(page); await page.addStyleTag({ content: '#reader.review-hidden { visibility:hidden }' });
  await page.locator('#reader').evaluate(element => element.classList.add('review-hidden'));
  await page.evaluate(values => window.diagramFixture.direct(values), definitions('digraph { a[label="Class visibility"]; a->b }', 'dot'));
  await settle(page); const block = page.locator('.qf-diagram');
  await expect(block).toHaveAttribute('data-diagram-state', 'pending');
  await page.locator('#reader').evaluate(element => element.classList.remove('review-hidden'));
  await expect(block).toHaveAttribute('data-diagram-state', 'ready', { timeout: 3000 });
  expect(await svg(page, 0)).toContain('Class visibility');
});

const modalGeometry = (page: Page) => page.locator('.qf-diagram-modal-viewport').evaluate(viewport => {
  const image = viewport.querySelector('img')!; const rect = image.getBoundingClientRect(); const bounds = viewport.getBoundingClientRect();
  const style = getComputedStyle(viewport);
  const left = bounds.left + viewport.clientLeft + parseFloat(style.paddingLeft);
  const top = bounds.top + viewport.clientTop + parseFloat(style.paddingTop);
  const right = bounds.left + viewport.clientLeft + viewport.clientWidth - parseFloat(style.paddingRight);
  const bottom = bounds.top + viewport.clientTop + viewport.clientHeight - parseFloat(style.paddingBottom);
  return { image: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
    available: { left, top, right, bottom }, viewport: { width: viewport.clientWidth, height: viewport.clientHeight, scrollWidth: viewport.scrollWidth, scrollHeight: viewport.scrollHeight },
    fits: rect.left >= left - 1 && rect.top >= top - 1 && rect.right <= right + 1 && rect.bottom <= bottom + 1 && viewport.scrollWidth <= viewport.clientWidth + 1 && viewport.scrollHeight <= viewport.clientHeight + 1 };
});

test('review: fit at 800×560 contains the actual large image in both available axes and refits after resize', async ({ page }, info) => {
  await open(page); await page.setViewportSize({ width: 800, height: 560 });
  await page.evaluate(values => window.diagramFixture.direct(values), definitions('digraph { a [label="适合窗口", shape=box, fixedsize=true, width=20, height=15]; }', 'dot'));
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  await block.getByRole('button', { name: /放大查看/ }).click();
  const dialog = page.getByRole('dialog'); const range = dialog.getByRole('slider');
  await range.fill('200'); await range.dispatchEvent('input');
  expect((await modalGeometry(page)).fits).toBe(false);
  await dialog.getByRole('button', { name: /适合窗口/ }).click();
  await expect.poll(async () => (await modalGeometry(page)).fits, { timeout: 3000 }).toBe(true);
  const minimum = await modalGeometry(page); expect(minimum.image.width).toBeGreaterThan(100);
  await page.setViewportSize({ width: 680, height: 480 });
  await expect.poll(async () => (await modalGeometry(page)).fits, { timeout: 3000 }).toBe(true);
  await info.attach('review-fit-geometry', { body: JSON.stringify({ minimum, smaller: await modalGeometry(page) }, null, 2), contentType: 'application/json' });
});

// AC03-42 keeps the enlarged view across theme changes. Escape must still
// restore focus to the original trigger, including after a failed replacement.
test('real theme replacement retains diagram zoom and focus until Escape', async ({ page }, info) => {
  await open(page); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A[Theme]-->B[Focus]'));
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  const expand = block.getByRole('button', { name: english['diagram.expand'] });
  const trigger = await expand.elementHandle();
  await expand.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  const zoom = dialog.getByRole('slider');
  await zoom.fill('137'); await zoom.dispatchEvent('input'); await zoom.focus();
  for (const theme of ['dark', 'light'] as const) {
    const image = dialog.getByRole('img');
    const old = await image.getAttribute('src');
    expect(old).toBeTruthy();
    await page.evaluate(value => window.diagramFixture.theme(value), theme);
    await expect(dialog).toHaveAttribute('data-theme', theme);
    await expect(block).toHaveAttribute('data-diagram-state', 'ready');
    await expect(image).toBeVisible();
    await expect(image).not.toHaveAttribute('src', old!);
    expect(await image.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(zoom).toHaveValue('137'); await expect(zoom).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0); await expect(expand).toBeFocused();
  expect(await trigger!.evaluate(button => button.isConnected && button === document.activeElement)).toBe(true);
  await info.attach('review-theme-focus', { body: JSON.stringify(await page.evaluate(() => ({ active: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') }))), contentType: 'application/json' });
});

test('theme replacement keeps the last readable image during a pending render and after failure', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A[Theme]-->B[Pending]'));
  await calls(page, 1); await page.evaluate(() => window.diagramFixture.resolve(0));
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  const expand = block.getByRole('button', { name: english['diagram.expand'] });
  await expand.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  const image = dialog.getByRole('img');
  const close = dialog.getByRole('button', { name: english['diagram.close'] });
  const old = await image.getAttribute('src');
  expect(old).toBeTruthy();
  await page.evaluate(() => window.diagramFixture.theme('dark')); await calls(page, 2);
  await expect(image).toHaveAttribute('src', old!); await expect(close).toBeFocused();
  await page.evaluate(() => window.diagramFixture.reject(1)); await expect(block).toHaveAttribute('data-diagram-state', 'error');
  await expect(image).toHaveAttribute('src', old!); await expect(image).toBeVisible(); await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0); await expect(expand).toBeFocused();
  await expect(block.getByRole('img')).toHaveAttribute('src', old!);
  expect(await svg(page, 0)).toContain('result-0');
});

test('more than 20 mixed blocks stay lazy and later scroll targets render with offscreen leases reclaimed', async ({ page }) => {
  await open(page);
  const samples = Array.from({ length: 64 }, (_, i) => {
    const language = ['mermaid', 'dot', 'flow', 'sequence'][i % 4];
    const source = [ `flowchart LR\n A[Diagram ${i}]-->B[Done]`, `digraph {a[label="Diagram ${i}"];a->b}`, `a=>start: Diagram ${i}\nb=>end: Done\na->b`, `A->B: Diagram ${i}` ][i % 4];
    return { language, source };
  });
  await page.evaluate(values => window.diagramFixture.direct(values), samples);
  await expect(page.locator('.qf-diagram').first()).toHaveAttribute('data-diagram-state', 'ready');
  await page.evaluate(() => window.diagramFixture.prioritize(0));
  expect((await stats(page)).blocks).toBe(64); expect((await stats(page)).pending).toBeLessThanOrEqual(20);
  expect((await stats(page)).events.filter(e => e.state === 'rendering').length).toBeLessThan(20);
  await reveal(page, 63); await expect(page.locator('.qf-diagram').nth(63)).toHaveAttribute('data-diagram-state', 'ready');
  expect(await svg(page, 63)).toContain('Diagram 63');
  await expect.poll(async () => (await stats(page)).images).toBeLessThanOrEqual(8);
  await expect(page.locator('.qf-diagram').first().locator('img')).toHaveCount(0);
  const before = await stats(page); expect(before.revoked).toBeGreaterThan(0);
  expect(before.events.filter(event => event.blockId === 'direct-0' && event.state === 'rendering')).toHaveLength(1);
  await page.evaluate(() => window.diagramFixture.abort());
  await expect.poll(async () => (await stats(page)).blocks).toBe(0); expect((await stats(page)).created).toBe((await stats(page)).revoked);
  await expect(page.locator('.qf-diagram-measurement')).toHaveCount(0);
});

test('ten mixed Chinese/emoji diagrams stay readable at narrow width, support keyboard source and follow system theme', async ({ page }, info) => {
  await open(page); await page.setViewportSize({ width: 680, height: 520 }); await page.emulateMedia({ colorScheme: 'dark' });
  const samples = [
    { language: 'mermaid', source: 'flowchart LR\n A[中文读取 📄 这是一段用于验证窄窗口适宽显示的长标签]-->B[本地预览]' },
    { language: 'dot', source: 'digraph { a [label="中文文件 📄"]; a->b[label="本地读取"]; }' },
    { language: 'flow', source: 'a=>start: 中文开始\nb=>condition: 可以读取？\nc=>end: 完成\na->b\nb(yes)->c\nb(no)->a' },
    { language: 'sequence', source: 'Title: 文档读取\n读者->加载器: 请求 📄\nNote right of 加载器: 保持离线' },
  ];
  const source = '# Reader\n\n' + Array.from({ length: 10 }, (_, i) => samples[i % 4]).map(s => `\`\`\`${s.language}\n${s.source}\n\`\`\``).join('\n\n');
  await page.evaluate(text => window.diagramFixture.mount(text), source);
  for (let i = 0; i < 10; i++) {
    await reveal(page, i); const block = page.locator('.qf-diagram').nth(i);
    await expect(block).toHaveAttribute('data-diagram-state', 'ready'); await expect(block).toHaveAttribute('data-theme', 'dark');
    expect(await svg(page, i)).toMatch(/中文|文档/);
    const geometry = await block.locator('.qf-diagram-surface').evaluate(surface => ({ width: surface.clientWidth, image: surface.querySelector('img')!.getBoundingClientRect().width, background: getComputedStyle(surface).backgroundColor }));
    expect(geometry.image).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.background).toBe(await block.evaluate(node => getComputedStyle(node).backgroundColor));
    const toggle = block.locator('[data-diagram-action=source]');
    await toggle.focus(); await page.keyboard.press('Space');
    await expect(block.locator('pre')).toBeVisible(); await toggle.focus(); await page.keyboard.press('Enter');
    await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  }
  expect(await page.evaluate(() => window.diagramFixture.headings().map(h => h.label))).toEqual(['Reader']);
  const block = page.locator('.qf-diagram').last();
  const darkSurface = await block.locator('.qf-diagram-surface').evaluate(node => getComputedStyle(node).backgroundColor);
  await info.attach('narrow-dark-chinese', { body: await block.screenshot(), contentType: 'image/png' });
  await page.emulateMedia({ colorScheme: 'light' }); await expect(block).toHaveAttribute('data-theme', 'light');
  await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  await expect(block.locator('.qf-diagram-surface')).not.toHaveCSS('background-color', darkSurface);
});

test('duplicates reuse clean SVG by theme and release every Blob on disposal', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct([...values, ...values]), definitions('flowchart LR\n A-->B'));
  await calls(page, 1); await page.evaluate(() => window.diagramFixture.resolve(0));
  await expect(page.locator('[data-diagram-state="ready"]')).toHaveCount(2); expect((await stats(page)).fakeCalls).toHaveLength(1);
  expect((await stats(page)).events.filter(e => e.state === 'ready' && e.cacheHit)).toHaveLength(1);
  await page.evaluate(() => window.diagramFixture.theme('dark')); await calls(page, 2); await page.evaluate(() => window.diagramFixture.resolve(1));
  await expect(page.locator('[data-diagram-state="ready"][data-theme="dark"]')).toHaveCount(2);
  await page.evaluate(() => window.diagramFixture.theme('light')); await expect(page.locator('[data-diagram-state="ready"][data-theme="light"]')).toHaveCount(2);
  expect((await stats(page)).fakeCalls).toHaveLength(2); expect((await stats(page)).peak).toBe(1);
  expect((await stats(page)).cacheEntries).toBe(2); expect((await stats(page)).estimatedPixels).toBeGreaterThan(0);
  await page.evaluate(() => window.diagramFixture.dispose()); const result = await stats(page);
  expect(result.created).toBe(result.revoked); expect(result.cacheBytes).toBe(0); expect(result.images).toBe(0);
});

test('output observer sees exact immutable cleaned commits and cache hits, without affecting reading when it throws', async ({ page }) => {
  await page.goto('/tests/diagrams/fixture.html?fake&observe'); await page.waitForFunction(() => window.diagramFixture?.ready);
  await page.evaluate(values => window.diagramFixture.direct([...values, ...values]), definitions('flowchart LR\n Observe-->B'));
  await calls(page, 1);
  await page.evaluate(() => window.diagramFixture.resolve(0, { raw: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="160"><script>bad()</script><rect width="20" height="20"/><text x="20" y="40">Observed label</text></svg>' }));
  await expect(page.locator('[data-diagram-state="ready"]')).toHaveCount(2);
  const observation = await page.evaluate(() => window.diagramFixture.observation());
  expect(observation.count).toBe(2);
  expect(observation.records.map(record => record.output.cacheHit)).toEqual([false, true]);
  for (const [index, record] of observation.records.entries()) {
    expect(record.immutable).toBe(true); expect(record.committed).toBe(true);
    expect(record.output).toMatchObject({ phase: 'committed', blockId: `direct-${index}`, documentId: 'fixture-1', generation: 1, attempt: 0,
      engine: 'mermaid', theme: 'light', width: 400, height: 160, decodedWidth: 400, decodedHeight: 160, diagramType: 'flowchart' });
    expect(record.output.svg).toBe(await svg(page, index)); expect(record.output.svg).not.toContain('<script');
    expect(record.output.svgNodes).toBeLessThan(10);
  }
  await page.evaluate(() => { window.diagramFixture.observerOptions({ throwOutput: true }); window.diagramFixture.theme('dark'); });
  await calls(page, 2); await page.evaluate(() => window.diagramFixture.resolve(1));
  await expect(page.locator('[data-diagram-state="ready"][data-theme="dark"]')).toHaveCount(2);
  expect((await page.evaluate(() => window.diagramFixture.observation())).count).toBe(4);
  await page.evaluate(() => window.diagramFixture.dispose());
  expect((await page.evaluate(() => window.diagramFixture.observation())).records).toEqual([]);
  const result = await stats(page); expect(result).toMatchObject({ images: 0, decodedNodes: 0, cacheBytes: 0, blocks: 0 });
  expect(result.created).toBe(result.revoked);
});

test('output observer ignores cancelled generations, attempts and callbacks invalidated at commit notification', async ({ page }) => {
  await page.goto('/tests/diagrams/fixture.html?fake&observe'); await page.waitForFunction(() => window.diagramFixture?.ready);
  await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n Old-->B')); await calls(page, 1);
  await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n Current-->B'));
  await page.evaluate(() => window.diagramFixture.resolve(0, { label: 'Late old generation' })); await calls(page, 2);
  const block = page.locator('.qf-diagram');
  await block.getByRole('button', { name: english['diagram.source'] }).click(); await block.getByRole('button', { name: english['diagram.rendered'] }).click();
  await page.evaluate(() => window.diagramFixture.resolve(1, { label: 'Late old attempt' })); await calls(page, 3);
  expect((await page.evaluate(() => window.diagramFixture.observation())).count).toBe(0);
  await page.evaluate(() => window.diagramFixture.resolve(2, { label: 'Current commit' }));
  await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  const observed = await page.evaluate(() => window.diagramFixture.observation()); expect(observed.count).toBe(1);
  expect(observed.records[0]!.output).toMatchObject({ generation: 2, attempt: 2 }); expect(observed.records[0]!.output.svg).toContain('Current commit');
  await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n CancelAtReady-->B')); await calls(page, 4);
  await page.evaluate(() => { window.diagramFixture.observerOptions({ cancelOnReady: true }); window.diagramFixture.resolve(3); });
  await expect.poll(async () => (await stats(page)).blocks).toBe(0);
  expect(await page.evaluate(() => window.diagramFixture.observation())).toEqual({ count: 1, records: [] });
});

test('output observer never receives SVG rejected by the document budget', async ({ page }) => {
  await page.goto('/tests/diagrams/fixture.html?fake&observe'); await page.waitForFunction(() => window.diagramFixture?.ready);
  await page.evaluate(values => window.diagramFixture.direct(values, 100), definitions('flowchart LR\n Budget-->B')); await calls(page, 1);
  await page.evaluate(() => window.diagramFixture.resolve(0, { raw: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80">${'<path d="M0 0L2 2"/>'.repeat(120)}</svg>` }));
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'error');
  expect(await page.evaluate(() => window.diagramFixture.observation())).toEqual({ count: 0, records: [] });
  expect((await stats(page)).created).toBe(0);
});

test('synchronous attach leaves Markdown mount responsive, and old generations cannot populate a new document', async ({ page }) => {
  await open(page, true);
  await page.evaluate(() => window.diagramFixture.mount('# Old\n\n```mermaid\nflowchart LR\nOld-->A\n```'));
  await calls(page, 1); const before = await stats(page);
  expect(before.attachAsync).toBe(false); expect(before.mountMs).toBeLessThan(1000); await expect(page.locator('.qf-md-preview h1')).toHaveText('Old');
  await page.evaluate(() => window.diagramFixture.mount('# New\n\n```mermaid\nflowchart LR\nNew-->B\n```'));
  await page.evaluate(old => { window.diagramFixture.staleAttach(old); }, before.generation);
  expect((await stats(page)).blocks).toBe(1); expect((await stats(page)).fakeCalls).toHaveLength(1);
  await page.evaluate(() => window.diagramFixture.resolve(0, { label: 'LATE OLD' })); await calls(page, 2);
  await page.evaluate(() => window.diagramFixture.resolve(1, { label: 'CURRENT NEW' }));
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'ready');
  expect(await svg(page, 0)).toContain('CURRENT NEW'); expect(await svg(page, 0)).not.toContain('LATE OLD');
  expect((await stats(page)).events.some(e => e.state === 'ready' && e.generation === before.generation)).toBe(false);
  await expect(page.locator('#stale')).toBeEmpty(); expect((await stats(page)).peak).toBe(1);
});

test('source cancellation and retries stamp attempts, discarding both late successes and late errors', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A-->B'));
  await calls(page, 1); const block = page.locator('.qf-diagram');
  await block.getByRole('button', { name: english['diagram.source'] }).click(); await block.getByRole('button', { name: english['diagram.rendered'] }).click();
  await page.evaluate(() => window.diagramFixture.resolve(0, { label: 'STALE ATTEMPT' })); await calls(page, 2);
  await page.evaluate(() => window.diagramFixture.reject(1, 'DOT_HARD_TIMEOUT'));
  await expect(block).toHaveAttribute('data-diagram-state', 'error'); await expect(block).toContainText(english['error.dot_hard_timeout']);
  await block.getByRole('button', { name: english['common.retry'] }).click(); await calls(page, 3);
  await block.getByRole('button', { name: english['diagram.source'] }).click(); await block.getByRole('button', { name: english['diagram.rendered'] }).click();
  await page.evaluate(() => window.diagramFixture.reject(2, 'LATE ERROR')); await calls(page, 4);
  await page.evaluate(() => window.diagramFixture.resolve(3, { label: 'FINAL ATTEMPT' }));
  await expect(block).toHaveAttribute('data-diagram-state', 'ready'); expect(await svg(page, 0)).toContain('FINAL ATTEMPT');
  expect(await svg(page, 0)).not.toContain('STALE ATTEMPT'); await expect(block).not.toContainText('LATE ERROR'); expect((await stats(page)).peak).toBe(1);
});

test('presentation cleans untrusted SVG again and charges actual decoded nodes before creating a Blob', async ({ page }) => {
  await open(page, true); const external: string[] = [];
  page.on('request', request => { if (request.url().includes('evil.invalid')) external.push(request.url()); });
  await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A-->B'));
  await calls(page, 1);
  await page.evaluate(() => window.diagramFixture.resolve(0, { raw: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="80"><style>@import url(https://evil.invalid/css);text{fill:green}</style><script>window.bad=true</script><foreignObject>bad</foreignObject><image href="https://evil.invalid/img"/><a href="https://evil.invalid/go"><text x="5" y="30" onload="bad()">Readable</text></a><rect width="4" height="4"/></svg>' }));
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'ready');
  const clean = await svg(page, 0); expect(clean).toContain('Readable'); expect(clean).not.toMatch(/evil.invalid|foreignObject|<script|onload|<image|<a\b/);
  expect((await stats(page)).decodedNodes).toBeLessThan(10); expect(Math.max(...(await stats(page)).reservations)).toBeLessThan(100);
  expect(external).toEqual([]); await expect(page.locator('.qf-diagram-surface svg')).toHaveCount(0);
  const created = (await stats(page)).created;
  await page.evaluate(values => window.diagramFixture.direct(values, 100), definitions('flowchart LR\n Budget-->B'));
  await calls(page, 2); await page.evaluate(() => window.diagramFixture.resolve(1, { raw: `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80">${'<path d="M0 0L2 2"/>'.repeat(120)}</svg>` }));
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'error');
  await expect(page.locator('.qf-diagram')).toContainText(english['error.diagram_document_node_limit']); expect((await stats(page)).created).toBe(created);
});

test('SVG byte/node overflow stays local, and explicit navigation promotes an offscreen task', async ({ page }) => {
  await open(page, true);
  const samples = Array.from({ length: 30 }, (_, i) => ({ language: 'mermaid', source: `flowchart LR\n A[${i}]-->B` }));
  await page.evaluate(values => window.diagramFixture.direct(values), samples); await calls(page, 1);
  await page.evaluate(() => window.diagramFixture.prioritize(29));
  await page.evaluate(() => window.diagramFixture.resolve(0, { raw: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${' '.repeat(2 * 1024 * 1024)}</svg>` }));
  await calls(page, 2); expect((await stats(page)).fakeCalls[1]!.source).toContain('[29]');
  await page.evaluate(() => window.diagramFixture.resolve(1, { raw: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${'<path/>'.repeat(10001)}</svg>` }));
  await expect(page.locator('.qf-diagram').nth(29)).toHaveAttribute('data-diagram-state', 'error');
  await expect(page.locator('.qf-diagram').first()).toHaveAttribute('data-diagram-state', 'error');
  expect((await stats(page)).created).toBe(0); expect((await stats(page)).peak).toBe(1);
});

test('scrolling away during image decode cancels its lease without a false error or late attachment', async ({ page }) => {
  await page.addInitScript(() => {
    const nativeDecode = HTMLImageElement.prototype.decode; let delayed = false;
    HTMLImageElement.prototype.decode = function () {
      if (!delayed && this.src.startsWith('blob:')) {
        delayed = true; (window as any).decodeStarted = true;
        return new Promise<void>((resolve, reject) => { (window as any).releaseDecode = () => nativeDecode.call(this).then(resolve, reject); });
      }
      return nativeDecode.call(this);
    };
  });
  await open(page, true);
  await page.evaluate(values => window.diagramFixture.direct(values), Array.from({ length: 30 }, (_, i) => ({ language: 'mermaid', source: `flowchart LR\n A[${i}]-->B` })));
  await calls(page, 1); await page.evaluate(() => window.diagramFixture.resolve(0));
  await page.waitForFunction(() => (window as any).decodeStarted);
  await page.evaluate(() => window.diagramFixture.prioritize(29)); await reveal(page, 29); await calls(page, 2);
  expect((await stats(page)).fakeCalls[1]!.source).toContain('[29]');
  // The first lease must already be gone while its decoder is still unresolved.
  expect(await stats(page)).toMatchObject({ created: 1, revoked: 1, images: 0, decodedNodes: 0, estimatedPixels: 0 });
  await page.evaluate(() => { (window as any).releaseDecode(); window.diagramFixture.resolve(1); });
  await expect(page.locator('.qf-diagram').nth(29)).toHaveAttribute('data-diagram-state', 'ready');
  await expect(page.locator('.qf-diagram').first()).toHaveAttribute('data-diagram-state', 'pending');
  expect((await stats(page)).events.some(e => e.blockId === 'direct-0' && e.state === 'error')).toBe(false);
  expect((await stats(page)).revoked).toBeGreaterThan(0); expect((await stats(page)).peak).toBe(1);
});

test('background cancellation pauses layouts and resumes a fresh attempt without accepting the old result', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n Background-->B'));
  await calls(page, 1);
  await page.evaluate(() => {
    (window as any).fixtureHidden = true;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (window as any).fixtureHidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange')); window.diagramFixture.resolve(0, { label: 'OLD BACKGROUND' });
  });
  await settle(page); expect((await stats(page)).fakeCalls).toHaveLength(1); expect((await stats(page)).images).toBe(0);
  await page.evaluate(() => { (window as any).fixtureHidden = false; document.dispatchEvent(new Event('visibilitychange')); });
  await calls(page, 2); await page.evaluate(() => window.diagramFixture.resolve(1, { label: 'FOREGROUND' }));
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'ready'); expect(await svg(page, 0)).toContain('FOREGROUND');
  expect(await svg(page, 0)).not.toContain('OLD BACKGROUND');
});

test('a document with no room for controls keeps a minimal source fallback across theme changes', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values, 1), definitions('flowchart LR\n NoRoom-->B'));
  await expect(page.locator('.slot')).toContainText(english['error.diagram_document_node_limit']);
  await page.evaluate(() => window.diagramFixture.theme('dark')); await settle(page);
  expect((await stats(page)).fakeCalls).toHaveLength(0); expect((await stats(page)).images).toBe(0);
  await expect(page.locator('.slot')).toContainText('NoRoom-->B'); expect((await stats(page)).reservations).toEqual([0]);
});

for (const replacement of ['source', 'error'] as const) test(`M2 remeasures a tall diagram shrinking to short ${replacement} without leaving the current chapter`, async ({ page }) => {
  await open(page, true);
  const paragraphs = Array.from({ length: 18 }, (_, i) => `Paragraph ${i}. ${'Reading content 中文. '.repeat(8)}`).join('\n\n');
  const source = `# Top\n\n\`\`\`mermaid\nflowchart LR\n A-->B\n\`\`\`\n\n# Current chapter\n\n${paragraphs}`;
  await page.evaluate(text => window.diagramFixture.mount(text), source); await calls(page, 1);
  await page.evaluate(() => window.diagramFixture.resolve(0, { width: 450, height: 2400 }));
  await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'ready');
  await page.evaluate(() => window.diagramFixture.navigate(1));
  await page.locator('.qf-md-preview').dispatchEvent('pointerdown'); await settle(page);
  const offset = () => page.evaluate(() => {
    const heading = document.querySelectorAll('.qf-md-preview h1')[1]!;
    return heading.getBoundingClientRect().top - document.querySelector('.qf-md-preview')!.getBoundingClientRect().top;
  });
  const before = await offset();
  if (replacement === 'source') {
    await page.locator('.qf-diagram').getByRole('button', { name: /查看源码/ }).evaluate(button => (button as HTMLButtonElement).click());
  } else {
    await page.evaluate(() => { window.diagramFixture.theme('dark'); window.diagramFixture.prioritize(0); });
    await calls(page, 2); await page.evaluate(() => window.diagramFixture.reject(1, 'Syntax error'));
    await expect(page.locator('.qf-diagram')).toHaveAttribute('data-diagram-state', 'error');
  }
  await settle(page); expect(Math.abs(await offset() - before)).toBeLessThanOrEqual(2);
  expect(await page.locator('.qf-diagram').evaluate(n => n.getBoundingClientRect().height)).toBeLessThan(500);
  expect(await page.evaluate(() => window.diagramFixture.headings().map(h => h.label))).toEqual(['Top', 'Current chapter']);
  await page.setViewportSize({ width: 900, height: 640 }); await settle(page); expect(Math.abs(await offset() - before)).toBeLessThanOrEqual(2);
});

test('diagram actions use icons and the enlarged view zooms with modified wheel and pinch', async ({ page }) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A-->B'));
  await calls(page, 1); await page.evaluate(() => window.diagramFixture.resolve(0, { width: 1400, height: 900 }));
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  for (const button of await block.locator('button:visible').all()) { expect(await button.textContent()).toBe(''); await expect(button.locator('svg')).toHaveCount(1); }
  await block.getByRole('button', { name: /放大查看/ }).click(); const dialog = page.locator('.qf-diagram-modal');
  for (const button of await dialog.getByRole('button').all()) { expect(await button.textContent()).toBe(''); await expect(button.locator('svg')).toHaveCount(1); }
  const viewport = dialog.locator('.qf-diagram-modal-viewport'), image = viewport.locator('img');
  const before = await image.evaluate(node => node.getBoundingClientRect().width); await viewport.hover();
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -200); await page.keyboard.up('Control');
  await expect.poll(() => image.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(before);
  const zoomed = await image.evaluate(node => node.getBoundingClientRect().width);
  await viewport.dispatchEvent('wheel', { deltaY: -50, metaKey: true, clientX: 450, clientY: 300 });
  await expect.poll(() => image.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(zoomed);
  const pinchBefore = await image.evaluate(node => node.getBoundingClientRect().width);
  await viewport.evaluate(node => { node.dispatchEvent(new Event('gesturestart', { cancelable: true })); const event = new Event('gesturechange', { cancelable: true }); Object.assign(event, { scale: 1.2, clientX: 450, clientY: 300 }); node.dispatchEvent(event); });
  await expect.poll(() => image.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(pinchBefore);
  const font = await dialog.locator('output').evaluate(node => ({ size: getComputedStyle(node).fontSize, family: getComputedStyle(node).fontFamily }));
  expect(font.size).toBe('12px'); expect(font.family).toContain('sans-serif');
  await dialog.getByRole('button', { name: /关闭放大视图/ }).click(); await expect(dialog).toHaveCount(0);
});

const openScrollableDiagram = async (page: Page) => {
  await open(page, true); await page.evaluate(values => window.diagramFixture.direct(values), definitions('flowchart LR\n A-->B'));
  await calls(page, 1); await page.evaluate(() => window.diagramFixture.resolve(0, { width: 1600, height: 1200 }));
  const block = page.locator('.qf-diagram'); await expect(block).toHaveAttribute('data-diagram-state', 'ready');
  await block.getByRole('button', { name: /放大查看/ }).click();
  const dialog = page.locator('.qf-diagram-modal'), viewport = dialog.locator('.qf-diagram-modal-viewport');
  const range = dialog.getByRole('slider'); await range.fill('200'); await range.dispatchEvent('input');
  await viewport.evaluate(node => { node.scrollLeft = 400; node.scrollTop = 400; });
  return { dialog, viewport, image: viewport.locator('img') };
};

test('enlarged diagram two-axis scrolling pans without changing zoom or moving the document', async ({ page }) => {
  const { viewport, image } = await openScrollableDiagram(page);
  const width = await image.evaluate(node => node.getBoundingClientRect().width);
  const documentTop = await page.locator('.direct-scroll').evaluate(node => node.scrollTop);
  await viewport.hover(); await page.mouse.wheel(150, 120);
  await expect.poll(() => viewport.evaluate(node => node.scrollLeft)).toBeGreaterThan(500);
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(500);
  expect(await image.evaluate(node => node.getBoundingClientRect().width)).toBe(width);
  await page.mouse.wheel(-100, -80);
  await expect.poll(() => viewport.evaluate(node => node.scrollLeft)).toBeLessThan(500);
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeLessThan(500);
  expect(await image.evaluate(node => node.getBoundingClientRect().width)).toBe(width);
  expect(await page.locator('.direct-scroll').evaluate(node => node.scrollTop)).toBe(documentTop);
});

test('native pinch owns overlapping wheel events once and releases scrolling when it ends', async ({ page }) => {
  const { viewport } = await openScrollableDiagram(page);
  const result = await viewport.evaluate(node => {
    const image = node.querySelector('img')!, rect = node.getBoundingClientRect();
    const clientX = rect.left + node.clientWidth / 2, clientY = rect.top + node.clientHeight / 2;
    const width = () => image.getBoundingClientRect().width;
    const gesture = (type: string, scale: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { scale, clientX, clientY });
      (type === 'gestureend' ? node.closest('dialog')! : node).dispatchEvent(event); return event.defaultPrevented;
    };
    const wheel = (ctrlKey: boolean) => {
      const event = new WheelEvent('wheel', { deltaY: -100, ctrlKey, clientX, clientY, bubbles: true, cancelable: true });
      node.dispatchEvent(event); return event.defaultPrevented;
    };
    const before = width(), startPrevented = gesture('gesturestart', 1);
    const duplicatePrevented = wheel(true), afterDuplicate = width();
    const changePrevented = gesture('gesturechange', 1.2), afterChange = width();
    const movePrevented = wheel(false), afterMove = width();
    gesture('gesturechange', 1.4); const afterSecondChange = width();
    const endPrevented = gesture('gestureend', 1.4), scrollPrevented = wheel(false);
    const afterEnd = width(); wheel(true); const afterNewPinch = width();
    return { before, startPrevented, duplicatePrevented, afterDuplicate, changePrevented, afterChange,
      movePrevented, afterMove, afterSecondChange, endPrevented, scrollPrevented, afterEnd, afterNewPinch };
  });
  expect(result.startPrevented).toBe(true); expect(result.duplicatePrevented).toBe(true);
  expect(result.afterDuplicate).toBe(result.before);
  expect(result.changePrevented).toBe(true); expect(result.afterChange).toBeCloseTo(result.before * 1.2, 0);
  expect(result.movePrevented).toBe(true); expect(result.afterMove).toBe(result.afterChange);
  expect(result.afterSecondChange).toBeCloseTo(result.before * 1.4, 0);
  expect(result.endPrevented).toBe(true); expect(result.scrollPrevented).toBe(false);
  expect(result.afterEnd).toBe(result.afterSecondChange); expect(result.afterNewPinch).toBeGreaterThan(result.afterEnd);
});

test('switching enlarged diagram to source clears pinch ownership and leaves source scrolling alone', async ({ page }) => {
  const { dialog, viewport, image } = await openScrollableDiagram(page);
  await viewport.dispatchEvent('gesturestart', { scale: 1 });
  await dialog.getByRole('button', { name: /查看源码/ }).click();
  const prevented = await viewport.evaluate(node => {
    const events = [new WheelEvent('wheel', { deltaY: 100, cancelable: true }),
      new WheelEvent('wheel', { deltaY: -50, ctrlKey: true, cancelable: true }),
      new Event('gesturechange', { cancelable: true })];
    Object.assign(events[2], { scale: 1.4 });
    return events.map(event => { node.dispatchEvent(event); return event.defaultPrevented; });
  });
  expect(prevented).toEqual([false, false, false]);
  await dialog.getByRole('button', { name: /返回图表/ }).click();
  const before = await image.evaluate(node => node.getBoundingClientRect().width);
  await viewport.dispatchEvent('gesturechange', { scale: 1.4, clientX: 450, clientY: 300 });
  expect(await image.evaluate(node => node.getBoundingClientRect().width)).toBe(before);
  await viewport.dispatchEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: 450, clientY: 300 });
  expect(await image.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(before);
  const scrollPrevented = await viewport.evaluate(node => {
    const event = new WheelEvent('wheel', { deltaY: 100, cancelable: true }); node.dispatchEvent(event); return event.defaultPrevented;
  });
  expect(scrollPrevented).toBe(false);
});
