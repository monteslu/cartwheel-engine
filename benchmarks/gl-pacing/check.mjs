// Replay the native timing evidence offline. The separate capture index
// checks recorded image digests. Use the full visual matrix on new runs.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {optimizeMatrix} from '../../tools/lib/optimize.mjs';

const here=name=>fileURLToPath(new URL(name,import.meta.url));
const read=name=>JSON.parse(readFileSync(here(name),'utf8'));
const result=optimizeMatrix(here('matrix.json'),'prior277',10);
assert.equal(result.selected,'flush277');
assert.equal(result.reports.length,3);
const captures=read('captures.json');
let pairs=0;
for(const report of result.reports) {
  const target=report.target.name;
  assert.deepEqual(report.cases.map(c=>c.app),['river_canyon','water_open_sea']);
  for(const c of report.cases) {
    assert.deepEqual([c.host,c.gpu,c.first,c.last,c.runs],['native','gl',120,299,3]);
    const [a,b]=c.measurements;
    assert.deepEqual([a.build,b.build],['prior277','flush277']);
    assert.equal(b.violations.length,0);
    assert(b.stalls.worstRun.p99.ms<a.stalls.worstRun.p99.ms);
    if(target==='780m' && c.app==='river_canyon')
      assert(a.violations.some(v=>v.key==='maxRunP99Ms'));
    for(const frame of [120,210,299,300]) {
      const shots=captures[target].filter(s=>s.app===c.app && s.frame===frame);
      assert.deepEqual(shots.map(s=>s.build),['prior277','flush277']);
      assert.match(shots[0].sha256,/^[a-f0-9]{64}$/);
      assert.equal(shots[0].sha256,shots[1].sha256);
      pairs++;
    }
    const summary=m=>({worstP95:m.stalls.worstRun.p95.ms,worstP99:m.stalls.worstRun.p99.ms,
      missed:m.stalls.over,peakMs:m.stalls.peak.ms});
    console.log(JSON.stringify({target,app:c.app,before:summary(a),after:summary(b)}));
  }
}
assert.equal(pairs,24);
