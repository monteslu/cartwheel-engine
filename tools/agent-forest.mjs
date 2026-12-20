// Reviewer tool. Execute only trusted submissions on an isolated host.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gradeOptimization,order} from './lib/agent-optimize.mjs';
import {launchChromium} from './lib/chromium.mjs';
import {readImage} from './lib/png.mjs';
import {tmpdir} from 'node:os';
import {buildBevy} from './lib/agent-replay.mjs';
import {prepareForest,measureForest} from './lib/agent-forest-bevy.mjs';
import {prepareCartwheel,compileCartwheel,measureCartwheel} from './lib/agent-forest-cartwheel.mjs';
import {prepareGodot,starter,godotTrials} from './lib/agent-forest-godot.mjs';
import {root} from './lib/playtest.mjs';

const [action,engine,path,destination,...extra]=process.argv.slice(2);
const bevy=engine==='bevy',godot=engine==='godot';
const cw=engine==='cartwheel',native=cw||bevy;
const split=native && action==='grade' && extra.length===3 && extra[0]==='--binaries' && extra[1] && extra[2];
if (!['prepare','grade',...(native?['build']:[])].includes(action) || !['cartwheel','bevy','three','godot'].includes(engine) ||
    !path || (action!=='prepare')!==!!destination || (extra.length&&!split))
  throw Error('Usage: agent-forest.mjs prepare ENGINE NEW_PROJECT | build cartwheel|bevy PROJECT NEW_DIR | grade ENGINE PROJECT NEW_DIR [--binaries BASELINE CANDIDATE]');
const pkg=process.env.THREE_JS_DIR || join(root,'deps/three.c/build/three-r187/package');
if(!split && (godot || native || action==='grade')) {
  const {name,version}=JSON.parse(readFileSync(join(pkg,'package.json')));
  assert(name==='three' && version==='0.187.0');
}
const input=[{frame:1,buttons:['up']},{frame:75,buttons:['up','left']},
  {frame:135,buttons:['up']},{frame:186,buttons:['up','right']},{frame:246,buttons:['up']}];
const original=readFileSync(join(root,'tests/agent-three/forest.mjs'));
const files=['start.png','middle.png','end.png'];

// Measure simulation through GPU completion. Use a posted task to yield
// before polling the fence. A timer would clamp fast frames in Chromium.
async function run({input,capture}) {
  const THREE=await import('/three.module.js');
  const {createGame}=await import('/game.mjs');
  const game=createGame({THREE});
  const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.setSize(1920,1080);
  const gl=renderer.getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info');
  const device=gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:gl.RENDERER);
  if (/swiftshader|llvmpipe|software/i.test(device)) throw Error('Hardware WebGL required');
  const channel=new MessageChannel();
  const finish=()=>new Promise((resolve,reject)=>{
    const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
    gl.flush();
    const end=performance.now()+5000;
    channel.port1.onmessage=()=>{
      const status=gl.clientWaitSync(fence,0,0);
      if (status===gl.TIMEOUT_EXPIRED && performance.now()<end) return channel.port2.postMessage(0);
      gl.deleteSync(fence);
      if (status===gl.ALREADY_SIGNALED || status===gl.CONDITION_SATISFIED) resolve();
      else reject(Error('WebGL fence failed'));
    };
    channel.port2.postMessage(0);
  });
  const render=()=>renderer.render(game.scene,game.camera);
  for (let i=0;i<30;i++) { render(); await finish(); }
  let buttons=[],next=0;
  const states=[],ms=[],images=[];
  for (let frame=1;frame<=300;frame++) {
    if (input[next]?.frame===frame) buttons=Object.freeze(input[next++].buttons);
    const start=performance.now();
    const state=game.step({frame,buttons,dt:1/60});
    render();
    await finish();
    ms.push(performance.now()-start);
    if ([1,150,300].includes(frame)) {
      states.push({...state});
      if (capture) images.push(renderer.domElement.toDataURL());
    }
  }
  if (gl.getError()!==gl.NO_ERROR || gl.isContextLost()) throw Error('WebGL failure');
  return {device,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,states,ms,images};
}

async function compile(out) {
  const scratch=mkdtempSync(join(tmpdir(),'cw-forest-'));
  try {
    const dir=join(scratch,'baseline');
    if(cw) {
      await prepareCartwheel(dir,pkg,input);
      return await compileCartwheel(dir,resolve(path),out);
    }
    await prepareForest(dir,pkg,input);
    return [buildBevy(dir,out,'baseline',true),buildBevy(resolve(path),out,'candidate',true)];
  } finally { rmSync(scratch,{recursive:true,force:true}); }
}

