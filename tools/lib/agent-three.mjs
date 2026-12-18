// Run trusted ES modules in a fresh Node process or a browser per route.
import {mkdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inside} from './agent-evidence.mjs';
import {launchChromium} from './chromium.mjs';
import {root} from './playtest.mjs';

const [file,shot]=process.argv.slice(2);
const {project,seed,env={},frames,input,fields,captures}=JSON.parse(readFileSync(file));
const dir=realpathSync(resolve(dirname(file),project));
const pkg=process.env.THREE_JS_DIR || join(root,'deps/three.c/build/three-r187/package');
const {name,version}=JSON.parse(readFileSync(join(pkg,'package.json')));
if (name!=='three' || version!=='0.187.0') throw Error('Expected three@0.187.0 in THREE_JS_DIR');
const build=join(pkg,'build');
const plan={seed,env,frames,input,fields,captures};

// Playwright evaluates this same function in Chromium. Keep it self-contained.
async function drive({three,entry,plan,render}) {
  const THREE=await import(three);
  const {createGame}=await import(entry);
  const game=await createGame({THREE,seed:plan.seed,env:plan.env});
  if (!(game.scene instanceof THREE.Scene)) throw Error('Expected a Three.js scene');
  let renderer;
  if (render) {
    if (!(game.camera instanceof THREE.Camera)) throw Error('Expected a Three.js camera');
    renderer=new THREE.WebGLRenderer({canvas:document.querySelector('canvas'),antialias:true,preserveDrawingBuffer:true});
    renderer.setSize(...(plan.captures?[1920,1080]:[640,360]));
  }
  const rows=[],images=[];
  let buttons=Object.freeze([]),next=0;
  for (let frame=1;frame<=plan.frames;frame++) {
    if (plan.input[next]?.frame===frame) buttons=Object.freeze(plan.input[next++].buttons);
    const state=game.step({frame,dt:1/60,buttons});
    rows.push([frame,...plan.fields.map(field=>state[field])]);
    if (renderer) {
      renderer.render(game.scene,game.camera);
      if (plan.captures?.includes(frame)) images.push([frame,renderer.domElement.toDataURL()]);
    }
  }
  return {rows,images,png:plan.captures?null:renderer?.domElement.toDataURL()};
}

async function capture() {
  const {chromium}=await import('../../deps/wasmcart-wgpu/node_modules/playwright/index.mjs');
  const out=shot.slice(0,-4);
  mkdirSync(out);
  const {browser,verify}=await launchChromium(chromium,out);
  try {
    const context=await browser.newContext({viewport:{width:640,height:360},serviceWorkers:'block'});
    const origin='http://127.0.0.1:4173';
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if (url.origin!==origin) return route.abort();
      const path=url.pathname;
      if (path==='/') return route.fulfill({contentType:'text/html',body:'<!doctype html><canvas></canvas>'});
      let source;
      if (['/three.module.js','/three.core.js'].includes(path)) source=join(build,path);
      else if (path.startsWith('/project/')) {
        try { source=inside(dir,decodeURIComponent(path.slice(9))); }
        catch { return route.abort(); }
      } else return route.abort();
      return route.fulfill({path:source,...(/\.m?js$/.test(path)?{contentType:'text/javascript'}:{})});
    });
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e));
    page.on('console',msg=>{if (msg.type()==='error') errors.push(Error(msg.text()));});
    await page.goto(origin);
    await verify(page);
    const {rows,png,images}=await page.evaluate(drive,{three:origin+'/three.module.js',entry:origin+'/project/game.mjs',plan,render:true});
    if (errors.length) throw errors[0];
    const save=(file,data)=>writeFileSync(file,Buffer.from(data.split(',')[1],'base64'));
    if (captures) {
      if (images.length!==captures.length) throw Error('Missing requested capture');
      for (const [frame,data] of images) save(shot+'.'+frame+'.png',data);
    } else save(shot,png);
    return rows;
  } finally { await browser.close(); }
}

const rows=shot?await capture():(await drive({plan,
  three:pathToFileURL(join(build,'three.module.js')).href,
  entry:pathToFileURL(inside(dir,'game.mjs')).href})).rows;
for (const row of rows) console.log('TRACE '+JSON.stringify(row));
