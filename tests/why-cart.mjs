// Send a real keyboard edge and pointer click through the cart host.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {ROMDEV_URL} from '../tools/lib/romdev-url.mjs';
import {testGpu} from '../tools/lib/wgpu-pin.mjs';

const session='cw-why-ui-'+process.pid;
async function call(tool,args) {
  const res=await fetch(ROMDEV_URL+'/tool/'+tool,{
    method:'POST',headers:{'Content-Type':'application/json','x-romdev-session':session},
    body:JSON.stringify(args),signal:AbortSignal.timeout(60000)
  });
  const body=await res.json();
  if (!res.ok || body?.isError) throw Error(tool+' '+JSON.stringify(body).slice(0,400));
  return body;
}
async function command(text) {
  const r=await call('wasm',{op:'command',text,maxFrames:4});
  return r.reply??r;
}
try {
  await call('loadMedia',{platform:'wasmcart',gpuPower:testGpu().power,wgpu:false,
    path:resolve('build/cart-wgpu/carts/ui_interact.wasc'),deterministicSeed:1,deterministicStepMs:1000/60});
  await command('why on');
  const state=await call('wasm',{op:'debugState'});
  const view=state.fields.find(f=>f.name==='cw.view');
  const [lw,lh,w,h,ox,oy]=view.values??view.value;
  const pointer={id:0,x:Math.round(ox+80*w/lw),y:Math.round(oy+37*h/lh),left:true,active:true};
  await call('input',{op:'sequence',steps:[
    {frames:2,input:{pointer,keys:[20]}},
    {frames:1,input:{pointer:{...pointer,left:false}}}
  ]});
  const response=await command('why recent 32');
  const {events}=typeof response==='string'?JSON.parse(response):response;
  console.log(events.map(e=>[e.kind,e.subject,e.detail]));
  for (const code of ['key:q','mouse:left'])
    assert.equal(events.filter(e=>e.kind==='device' && e.detail===code && e.seat===0).length,1);
  assert(events.some(e=>e.kind==='ui' && e.subject.endsWith('/Click') && e.detail.endsWith('handled')));
} finally { await call('host',{op:'shutdown'}); }
