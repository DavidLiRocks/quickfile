import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverage } from './coverage.mjs';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const hash = data => createHash('sha256').update(data).digest('hex');
const previous = JSON.parse(await readFile(path.join(repo, 'tests/acceptance/evidence/checkpoint-01.json'), 'utf8'));
const optionalJson = async file => { try { return JSON.parse(await readFile(path.join(repo, file), 'utf8')); } catch { return null; } };
const intake = await optionalJson('tests/acceptance/evidence/native-intake.json');
const notes = await optionalJson('tests/acceptance/evidence/execution-notes.json');
const acReview = await optionalJson('tests/acceptance/evidence/ac-review.json');
const reviewed = new Map((acReview?.acceptance ?? []).map(row => [row.ac, row]));
if (acReview && (reviewed.size !== 49 || coverage.some(row => !['passed', 'pending', 'failed'].includes(reviewed.get(row.ac)?.verdict)))) {
  throw new Error('Complete49-AC explicit review required; never infer a verdict from case count');
}
for (const row of reviewed.values()) {
  if (row.verdict === 'failed' && !row.failedConditions?.length) throw new Error(`Failed AC requires measured failed conditions: ${row.ac}`);
}
const finalArtifact = await optionalJson('test-results/acceptance/final-artifact.json');
const performance = await optionalJson('tests/acceptance/evidence/performance/performance-current.json');
const baselinePerformance = await optionalJson('tests/acceptance/evidence/performance/performance-5c3c6a-baseline.json');
const currentCandidate = await optionalJson('tests/acceptance/evidence/candidate-current.json');
const performanceMatchesCurrentCandidate = !!currentCandidate && performance?.sourceFingerprint === currentCandidate.sourceFingerprint;
const measuredTimings = performance?.timings?.measured ?? [];
const rssSelections = Object.values(performance?.rss?.formalSelections ?? {});
const stableRssPhases = (performance?.rss?.phases ?? []).filter(row => row.stableBytes !== null);
const formalRssPhases = stableRssPhases.filter(row => !rssSelections.length || rssSelections.some(selected =>
  selected.executionId === row.executionId && selected.scenario === row.scenario));
