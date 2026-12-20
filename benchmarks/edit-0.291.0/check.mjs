import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const report=JSON.parse(readFileSync(new URL('platformer.json',import.meta.url)));
for(const [mode,rows,summary] of [['ordinary',report.baseline,report.withoutHeaders],['cached',report.samples,report]]) {
  assert.equal(rows.length,60);
  assert.equal(summary.count,rows.length);
  for(const {compileMs,loadMs,verifyMs,elapsedMs} of rows) {
    assert([compileMs,loadMs,verifyMs,elapsedMs].every(n=>Number.isFinite(n)&&n>0));
    assert(loadMs<=verifyMs && Math.abs(compileMs+verifyMs-elapsedMs)<1e-7);
  }
  const sorted=rows.map(row=>row.elapsedMs).sort((a,b)=>a-b);
  for(const q of [50,95]) assert.equal(summary['p'+q],sorted[Math.ceil(rows.length*q/100)-1]);
  console.log(mode,'p50',summary.p50.toFixed(1),'ms, p95',summary.p95.toFixed(1),'ms');
}
