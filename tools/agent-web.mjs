// Use reviewed projects in an isolated environment. Playwright serves the
// local directory in memory, with no listener or external HTTP fallback.
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {preparePickups} from './lib/agent-pickup-project.mjs';
import {createReplay,cpuReplayEngines} from './lib/agent-replay.mjs';
import {inside} from './lib/agent-evidence.mjs';
import {fields,routes} from './lib/agent-regression.mjs';
import {runs,ticks,gradeWeb,checkLayout} from './lib/agent-web.mjs';
import {readImage} from './lib/png.mjs';
import {launchChromium} from './lib/chromium.mjs';

const [action,engine,path,destination,...extra]=process.argv.slice(2);
const native=action==='grade' && engine==='bevy' && extra.length===2 && extra[0]==='--native' && extra[1];
if(!['prepare','grade'].includes(action)||!cpuReplayEngines.includes(engine)||!path||
   (action==='grade')!==!!destination||(extra.length&&!native))
  throw Error('Usage: agent-web.mjs prepare ENGINE NEW_PROJECT | grade ENGINE WEB_ROOT NEW_DIR [--native BEVY_BASELINE]');
const plan=(project,name)=>({version:1,app:'relay_pickups',project,fields,frames:620,input:routes[name]});
const save=(dir,file,value)=>writeFileSync(join(dir,file+'.json'),JSON.stringify(value)+'\n');
if(action==='prepare') {
  preparePickups(resolve(path),engine,true);
  save(path,'recording',plan('.','recording'));
} else {
  const site=realpathSync(path),out=resolve(destination),baseline=join(out,'original');
  mkdirSync(out);
  preparePickups(baseline,engine,true);
  const replay=createReplay(engine,baseline,out,native?resolve(native):undefined),traces={};
  for(const name of ['recording','timeout']) {
    const key='native-'+name;
    traces[key]=replay(key,plan(baseline,name));
    save(out,key+'.trace',traces[key]);
  }
  const {chromium}=await import('../deps/wasmcart-wgpu/node_modules/playwright/index.mjs');
  const {browser,verify}=await launchChromium(chromium,out,['--enable-unsafe-webgpu','--enable-features=Vulkan']);
  const origin='http://127.0.0.1:4173';
  const network={version:1,requests:[],errors:[]};
  let run;
  try {
    const context=await browser.newContext({viewport:{width:1920,height:1080},serviceWorkers:'block'});
    await context.routeWebSocket('**/*',socket=>{
      network.errors.push('WebSocket attempted');
      return socket.close();
    });
    await context.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      try {
        if(url.origin!==origin || request.method()!=='GET') throw Error('Unexpected request');
        const file=inside(site,decodeURIComponent(url.pathname.slice(1)));
        const body=readFileSync(file);
        const sha256=createHash('sha256').update(body).digest('hex');
        network.requests.push({run,path:url.pathname,method:'GET',document:request.isNavigationRequest(),sha256});
        await route.fulfill({path:file,...(file.endsWith('.mjs')?{contentType:'text/javascript'}:{}),headers:{'Cross-Origin-Opener-Policy':'same-origin',
          'Cross-Origin-Embedder-Policy':'require-corp'}});
      } catch {
        network.errors.push('Blocked or missing resource');
        await route.abort().catch(()=>{});
      }
    });
    const page=await context.newPage();
    page.on('pageerror',()=>network.errors.push('Page exception'));
    page.setDefaultTimeout(20000);
    for(run of runs) {
      if(run==='recording') await page.goto(origin+'/index.html?benchmark=1');
      else await page.reload();
      await page.waitForFunction(()=>typeof window.benchmark?.step==='function');
      if(run==='recording') await verify(page);
      const events=routes[run==='reload'?'recording':run];
      const stops=[...new Set([...ticks,...events.map(e=>e.frame-1)])].sort((a,b)=>a-b);
      let held=[],frame=0;
      const rows=[];
      for(const stop of stops) {
        if(stop>frame) {
          const part=await page.evaluate(async count=>Promise.race([window.benchmark.step(count),
            new Promise((_,reject)=>setTimeout(()=>reject(Error('Replay step timeout')),15000))]),stop-frame);
          if(!Array.isArray(part)||part.length!==stop-frame) throw Error('Incomplete '+run+' at '+stop);
          rows.push(...part);
          frame=stop;
          if(ticks.includes(frame)&&run!=='timeout') await page.screenshot({path:join(out,run+'-'+frame+'.png')});
        }
        const next=events.find(e=>e.frame===stop+1)?.buttons??held;
        for(const [button,key] of [['left','ArrowLeft'],['right','ArrowRight']])
          if(held.includes(button)!==next.includes(button)) await page.keyboard[next.includes(button)?'down':'up'](key);
        held=next;
      }
      for(const button of held) await page.keyboard.up(button==='left'?'ArrowLeft':'ArrowRight');
      traces[run]=rows;
      save(out,run+'.trace',rows);
    }
  } finally {
    await browser.close();
    save(out,'network',network);
  }
  const report={version:1,engine,task:'web',...gradeWeb(traces,network)};
  if(report.ok) for(const view of ['recording','reload']) for(const tick of ticks)
    checkLayout(readImage(join(out,view+'-'+tick+'.png')),tick);
  save(out,'report',report);
  console.log(JSON.stringify(report));
  if(!report.ok) process.exitCode=1;
}
