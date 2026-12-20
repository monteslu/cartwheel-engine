import * as links from './navigation-links-fixture.mjs';
// Compare live commands with the game's own paths on either cart backend.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {ROMDEV_URL} from '../tools/lib/romdev-url.mjs';
import { wgpuPin } from '../tools/lib/wgpu-pin.mjs';

const gpu=process.argv.includes('--gpu')?process.argv[process.argv.indexOf('--gpu')+1]:'gl';
assert(['gl','webgpu'].includes(gpu),'Use --gpu gl or --gpu webgpu');
const session='navigation-watch-'+gpu+'-'+process.pid;
async function tool(name,args) {
  const response=await fetch(ROMDEV_URL+'/tool/'+name,{
    method:'POST',headers:{'Content-Type':'application/json','x-romdev-session':session},
    body:JSON.stringify(args)
  });
  const result=await response.json();
  assert(!result.error,JSON.stringify(result));
  return result;
}
const cmd=async text=>(await tool('wasm',{op:'command',text})).reply;
const step=async frames=>(await tool('frame',{op:'step',frames,
  fields:['cw.nav_distance','nav.post_distance','nav.west_distance','room.painted']})).fields;
const watch=(i,goal)=>'nav_watch '+i+' Room/Map/Nav Room/Hero '+goal;
try {
  await tool('loadMedia',{platform:'wasmcart',path:resolve('build/cart-wgpu/carts/tiles2d.wasc'),
    isolatedSave:true,gpuPower:wgpuPin().power,deterministicSeed:1,wgpu:gpu==='webgpu',firstCommand:'env TILES2D_SCENE=room'});
  await step(6);
  for(const [i,goal] of ['440 40','40 232','232 56','Room/Scout0'].entries()) {
    const reply=await cmd(watch(i,goal));
    assert.equal(reply.field,'cw.nav_distance['+i+']');
    assert(reply.active && reply.distance>0,JSON.stringify(reply));
  }
  for(const request of [watch(4,'0 0'),watch(0,'nan 0'),watch(0,'1 2 3 4')])
    assert((await cmd(request)).error,request);
  const before=await step(10),after=await step(300);
  for(const state of [before,after]) {
    const [east,west]=state['cw.nav_distance'];
    assert(east>0 && west>0);
    assert.equal(east,state['nav.post_distance']);
    assert.equal(west,state['nav.west_distance']);
  }
  assert.equal(before['room.painted'],0);
  assert.equal(after['room.painted'],1);
  assert(before['cw.nav_distance'][2]>0 && after['cw.nav_distance'][2]===-1);
  assert(after['cw.nav_distance'][0]>before['cw.nav_distance'][0]);
  assert.notEqual(before['cw.nav_distance'][3],after['cw.nav_distance'][3]);
  assert.equal((await cmd('nav_watch 0 off')).active,false);
  assert.equal((await step(1))['cw.nav_distance'][0],-1);
  for (const off of [false,true]) {
    await tool('loadMedia',{platform:'wasmcart',path:resolve('build/cart-wgpu/carts/nav_links.wasc'),
      isolatedSave:true,gpuPower:wgpuPin().power,deterministicSeed:1,wgpu:gpu==='webgpu',...(off?{firstCommand:'env NAV_LINKS_OFF=1'}:{})});
    const sample=async frames=>(await tool('frame',{op:'step',frames,fields:links.fields})).fields;
    assert.deepEqual((await sample(5))['cw.nav_distance'],[-1,-1,-1,-1]);
    for (const request of links.commands) assert((await cmd(request)).active,request);
    links.checkLinks(await sample(10),off);
  }
  console.log('ok',gpu,'3D route with and without links');
  console.log('ok',gpu,'navigation watch, moving target, closed door, invalid commands and stop');
} finally {
  await tool('host',{op:'shutdown'});
}
