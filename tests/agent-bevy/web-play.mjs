// Live browser control without the benchmark query or a simulated clock.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {inside} from '../../tools/lib/agent-evidence.mjs';
import {launchChromium} from '../../tools/lib/chromium.mjs';
import {chromium} from '../../deps/wasmcart-wgpu/node_modules/playwright/index.mjs';

export async function checkLive(site,out) {
  const {browser,verify}=await launchChromium(chromium,out);
  try {
    const page=await browser.newPage({viewport:{width:1920,height:1080},serviceWorkers:'block'});
    const origin='http://127.0.0.1:4173',errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin) return route.abort();
      const path=inside(site,url.pathname.slice(1));
      return route.fulfill({path,...(path.endsWith('.mjs')?{contentType:'text/javascript'}:{})});
    });
    await page.addInitScript(()=>{
      // Observe what is actually drawn on the HUD.
      window.labels=new Set();
      const draw=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(text,...args) {
        window.labels.add(text);
        return draw.call(this,text,...args);
      };
    });
    const label=text=>page.waitForFunction(text=>window.labels.has(text),text,{timeout:15000});
    await page.goto(origin+'/index.html');
    await label('Score 0 / 2');
    assert.equal(await page.evaluate(()=>typeof window.benchmark),'undefined');
    await verify(page);
    await page.keyboard.down('ArrowRight');
    await label('Score 2 / 2');
    await page.keyboard.up('ArrowRight');
    await label('Both lights collected     Enter to replay');
    await page.screenshot({path:join(out,'win.png')});
    const loaded=page.waitForEvent('load',{timeout:5000});
    await page.keyboard.press('Enter');
    await loaded;
    await label('Score 0 / 2');
    await label('Time up     Enter to replay');
    await page.screenshot({path:join(out,'timeout.png')});
    assert.deepEqual(errors,[]);
    console.log('ok   Bevy live pickup, finish, keyboard restart and idle timeout');
  } finally {await browser.close();}
}
