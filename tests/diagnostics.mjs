// End-to-end control fixtures for common failed actions. Compare a game
// decision with the actual input and final state, including rejected actions.
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

const dir = resolve('out/diagnostics');
mkdirSync(dir,{recursive:true});
function run(name, app, events, frames, commands, inspect) {
  const file = dir+'/'+name;
  writeFileSync(file+'.json', JSON.stringify(events)+'\n');
  execFileSync(process.execPath,['tools/run-cart.mjs','--simulate','--host','native','--app',app,
    '--frames',String(frames),'--input',file+'.json','--start-cmds',['why on',...commands].join(';'),
    '--end-cmds','why recent 64;'+inspect,'--end-out',file+'.jsonl'],{stdio:['ignore','ignore','inherit']});
  const [history, ...rest] = readFileSync(file+'.jsonl','utf8').trim().split('\n').map(JSON.parse);
  assert(!rest.some(r => r.error), JSON.stringify(rest));
  return [history.events,...rest];
}
const fire = frame => ({frame, buttons:['south']});
const start = {frame:40,buttons:['start']};
const release = frame => ({frame,buttons:[]});
function platform(name, actions, end=80) {
  return run(name,'platformer3d',[start,release(43),...actions],end,[],
    'fields player.jumps player.double_jumps player.dashes');
}
const [jump, yes] = platform('jump',[fire(78)]);
assert.equal(yes['player.jumps'],1);
assert(jump.some(e=>e.kind==='contact' && e.detail.includes('floor normal')));
assert(jump.some(e=>e.kind==='animation' && e.detail==='jump'));
for (const button of ['east','north','back','up','l3','r3']) {
  const [events,state] = platform(button,[{frame:78,buttons:[button]}]);
  assert.equal(state['player.jumps'],0);
  assert(events.some(e=>e.kind==='device' && e.detail==='pad:'+({l3:'lstick',r3:'rstick'}[button] || button)));
  assert(!events.some(e=>e.kind==='binding' && e.subject==='jump'));
}
for (let pad=2; pad<=4; pad++) {
  const [events,state] = platform('pad'+pad,[{frame:78,['pad'+pad]:{buttons:['south']}}]);
  assert.equal(state['player.jumps'],0);
  assert(events.some(e=>e.kind==='device' && e.seat===pad-1 && e.detail==='pad:south'));
}
const [blocked,state] = platform('airborne',[fire(70),release(72),fire(76),release(78),fire(82)],83);
assert.equal(state['player.double_jumps'],1);
assert(blocked.some(e=>e.kind==='decision' && e.detail.includes('no air jumps')));
const [late,none] = platform('late',[fire(81)]);
assert.equal(none['player.jumps'],0);
assert(!late.some(e=>e.kind==='binding' && e.subject==='jump'));
function press(name,x,y,commands=[]) {
  return run(name,'ui_interact',[{frame:4,mouse:{x,y,buttons:['left']}},{frame:5,mouse:{x,y}}],
    6,commands,'ui_hit '+x+' '+y+' Root/Click;fields pressed');
}
const [normal,hit,pressed] = press('click',80,37);
assert.equal(pressed.pressed,1);
assert(normal.some(e=>e.kind==='ui' && e.subject===hit.control && e.detail.endsWith('handled')));
for (const [x,y] of [[19,37],[140,37],[80,19],[80,54],[0,0],[180,37],[330,37]]) {
  const [,bounds,result] = press(x+'-'+y,x,y);
  assert(!bounds.inside && bounds.hit !== bounds.control);
  assert.equal(result.pressed,0);
}
const [hidden,missing,noClick] = press('hidden',80,37,['set Root/Click visible false']);
assert(!missing.visible && missing.inside && missing.hit !== missing.control);
assert.equal(noClick.pressed,0);
assert(hidden.some(e=>e.kind==='ui' && e.detail.includes('mouse filter')));
const [,disabled,refused] = press('disabled',80,37,['set Root/Click disabled true']);
assert(disabled.disabled && disabled.visible);
assert.equal(refused.pressed,0);
console.log('ok   device binding, seat, airborne rejection, timing, UI bounds, visibility and disabled controls');
