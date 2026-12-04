import { spawnSync } from 'node:child_process';
// Sequential by design: Rust generate_context must not walk dist while Vite rewrites it.
const commands = [
  ['plan','node','tests/m03-0/check-plan.mjs'],
  ['m03-ts','npx','vitest','run','tests/m03-0'],
  ['scale-collector','node','--test','tests/m03-0/scale-fixtures.test.mjs','tests/m03-0/performance-report.test.mjs','tests/acceptance/performance/model.test.mjs'],
  ['native-contracts','cargo','test','--locked','--manifest-path','src-tauri/Cargo.toml','contracts03','--','--nocapture'],
  ['native-baseline','cargo','test','--locked','--manifest-path','src-tauri/Cargo.toml','m03_baseline','--','--nocapture'],
];
for(const command of commands) { const r=spawnSync(process.execPath,['tests/m03-0/record-command.mjs',...command],{cwd:process.cwd(),stdio:'inherit'}); if(r.status!==0) process.exit(r.status??1); }
