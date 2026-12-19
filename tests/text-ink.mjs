import {gpu} from './lib/render-capture.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {auditPlan} from '../tools/lib/visual.mjs';
import assert from 'node:assert/strict';

const out=join(mkdtempSync(resolve('out/gate/text-ink-')),'run');
const cli=(...args)=>JSON.parse(execFileSync(process.execPath,['tools/cw.mjs',...args],{encoding:'utf8'}));
const capture=cli('capture','tests/playtests/text-ink.json','--labels','tests/playtests/text-labels.json',
  '--gpu',gpu,'--out',out);
assert.equal(capture.audits[0].backend,gpu);
const {file,next}=capture.audits[0];
const result=cli(...next.argv);
for (const row of result.frames[0].labels) {
  console.log(gpu,row);
  assert(row.ink.corePixels>10);
  assert(row.ink.edgeSamples>10);
  assert(row.ink.strokes.checked>=5);
  assert(row.ink.strokes.weakest.contrastRatio>=4.5);
  assert.equal(row.ink.strokes.failed,0);
}
const plan=JSON.parse(readFileSync(file));
plan.labels.push({name:'empty',box:[560,690,100,40]});
plan.expectedLabels.push('empty');
assert.throws(()=>auditPlan(plan,out),e=>e.details?.issues?.some(i=>i.name==='empty' && i.issue==='missing glyphs'));

// A marker on blank background should fail on the color pass alone.
const annotations=join(out,'dots.json');
const markers=[{name:'empty',center:[610,710],radius:4}];
writeFileSync(annotations,JSON.stringify({markers}));
const dots=cli('capture','tests/playtests/text-ink.json','--labels',annotations,
  '--gpu',gpu,'--out',out+'-dots');
const dotPlan=JSON.parse(readFileSync(dots.audits[0].file));
assert.deepEqual(dotPlan.markers,markers);
assert.equal(dotPlan.frames[0].ink,undefined);
for(const fill of ['black','white'])
  assert(!existsSync(join(out+'-dots',gpu+'-'+fill+'.png')));
assert.throws(()=>auditPlan(dotPlan,out+'-dots'),
  e=>e.details?.issues?.some(i=>i.name==='empty' && i.issue==='low marker contrast'));
