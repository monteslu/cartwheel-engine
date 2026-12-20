// Generate both executables from the same reviewer-owned project. The
// participant edits game.c only. Scene data is compiled into each binary.
import {copyFileSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,execFileSync} from 'node:child_process';
import {build,projectBuild,projectBinary,root} from './playtest.mjs';
import {glPin,wgpuPin,scrubDisplay} from './wgpu-pin.mjs';
import {nativeInput} from './input-script.mjs';
import {forestData} from './agent-forest-data.mjs';
import assert from 'node:assert/strict';

const app='forest';
const template=join(root,'tests/agent-forest');
const vector=values=>'{'+values.join(',')+'}';
export async function prepareCartwheel(dir,pkg,input) {
  const {shapes,colors,pieces}=await forestData(pkg);
  assert.deepEqual([shapes.length,colors.length,pieces.length],[13,17,10661]);
  const src=join(dir,'src'),programs=join(dir,'programs');
  mkdirSync(dir);
  mkdirSync(src);
  mkdirSync(programs);
  for(const file of ['forest.h','main.c','game.c']) copyFileSync(join(template,file),join(src,file));
  writeFileSync(join(dir,'project.cwproj'),'name = Forest\napp = forest\nsources = src\nrender.width = 1920\nrender.height = 1080\n');
  writeFileSync(join(dir,'CMakeLists.txt'),'cw_add_app(forest SOURCES src/main.c src/game.c NO_PLUGINS)\n');
  const data=['static const struct {int n; const float *position,*normal,*color;} data[SHAPES]={'];
  for(const {positions,normals,colors} of shapes) {
    const array=values=>values?'(const float[])'+vector(values.flat()):'0';
    data.push(vector([positions.length,array(positions),array(normals),array(colors)])+',');
  }
  data.push('};','static const t3_color colors[MATERIALS]={',colors.map(vector).join(',\n'),'};',
    'const piece pieces[PIECES]={',pieces.map(([s,m,p,q,k])=>vector([s,m,vector(p),vector(q),vector(k)])).join(',\n'),'};');
  writeFileSync(join(src,'data.h'),data.join('\n')+'\n');
  writeFileSync(join(dir,'input.json'),JSON.stringify(input)+'\n');
  const states=join(programs,'forest.txt');
  const keys=[];
  for(const mesh of ['','+flat','+vcol+flat+ds'])
    for(const inst of ['','+inst','+instbig']) keys.push('lambert'+mesh+inst+'+fog2+l1001');
  writeFileSync(states,keys.join('\n')+'\n');
  execFileSync(process.execPath,[join(root,'tools/programs.mjs'),'--table',states],{cwd:root,stdio:['ignore',2,2]});
}

export async function compileCartwheel(project,submission,out) {
  const exe=join(project,projectBinary(app)),source=join(project,'src/game.c');
  const candidate=readFileSync(join(submission,'src/game.c'));
  assert(!candidate.equals(readFileSync(source)),'Unchanged forest submission');
  const result=[];
  for(const variant of ['baseline','candidate']) {
    if(variant==='candidate') writeFileSync(source,candidate);
    await build({app,exe,project,build:join(project,projectBuild)},out);
    copyFileSync(join(out,'build.log'),join(out,variant+'.log'));
    const binary=join(out,variant+'.bin');
    copyFileSync(exe,binary);
    chmodSync(binary,0o755);
    result.push(binary);
  }
  return result;
}

export function measureCartwheel(exe,input,capture) {
  const scratch=mkdtempSync(join(tmpdir(),'cw-forest-run-'));
  try {
    const script=join(scratch,'input.txt'),stats=join(scratch,'stats.json'),shot=join(scratch,'final.png');
    writeFileSync(script,nativeInput(input.map(row=>({...row,frame:row.frame+30}))));
    const api=process.env.CW_FOREST_GPU??'gl';
    assert(['webgpu','gl'].includes(api),'CW_FOREST_GPU must be gl or webgpu');
    const pin=api==='gl'?glPin():wgpuPin();
    const env=scrubDisplay({...process.env,...pin?.env,CW_GPU:api,CW_FRAMES:'330',CW_FOREST_STATS:stats,CW_INPUT:script,
      SDL_AUDIODRIVER:'dummy',CW_FRAME_HZ:'60',CW_WARMUP_SPREAD:'0',
      CW_WORKERS:'0',T3_MISSING_LOG:join(scratch,'missing.txt')});
    for(const key of ['CW_SCREENSHOT','CW_CAPTURE_AT','CW_STATE_TRACE','CW_FRAME_DUMP']) delete env[key];
    if(capture) Object.assign(env,{CW_SCREENSHOT:shot,CW_CAPTURE_AT:'31,180'});
    const run=spawnSync(exe,[],{cwd:scratch,env,encoding:'utf8',timeout:180000,maxBuffer:4<<20});
    const log=run.stderr+run.stdout;
    assert.equal(run.status,0,run.error?.message||log.slice(-1500));
    const device=log.match(api==='gl'?/GL: ([^\r\n]+)/:/WebGPU adapter: ([^\r\n]+)/)?.[1];
    pin?.check('forest',api==='gl'?log:device);
    assert(device && !/swiftshader|llvmpipe|software|lavapipe/i.test(device),'Expected hardware rendering: '+log.slice(0,900));
    assert(!/\[error\]|DRAWN WITH A NEAR PROGRAM/.test(log),log.slice(0,1800));
    const data=JSON.parse(readFileSync(stats));
    assert.deepEqual(data.states,[{tick:1,distance:1,lateral:0},{tick:150,distance:150,lateral:-60},{tick:300,distance:300,lateral:0}]);
    if(capture) data.images=[shot+'.31.png',shot+'.180.png',shot].map(p=>readFileSync(p));
    return {...data,device:api+' '+device};
  } finally {rmSync(scratch,{recursive:true,force:true});}
}
