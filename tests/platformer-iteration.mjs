// Recompile one gameplay translation unit while holding the scene and input state.
import { launch } from '../tools/lib/channel.mjs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';

const count = Number(process.argv[2] || 30);
assert(Number.isSafeInteger(count) && count >= 2);
const build = resolve('build/native');
const entry = JSON.parse(readFileSync(join(build,'compile_commands.json')))
  .find(e => e.command.includes('/platformer3d_edit.dir/') && e.file.endsWith('/platformer3d/main.c'));
// CMake quotes the space-separated CW_PACK_ARGS definition. Split the
// command without executing it and leave that definition as one argument.
const argv = entry.arguments ?? JSON.parse(execFileSync('python3', ['-c',
  'import json,shlex,sys; print(json.dumps(shlex.split(sys.stdin.read())))'], {input:entry.command}));
assert(argv.indexOf('-o')>0);
const [cc,...flags] = argv.slice(0,argv.indexOf('-o'));
if (process.platform==='linux' && flags.includes('-O3'))
  assert.equal(flags.filter(f=>f.startsWith('-O')).at(-1),'-O0','Expected the code-only edit flags');
const compare=process.argv.includes('--compare-headers');
const plain=[...flags];
if(compare) {
  const index=plain.findIndex((flag,i)=>flag==='-include' && plain[i+1]?.endsWith('/cmake_pch.h'));
  assert(index>=0 && !plain.includes('-Xclang'),'Header comparison requires GCC with EDIT_HEADERS enabled');
  plain.splice(index,2);
  flags.push('-Werror=invalid-pch');
}
const original = readFileSync(entry.file,'utf8');
const out = resolve('out/iteration');
mkdirSync(out,{recursive:true});
const tmp = mkdtempSync(join(out,'platform-'));
const source = join(tmp,'main.c'), module = join(tmp,'platformer.so');
const binary = join(build,'games/platformer3d');
const samples = [],baseline=[];
let app;
try {
  app = await launch(join(build,'cwhot'),[binary+'_hot.so'],{ CW_SIMULATE:'1', CW_START_PAUSED:'1',
    CW_FRAMES:'2000000', CW_WORKERS:'0', CW_PAK:binary+'.cwpak', CW_HOT_MANUAL:'1' });
  const state = () => app.call('fields cw.tick level.ticks');
  await app.call('step 1');
  let prev = await state();
  async function edit(i,options,results) {
    const delta = 1 + i % 2;
    const begin = performance.now();
    writeFileSync(source,original.replace('G.level_ticks++;','G.level_ticks += '+delta+';'));
    execFileSync(cc,[...options, '-I'+dirname(entry.file), '-shared',source,
      join(build,'games/CMakeFiles/platformer3d_edit.dir/platformer3d/nodes.c.o'),'-o',module]);
    const compiled = performance.now();
    const reload = await app.call('hot_code '+module);
    assert.equal(reload.generation,samples.length+baseline.length+1);
    await app.call('step 1');
    const next = await state();
    assert.equal(next['cw.tick'],prev['cw.tick']+1);
    assert.equal(next['level.ticks'],prev['level.ticks']+delta);
    const verified=performance.now();
    results.push({compileMs:compiled-begin,loadMs:reload.load_ms,verifyMs:verified-compiled,elapsedMs:verified-begin});
    prev = next;
  }
  for(let i=0;i<count;i++) {
    if(compare && i%2===0) await edit(i,plain,baseline);
    await edit(i,flags,samples);
    if(compare && i%2===1) await edit(i,plain,baseline);
  }
  function quantiles(rows) {
    const times=rows.map(s=>s.elapsedMs).sort((a,b)=>a-b);
    return {count,p50:times[Math.ceil(.5*count)-1],p95:times[Math.ceil(.95*count)-1]};
  }
  const summary=quantiles(samples);
  if(compare) summary.withoutHeaders=quantiles(baseline);
  writeFileSync(join(out,'platformer.json'),JSON.stringify({...summary,samples,baseline:compare?baseline:undefined},null,2)+'\n');
  console.log(summary);
  assert(summary.p95 < 1000);
} finally {
  if (app) { app.child.kill('SIGTERM'); await app.close(); }
  rmSync(tmp,{recursive:true,force:true});
}
