// CPU integration for the optional cartwheel-examples-4 checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { root } from '../../tools/lib/playtest.mjs';

if (process.platform!=='linux' || process.argv.length!==3)
  throw Error('On Linux run node tests/explore/groundswell.mjs NEW_DIRECTORY');
const out=resolve(process.argv[2]);
mkdirSync(out);
const read=path=>JSON.parse(readFileSync(path));
const file=join(root,'tests/explore/groundswell.json');
const {seeds,setup}=read(file);
let baseline, reference;
for (const [name,flags] of [['fresh',[]],['timeline',['--timeline']],['module',['--timeline','--dev']]]) {
  const dir=join(out,name);
  const result=JSON.parse(execFileSync(process.execPath,[join(root,'tools/cw.mjs'),'explore',file,
    '--jobs','2','--out',dir,...flags,...(baseline?['--against',baseline]:[])],{cwd:root,timeout:180000}));
  assert.equal(result.reached,seeds.length);
  assert.equal(result.generation.distinct,seeds.length);
  assert.equal(result.generation.passed,true);
  const routes=seeds.map(seed=>{
    const path=join(dir,'seed-'+seed);
    const {attempts,success}=read(join(path,'report.json'));
    const replay=join(path,success.recording);
    const input=read(join(replay,'input.json'));
    assert.deepEqual(input.slice(0,setup.length),setup);
    assert.deepEqual(read(join(path,'layout/input.json')),setup);
    assert.ok(success.state['game.shaped_mine']>=40);
    return {seed,attempts,success,input,trace:read(join(replay,'report.json')).hashes['trace.jsonl']};
  });
  if (reference) assert.deepEqual(routes,reference);
  else { reference=routes; baseline=result.report; }
  console.log('ok',name,routes.map(r=>[r.seed,r.success.frame]));
}