async function grade() {
  const out=resolve(destination);
  mkdirSync(out);
  mkdirSync(join(out,'optimize'));
  const hashes={};
  function save(name,data) {
    const bytes=Buffer.isBuffer(data)?data:Buffer.from(JSON.stringify(data)+'\n');
    writeFileSync(join(out,name),bytes,{flag:'wx'});
    hashes[name]=createHash('sha256').update(bytes).digest('hex');
  }
  const binaries=native?(split?extra.slice(1).map(file=>resolve(file)):await compile(out)):null;
  const builds=native?{baseline:readFileSync(binaries[0]),candidate:readFileSync(binaries[1])}:
    godot?{baseline:starter,candidate:readFileSync(join(path,'game.gd'))}:
    {baseline:original,candidate:readFileSync(join(path,'game.mjs'))};
  save('build',builds.candidate);
  save('optimize/baseline',builds.baseline);
  save('optimize/input.json',input);
  assert.notEqual(hashes.build,hashes['optimize/baseline'],'Identical builds');
  const runs=[];
  async function collect(measure) {
    for (const variant of order) {
      const data=await measure(variant,false);
      runs.push({...data,variant,input:hashes['optimize/input.json'],
        build:hashes[variant==='baseline'?'optimize/baseline':'build']});
    }
    save('optimize/runs.json',{version:1,runs});
    save('frames.json',runs.at(-1).ms);
    for(const variant of ['baseline','candidate']) {
      const {states,device,images}=await measure(variant,true);
      assert.deepEqual(states,runs[0].states);
      assert.equal(device,runs[0].device);
      for(const [i,file] of files.entries()) save((variant==='baseline'?'optimize/':'')+file,images[i]);
    }
  }
  if(godot) await godotTrials(pkg,input,builds,collect);
  else if(native) {
    await collect((variant,capture)=>{
      const exe=binaries[variant==='baseline'?0:1];
      if(cw) return measureCartwheel(exe,input,capture);
      const replay=join(out,'optimize/input.json');
      if(!capture) return measureForest(exe,replay);
      const dir=mkdtempSync(join(tmpdir(),'cw-captures-'));
      try {
        const data=measureForest(exe,replay,dir);
        return {...data,images:files.map(file=>readFileSync(join(dir,file)))};
      } finally { rmSync(dir,{recursive:true,force:true}); }
    });
  } else {
    const {chromium}=await import('../deps/wasmcart-wgpu/node_modules/playwright/index.mjs');
    const {browser,verify}=await launchChromium(chromium,out);
    const origin='http://127.0.0.1:4173';
    try {
      await collect(async (variant,capture)=>{
        const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1920,height:1080}});
        try {
          await context.routeWebSocket('**/*',socket=>socket.close());
          await context.route('**/*',route=>{
            const url=new URL(route.request().url());
            if (url.origin!==origin) return route.abort();
            if (url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
            if (url.pathname==='/game.mjs') return route.fulfill({contentType:'text/javascript',body:builds[variant]});
            if (['/three.module.js','/three.core.js'].includes(url.pathname))
              return route.fulfill({path:join(pkg,'build',url.pathname)});
            return route.abort();
          });
          const page=await context.newPage(),errors=[];
          page.on('pageerror',e=>errors.push(e));
          page.on('console',msg=>{if(msg.type()==='error') errors.push(Error(msg.text()));});
          await page.goto(origin);
          await verify(page);
          const {images,...data}=await page.evaluate(run,{input,capture});
          if (errors.length) throw errors[0];
          if(capture) data.images=images.map(url=>Buffer.from(url.split(',')[1],'base64'));
          return data;
        } finally {await context.close();}
      });
    } finally {await browser.close();}
  }
  const read=file=>readImage(join(out,file));
  const captures=Object.fromEntries(files.map(file=>[file,read(file)]));
  const report=await gradeOptimization(file=>file.endsWith('.json')?JSON.parse(readFileSync(join(out,file))):builds.baseline,
    hashes,runs.at(-1).ms,captures,read);
  console.log(JSON.stringify(report));
}
if(action==='build') {
  mkdirSync(destination);
  console.log(JSON.stringify(await compile(resolve(destination))));
} else if (action==='prepare') {
  if(godot) await prepareGodot(path,pkg,input);
  else if(cw) await prepareCartwheel(path,pkg,input);
  else if(bevy) await prepareForest(path,pkg,input);
  else {
    mkdirSync(path);
    writeFileSync(join(path,'game.mjs'),original);
    writeFileSync(join(path,'input.json'),JSON.stringify(input)+'\n');
  }
} else await grade();
