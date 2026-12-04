// Tests-only fixed three-round diagnostic. No product action or private state API.
export const R30_POLICY = Object.freeze({ rounds: 3, controlPoints: 30, q: 0,
  normalIntervalMs: 1000, windowIntervalMs: 250, maxSampleGapNs: '1500000000', maxEnvelopeNs: '500000000',
  maxControlDeviationBytes: 1048576, maxControlDriftBytes: 524288,
  totalSeconds: 300, workSeconds: 270, privatePolicyProof: 'unverified' });
const ns = value => { if (typeof value !== 'string' || !/^\d+$/.test(value)) throw Error('Invalid clock stamp'); return BigInt(value); };
export const median = values => { const v = [...values].sort((a,b) => a-b); if (!v.length) throw Error('Missing samples'); return (v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2; };
export function intentEnvelope({ lowerMachNs, upperMachNs, nativeStartedNs, nativeObservedNs, nativeClockId, traceClockId }) {
  const lower = ns(lowerMachNs), upper = ns(upperMachNs); ns(nativeStartedNs);
  if (!nativeClockId?.startsWith('quickfile-bulk-monotonic:') || nativeClockId !== traceClockId) throw Error('Native clock mismatch');
  if (ns(nativeStartedNs)>ns(nativeObservedNs)) throw Error('Native intent follows its receipt');
  if (upper < lower || upper-lower > BigInt(R30_POLICY.maxEnvelopeNs)) throw Error('Native intent envelope exceeds frozen500ms');
  return Object.freeze({ lowerMachNs, upperMachNs, nativeStartedNs, nativeObservedNs, nativeClockId,
    safeStartNs: String(upper+28000000000n), safeEndNs: String(lower+30000000000n),
    waitUntilNs: String(upper+30000000000n), highRateStartNs: String(upper+27500000000n) });
}
function valid(row, contextKey, epochKey, clockId) {
  return row.valid === true && !row.error && row.contextKey === contextKey && row.epochKey === epochKey
    && row.nativeClockId === clockId && Number.isSafeInteger(row.result?.rssBytes) && row.result.rssBytes > 0
    && ns(row.readCompleteMachNs) >= ns(row.readStartMachNs);
}
export function freezeControl(rows, id) {
  if (rows.length !== R30_POLICY.controlPoints || !id) throw Error('Control requires fixed30points');
  const first = rows[0], contextKey = first.contextKey, epochKey = first.epochKey, clockId = first.nativeClockId;
  if (!contextKey || !epochKey || !clockId || rows.some(r => !valid(r,contextKey,epochKey,clockId))) throw Error('Control identity/clock/sample gap');
  for (let i=1;i<rows.length;i++) {
    if (ns(rows[i].readStartMachNs) <= ns(rows[i-1].readCompleteMachNs)) throw Error('Control reads not sequential');
    if (ns(rows[i].readCompleteMachNs)-ns(rows[i-1].readCompleteMachNs)>BigInt(R30_POLICY.maxSampleGapNs)) throw Error('Control sample gap exceeds frozen1.5s');
  }
  const Ck = Array.from({length:10},(_,i)=>median(rows.slice(i*3,i*3+3).map(r=>r.result.rssBytes))), B = median(Ck);
  const epsilon = Math.max(...Ck.map(c=>Math.abs(c-B)))+R30_POLICY.q;
  const drift = median(Ck.slice(-3))-median(Ck.slice(0,3));
  const monotone = Ck.some((_,i)=>{const v=Ck.slice(i,i+4);return v.length===4 && Math.abs(v[3]-v[0])>R30_POLICY.maxControlDriftBytes && (v.every((x,j)=>!j||x>=v[j-1])||v.every((x,j)=>!j||x<=v[j-1]));});
  if (epsilon > R30_POLICY.maxControlDeviationBytes || Math.abs(drift)>R30_POLICY.maxControlDriftBytes || monotone) throw Error('Control drift;do not inflate epsilon/reset baseline');
  return Object.freeze({ id, Ck:Object.freeze(Ck), B, epsilon, q:0, drift, contextKey, epochKey, nativeClockId:clockId, privatePolicyProof:'unverified' });
}
export function classifyRound(rows, envelope, baseline, baselineId) {
  if (baseline.id !== baselineId) throw Error('Frozen baseline cannot be reset');
  if (envelope.nativeClockId !== baseline.nativeClockId) throw Error('Round clock mismatch');
  const start=ns(envelope.safeStartNs),end=ns(envelope.safeEndNs);let consecutive=[];
  for (const row of rows) {
    if (!valid(row,baseline.contextKey,baseline.epochKey,baseline.nativeClockId)) { consecutive=[];continue; }
    if (ns(row.readStartMachNs)<start || ns(row.readCompleteMachNs)>end) { consecutive=[];continue; }
    if (consecutive.length && ns(row.readStartMachNs)<=ns(consecutive.at(-1).readCompleteMachNs)) { consecutive=[]; }
    consecutive.push(row);
    if (consecutive.length===3) {
      const R30=median(consecutive.map(r=>r.result.rssBytes)),returned=R30<=baseline.B+baseline.epsilon;
      return { status:returned?'limited-conditional-curve-support':'did-not-return-to-fixed-reference',returned,R30,
        B:baseline.B,epsilon:baseline.epsilon,baselineId,readCompletedNs:consecutive.map(r=>r.readCompleteMachNs),
        formalVerdict:'unverified',privatePolicyProof:'unverified',peakVerdict:'unverified' };
    }
  }
  return {status:'unverified-insufficient-consecutive-completed-points',returned:null,baselineId,formalVerdict:'unverified',peakVerdict:'unverified'};
}
