import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repo, json, sha256, aggregate } from './common.mjs';

export async function auditCoverage(plan, root = repo) {
  const errors = [], states = new Set(['passed', 'failed', 'unverified']);
  const source = await readFile(path.join(root, plan.source.path));
  if (sha256(source) !== plan.source.sha256) errors.push('SPEC_DRIFT');
  const lines = source.toString('utf8').split('\n');
  const expectedIds = Array.from({ length: 54 }, (_, n) => `AC02-${String(n + 1).padStart(2, '0')}`);
  if (JSON.stringify(plan.entries.map(entry => entry.id)) !== JSON.stringify(expectedIds)) errors.push('EXPECTED_54_ORDERED_UNIQUE_ACS');
  let checkpointCount = 0;
  for (const entry of plan.entries) {
    if (!states.has(entry.status)) errors.push(`${entry.id}:INVALID_STATUS`);
    const row = lines[entry.source.line - 1]?.split('|').slice(1, -1).map(item => item.trim());
    if (JSON.stringify(row) !== JSON.stringify([entry.id, entry.source.scenario, entry.source.criteria, entry.source.requirements])) errors.push(`${entry.id}:SOURCE_ROW_DRIFT`);
    if (!entry.checkpoints?.length || !entry.testReferences?.length || !entry.gaps?.length || !entry.targetEvidence?.directory) errors.push(`${entry.id}:MISSING_PLAN`);
    const ids = new Set();
    for (const cp of entry.checkpoints ?? []) {
      checkpointCount++;
      if (!cp.scenario || !cp.target || ids.has(cp.id) || !cp.id.startsWith(entry.id + '.')) errors.push(`${entry.id}:INVALID_CHECKPOINT`);
      ids.add(cp.id);
      if (!['partial-source-mapping', 'not-evidenced'].includes(cp.sourceCoverage?.classification) || !cp.sourceCoverage?.gap || !cp.sourceCoverage?.scope || !Array.isArray(cp.sourceCoverage?.references)) errors.push(`${cp.id}:MISSING_SOURCE_COVERAGE`);
      for (const reference of cp.sourceCoverage?.references ?? []) if (!reference.behavior || !entry.testReferences.some(test => test.path === reference.path)) errors.push(`${cp.id}:INVALID_SOURCE_REFERENCE`);
      if (!states.has(cp.status)) errors.push(`${cp.id}:INVALID_STATUS`);
      if (!['partial-source-mapping', 'not-evidenced'].includes(cp.sourceCoverage?.classification) || !cp.sourceCoverage?.gap || !cp.sourceCoverage?.scope) errors.push(`${cp.id}:MISSING_SUBSCENARIO_MAPPING`);
      if (cp.sourceCoverage?.classification === 'partial-source-mapping' && !cp.sourceCoverage.references?.length) errors.push(`${cp.id}:MISSING_PARTIAL_REFERENCES`);
      for (const reference of cp.sourceCoverage?.references ?? []) if (!entry.testReferences.some(test => test.path === reference.path && test.behavior === reference.behavior)) errors.push(`${cp.id}:UNLINKED_TEST_REFERENCE`);
      for (const part of cp.candidateParts ?? []) {
        const candidate = plan.candidateHistory?.find(item => item.sourceFingerprint === part.candidate);
        if (!candidate || !states.has(part.status) || !['release-static', 'installed-copy-static'].includes(part.level) || !part.scope || !part.evidence?.path || !/^[0-9a-f]{64}$/.test(part.evidence?.sha256 ?? '')) {
          errors.push(`${cp.id}:INVALID_CANDIDATE_PART`); continue;
        }
        try {
          const bytes = await readFile(path.resolve(root, part.evidence.path)), report = JSON.parse(bytes);
          if (sha256(bytes) !== part.evidence.sha256 || report.candidate?.sourceFingerprint !== part.candidate) errors.push(`${cp.id}:CANDIDATE_PART_HASH_OR_ID_MISMATCH`);
          const item = report.checks?.find(check => check.id === part.evidence.checkId);
          if (!item || item.status !== part.status) errors.push(`${cp.id}:CANDIDATE_PART_CHECK_MISMATCH`);
        } catch { errors.push(`${cp.id}:CANDIDATE_PART_EVIDENCE_MISSING`); }
      }
      if (cp.status !== 'unverified') {
        if (!plan.finalCandidate || !cp.evidence?.length) errors.push(`${cp.id}:MISSING_RUNTIME_EVIDENCE`);
        for (const evidence of cp.evidence ?? []) {
          if (evidence.candidate !== plan.finalCandidate?.sourceFingerprint || !['installed-release', 'actual-WKWebView'].includes(evidence.level)) errors.push(`${cp.id}:WRONG_CANDIDATE_OR_LEVEL`);
          if (!evidence.path || !/^[0-9a-f]{64}$/.test(evidence.sha256 ?? '')) errors.push(`${cp.id}:MISSING_EVIDENCE_HASH`);
          else {
            try {
              const bytes = await readFile(path.resolve(root, evidence.path));
              if (sha256(bytes) !== evidence.sha256) errors.push(`${cp.id}:EVIDENCE_HASH_MISMATCH`);
              const result = JSON.parse(bytes);
              if (result.checkpointId !== cp.id || result.status !== cp.status || result.candidate?.sourceFingerprint !== plan.finalCandidate?.sourceFingerprint
                || !['executableSha256', 'installerSha256', 'frontendManifestSha256'].every(key => /^[0-9a-f]{64}$/.test(result.candidate?.[key] ?? '') && result.candidate[key] === plan.finalCandidate?.[key])
                || !result.executedAt || !result.executor || result.level !== evidence.level
                || !result.environment?.os || !result.environment?.hardware || !result.environment?.WebKit || !result.environment?.isolatedSessionEvidence
                || !/^[0-9a-f]{64}$/.test(result.fixtureManifestSha256 ?? '') || !result.operations?.length || !result.observed || !result.rawEvidence?.length) errors.push(`${cp.id}:INCOMPLETE_RUNTIME_RESULT`);
              for (const raw of result.rawEvidence ?? []) {
                if (!raw.path || !/^[0-9a-f]{64}$/.test(raw.sha256 ?? '') || sha256(await readFile(path.resolve(root, raw.path))) !== raw.sha256) errors.push(`${cp.id}:RAW_EVIDENCE_MISMATCH`);
              }
            }
            catch { errors.push(`${cp.id}:EVIDENCE_FILE_MISSING`); }
          }
        }
      }
    }
    if (aggregate(entry.checkpoints ?? []) !== entry.status) errors.push(`${entry.id}:STATUS_AGGREGATION_MISMATCH`);
    for (const test of entry.testReferences ?? []) {
      if (!test.behavior || test.status !== 'unverified') errors.push(`${entry.id}:INVALID_SOURCE_MAPPING`);
      try { await access(path.join(root, test.path)); } catch { errors.push(`${entry.id}:MISSING_TEST:${test.path}`); }
    }
  }
  const reportDrift = [];
  for (const evidence of plan.partialEvidence ?? []) {
    try { if (sha256(await readFile(path.join(root, evidence.report))) !== evidence.reportSha256) reportDrift.push(evidence.id); }
    catch { errors.push(`MISSING_PARTIAL_REPORT:${evidence.report}`); }
  }
  return { status: errors.length ? 'failed' : 'passed', scope: 'coverage index structure/source audit only; no product execution',
    finalAcStatus: aggregate(plan.entries), finalCandidate: plan.finalCandidate, acCount: plan.entries.length, checkpointCount,
    counts: Object.fromEntries([...states].map(state => [state, plan.entries.filter(entry => entry.status === state).length])),
    errors, reportDrift, reportDriftMeaning: 'historical report changed; review ledger before final validation; does not grant final AC pass' };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await auditCoverage(await json(path.join(repo, 'tests/acceptance-02/coverage-plan.json')));
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'failed') process.exitCode = 1;
}