const cuaReviewFiles = ['checkpoint-02-review.json', 'recovery-merge-review.json', 'checkpoint-03-review.json', 'checkpoint-04-review.json'];
const cuaReviews = await Promise.all(cuaReviewFiles.map(name => optionalJson(`tests/acceptance/evidence/cua/${name}`)));
const artifact = await optionalJson('test-results/acceptance/release-artifact.json');
const artifactV2 = await optionalJson('test-results/acceptance/release-artifact-v2.json');
const installation = await optionalJson('test-results/acceptance/installation.json');
const nativeCases = intake?.cases ?? [];
const completeRuns = new Map();
for (const row of nativeCases.filter(row => row.phaseValidated)) {
  const key = `${row.phase}:${row.runId}`;
  if (!completeRuns.has(key)) completeRuns.set(key, { phase: row.phase, runId: row.runId, executableSha256: row.executableSha256,
    ids: [], namedSubcasesPassed: 0, fullAcVerdict: 'requires-remaining-scenarios-and-final-version-review' });
  const run = completeRuns.get(key);
  if (!run.ids.includes(row.caseId)) { run.ids.push(row.caseId); run.namedSubcasesPassed++; }
}
const issues = {
  'M4-F01': { state: 'review-closed', source: 'docs/0.1/implementation/review-m4.md' },
  'RN-01': { state: 'review-closed', source: 'docs/0.1/implementation/review-native.md' },
  'RN-02': { state: 'review-closed', source: 'docs/0.1/implementation/review-native.md' },
  'M3-R01': { state: 'review-closed-module; full-product-regression-still-required', source: 'docs/0.1/implementation/review-m3.md' },
  'M3-R02': { state: 'review-closed-module; full-product-regression-still-required', source: 'docs/0.1/implementation/review-m3.md' },
  'M3-R03': { state: 'review-closed-module; full-product-regression-still-required', source: 'docs/0.1/implementation/review-m3.md' },
  'M5-F01': { state: 'review-closed-module; native-fix-smoke-reported; independent-product-regression-still-required', source: 'docs/0.1/implementation/review-m5.md', nativeSource: 'docs/0.1/implementation/m6-implementation.md' },
  'M5-F02': { state: 'review-closed-module; full-product-regression-still-required', source: 'docs/0.1/implementation/review-m5.md' },
  'M7-T01': { state: 'review-closed; tool result is not product performance', source: 'docs/0.1/implementation/review-m7-tooling.md' },
  'M7-T02': { state: 'review-closed; static audit is not installation validation', source: 'docs/0.1/implementation/review-m7-tooling.md' },
  'M7-T03': { state: 'review-closed; initial native guard-failed run excluded', source: 'docs/0.1/implementation/review-m7-tooling.md' },
  'M2-N03': { state: 'module-fix-reviewed; root fixed native N03 subcase passed in md run bf2f1cd6-8fa0-4e8c-a923-0ab1aa684217; original failure retained', source: 'docs/0.1/implementation/review-m2.md' },
  'M6-F03': { state: 'review-closed-R3; owner-token and missing reservation', source: 'docs/0.1/implementation/review-m6.md' },
  'M6-F04': { state: 'independent-review-closed; v5 nonminimum create plus3restores actual evidence', source: 'docs/0.1/implementation/review-m6.md' },
  'M6-F05': { state: 'independent-review-closed; finite CSS callback wait; included in final5c3c6a candidate', source: 'docs/0.1/implementation/review-m6.md' },
  'M6-F06': { state: '69009-reviewed-fix-plus20sidebar-and800x560-actual-CUA-pass; AC34-closed-with-v5N30-originalcolors', source: 'tests/acceptance/evidence/cua/checkpoint-04-review.json' },
};
const changed = [];
for (const [name, oldHash] of Object.entries(previous.hashesAtSummary)) {
  if (!name.startsWith('src/') && !/^tests\/(markdown|pdf|html|diagrams|domain)\//.test(name)) continue;
  try { if (hash(await readFile(path.join(repo, name))) !== oldHash) changed.push(name); } catch { changed.push(name); }
}
const status = { recordedAt: new Date().toISOString(), timezone: 'Asia/Shanghai',
  coordination: { nativeWindow: 'root reports all native processes stopped; M7 frozen after evidence import; no further GUI/build/native runs', finalReleaseUI: 'root CUA only; Swift AX drafts archived and disabled',
    reportedGlobalChecks: 'Coordinator global checks and module reviews are versioned reports; nativev2–v5 and trustedCUA evidence retain their own identity' },
  historicalCheckpoint: { path: 'tests/acceptance/evidence/checkpoint-01.json', supersededInputs: changed, interpretation: 'Historical passing component/logic results do not validate current integrated shell' },
  issues, nativeIntakeSource: intake ? 'tests/acceptance/evidence/native-intake.json' : null,
  acReviewSource: acReview ? 'tests/acceptance/evidence/ac-review.json' : null,
  reviewPolicy: acReview?.policy ?? 'No explicit whole-AC review loaded',
  releaseReady: false,
  userSessionRestoration: acReview?.sessionRestoration ?? null,
  currentCandidateEvidence: currentCandidate,
  performanceProgress: performance ? { source: 'tests/acceptance/evidence/performance/performance-current.json',
    candidate: performance.sourceFingerprint, timings: measuredTimings, unmeasured: performance.timings.unmeasured,
    matchesCurrentCandidate: performanceMatchesCurrentCandidate,
    htmlAssociation: performance.htmlAssociation, rss: performance.rss, diagnosticBaselines: performance.diagnosticBaselines ?? [],
    boundary: 'Installedproduction; same-clock external monotonic conservative upper bounds. IncompleteAC35/36/49 remain pending.' } : null,
  executionProgress: { completedNativePhaseRuns: [...completeRuns.values()],
    successfullyExecutedNamedSubcases: [...new Set(nativeCases.filter(row => row.observedResult === 'case-pass' && row.validation !== 'unusable-witness').map(row => `${row.phase}/${row.caseId}`))],
    runInterpretations: notes?.notes ?? [], logOnlyEvidence: notes?.additionalLogOnlyEvidence ?? [],
    remainingActionableChecklist: 'tests/acceptance/NEXT-RUN.md',
    interpretation: 'Raw case markers never auto-pass an AC. Explicit whole-AC review combines actual native/CUA and independent component evidence against the original scene.' },
  finalReleaseCandidateEvidence: finalArtifact ? { source: 'test-results/acceptance/final-artifact.json',
    fingerprint: finalArtifact.receipt?.sourceFingerprint, executableSha256: finalArtifact.receipt?.executableSha256,
    installer: finalArtifact.installer, shell: finalArtifact.shell, diagrams: finalArtifact.diagrams,
    installed: 'root reports actual mounted/installed4filehash equality and deepstrict codesign; runtime is being measured separately',
    candidateRole: baselinePerformance?.candidateRole ?? performance?.candidateRole ?? null,
    verdict: 'measured-candidate-only; consult-scope-and-budget-misses; not subsequent-optimized-candidate-or-full-release-signoff',
    p95MsByMetric: Object.fromEntries((baselinePerformance?.timings?.measured ?? []).map(row => [row.metric, row.p95Ms])),
    rss: baselinePerformance?.rss ?? null } : null,
  releaseCandidateEvidence: { candidate: notes?.releaseCandidate ?? null, staticArtifactSource: artifact ? 'test-results/acceptance/release-artifact.json' : null,
    actualInstaller: artifact?.installer ?? null, independentShell: artifact?.shell ?? null, independentDiagrams: artifact?.diagrams ?? null,
    installation: installation ?? null, verdict: 'superseded-static-measurement-only; no full release/runtime acceptance', p95: null, rss: null },
  additionalReleaseCandidates: artifactV2 ? [{ source: 'test-results/acceptance/release-artifact-v2.json',
    fingerprint: artifactV2.receipt?.sourceFingerprint, installer: artifactV2.installer, shell: artifactV2.shell,
    diagrams: artifactV2.diagrams, verdict: 'candidate-static-only; later native v3 fixes supersede these source inputs; final release build pending', p95: null, rss: null }] : [],
  acceptance: coverage.map(item => {
    const review = reviewed.get(item.ac);
    const cases = (intake?.cases ?? []).filter(row => row.ac.includes(item.ac)).map(row => ({ ...row,
      reviewInterpretation: notes?.notes.find(note => note.runId === row.runId && (note.caseId === row.caseId || note.caseId === '*')) ?? null }));
    const usable = cases.filter(row => row.validation !== 'unusable-witness');
    const external = cuaReviews.flatMap((report, i) => {
      if (!report) return [];
      const path = `tests/acceptance/evidence/cua/${cuaReviewFiles[i]}`;
      return (i === 1 ? ['AC-23', 'AC-24'].includes(item.ac) ? [report] : [] :
        (report.observations ?? []).filter(row => row.ac.includes(item.ac))).map(row => ({ source: path, ...row }));
    });
    return { ac: item.ac, fullProductVerdict: review?.verdict ?? 'pending', status: review ? `${review.verdict}-explicit-original-AC-review` : usable.length ? 'partially-executed-subcases' : 'not-yet-independently-executed-in-product',
    reviewAssessment: review?.assessment ?? null, reviewEvidence: (review?.evidence ?? []).map(id => ({ id, ...acReview.sources[id] })),
    failedConditions: review?.failedConditions ?? [], unmeasuredSubcases: review?.unmeasuredSubcases ?? [],
    acceptedBoundary: review?.acceptedBoundary ?? null,
    existingEvidence: item.existing, preparedNativeCases: item.prepared, caseExecutionResults: cases,
    externalProductEvidence: external,
    issues: [...item.reportedIssuesToRecheck, ...item.closedOriginalIssues].map(id => ({ id, ...issues[id] })),
    remaining: review?.remaining ?? item.remaining, preparationChecklistHistorical: item.remaining,
    releaseMetrics: [35, 36, 49].includes(Number(item.ac.slice(3))) ? {
      status: performance ? 'formal-measurements-recorded; consult-budget-verdicts-and-remaining-work' : 'unmeasured',
      timingSource: performance ? 'tests/acceptance/evidence/performance/timings-completed.jsonl' : null,
      timingSummary: measuredTimings.filter(row => item.ac === 'AC-35' || item.ac === 'AC-49' && row.metric.startsWith('diagram-')),
      rss: performance?.rss ?? null, installerBytes: currentCandidate?.static?.installer?.bytes ?? finalArtifact?.installer?.bytes ?? artifactV2?.installer?.bytes ?? artifact?.installer?.bytes ?? null } : null };
  }),
  totals: { mapped: 49, fullProductPassed: [...reviewed.values()].filter(row => row.verdict === 'passed').length,
    fullProductPending: [...reviewed.values()].filter(row => row.verdict === 'pending').length,
    fullProductFailed: [...reviewed.values()].filter(row => row.verdict === 'failed').length,
    partiallyExecutedAC: new Set((intake?.cases ?? []).filter(row => row.validation !== 'unusable-witness').flatMap(row => row.ac)).size,
    timedMetricsMeasured: measuredTimings.filter(row => row.count === 20 && row.p95Ms !== null).length,
    timingAndRSSCandidate: performance?.sourceFingerprint ?? null,
    currentCandidateTimingSeriesImported: performanceMatchesCurrentCandidate ? measuredTimings.filter(row => row.count === 20 && row.p95Ms !== null).length : 0,
    historical5c3c6aTimingSeriesMeasured: baselinePerformance?.timings?.measured?.length ?? 0,
    rssMeasured: formalRssPhases.length, rssDiagnosticStablePhases: stableRssPhases.length - formalRssPhases.length,
    rssVerdict: performance?.rss?.status ?? 'unmeasured',
    rssMeasurementScope: performance?.rss?.scope ?? 'unmeasured', supersededInstallerSizeMeasured: !!artifact?.installer?.bytes },
};
await mkdir(path.join(repo, 'tests/acceptance/evidence'), { recursive: true });
await writeFile(path.join(repo, 'tests/acceptance/evidence/status-current.json'), JSON.stringify(status, null, 2) + '\n');
console.log(JSON.stringify(status.totals));
