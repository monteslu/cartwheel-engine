import {gpu} from './lib/render-capture.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync} from 'node:fs';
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
}
const plan=JSON.parse(readFileSync(file));
plan.labels.push({name:'empty',box:[560,690,100,40]});
plan.expectedLabels.push('empty');
assert.throws(()=>auditPlan(plan,out),e=>e.details?.issues?.some(i=>i.name==='empty' && i.issue==='missing glyphs'));
