// Reviewer tool. Execute only trusted single-file submissions on an isolated host.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {gradeOptimization,order} from './lib/agent-optimize.mjs';
import {launchChromium} from './lib/chromium.mjs';
import {readImage} from './lib/png.mjs';
import {root} from './lib/playtest.mjs';

const [action,engine,path,destination,...extra]=process.argv.slice(2);
if (!['prepare','grade'].includes(action) || engine!=='three' || !path || (action==='grade')!==!!destination || extra.length)
  throw Error('Usage: agent-forest.mjs prepare three NEW_PROJECT | grade three PROJECT NEW_DIR');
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
  const builds={baseline:original,candidate:readFileSync(join(path,'game.mjs'))};
  save('build',builds.candidate);
  save('optimize/baseline',original);
  save('optimize/input.json',input);
  assert.notEqual(hashes.build,hashes['optimize/baseline'],'Identical builds');
  const pkg=process.env.THREE_JS_DIR || join(root,'deps/three.c/build/three-r187/package');
  const {name,version}=JSON.parse(readFileSync(join(pkg,'package.json')));
  assert(name==='three' && version==='0.187.0');
  const {chromium}=await import('../deps/wasmcart-wgpu/node_modules/playwright/index.mjs');
  const {browser,verify}=await launchChromium(chromium,out);
  const runs=[],origin='http://127.0.0.1:4173';
  try {
    async function measure(variant,capture) {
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
        if (capture) {
          assert.deepEqual(data.states,runs[0].states);
          assert.equal(data.device,runs[0].device);
          for (const [i,file] of files.entries())
            save((variant==='baseline'?'optimize/':'')+file,Buffer.from(images[i].split(',')[1],'base64'));
        } else runs.push({...data,variant,input:hashes['optimize/input.json'],
          build:hashes[variant==='baseline'?'optimize/baseline':'build']});
      } finally {await context.close();}
    }
    for (const variant of order) await measure(variant,false);
    save('optimize/runs.json',{version:1,runs});
    save('frames.json',runs.at(-1).ms);
    for (const variant of ['baseline','candidate']) await measure(variant,true);
  } finally {await browser.close();}
  const read=file=>readImage(join(out,file));
  const captures=Object.fromEntries(files.map(file=>[file,read(file)]));
  const report=await gradeOptimization(file=>file.endsWith('.json')?JSON.parse(readFileSync(join(out,file))):original,
    hashes,runs.at(-1).ms,captures,read);
  console.log(JSON.stringify(report));
}
if (action==='prepare') {
  mkdirSync(path);
  writeFileSync(join(path,'game.mjs'),original);
  writeFileSync(join(path,'input.json'),JSON.stringify(input)+'\n');
} else await grade();
