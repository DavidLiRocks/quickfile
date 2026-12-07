import assert from 'node:assert/strict';
import path from 'node:path';

export function installedSearchPlans(fixture) {
  const cases = fixture.mode === 'text' ? ['path', 'early', 'late', 'zero', 'dense']
    : fixture.mode === 'mixed' ? ['path', 'early', 'mixed', 'pdf-only'] : [];
  assert(cases.length > 0, 'Installed search batches support text and mixed fixtures');
  const control = fixture.entries[0];
  assert.equal(control.group, 'pinned');
  const file = entry => path.join(fixture.root, entry.path);
  return cases.map(scenario => {
    const testCase = fixture.cases.find(row => row.id === scenario);
    assert(testCase, `No fixture scenario ${scenario}`);
    const matching = new Set(testCase.matches);
    const hits = fixture.entries.filter(entry => matching.has(entry.id));
    assert.equal(hits.length, testCase.matches.length);
    const endpoints = [];
    if (scenario === 'path') endpoints.push({ metric: 'first-path', paths: hits.map(file) });
    if (['early', 'mixed'].includes(scenario)) {
      endpoints.push({ metric: 'first-text', paths: hits.filter(entry => entry.kind === 'text').map(file) });
    }
    if (['mixed', 'pdf-only'].includes(scenario)) {
      endpoints.push({ metric: 'first-pdf', paths: hits.filter(entry => entry.kind === 'text-pdf').map(file) });
    }
    for (const { paths } of endpoints) {
      assert(paths.length > 0 && !paths.includes(file(control)) && !matching.has(control.id),
        `Expected a visible hit and an unmatched unfiltered control for ${scenario}`);
    }
    return {
      profile: 'installed-english', scenario, controlPath: file(control), endpoints: [...endpoints, { metric: 'complete' }],
      cacheState: 'warm app process, file bytes read during preflight, OS page cache may be warm',
      timeoutMs: 12000,
    };
  });
}
