// Linux CPU campaign. Start with the input discovered by jetski.mjs and
// steer from observations, then replay the whole race without the controller.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { root } from '../../tools/lib/playtest.mjs';
import { timeline } from '../../tools/lib/timeline.mjs';
import { snapshots } from '../../tools/state-trace.mjs';

if(process.platform!=='linux' || process.argv.length!==4)
  throw Error('On Linux run node tests/explore/jetski-race.mjs STARTS_DIRECTORY NEW_DIRECTORY');
const games=process.env.GAMES_ROOT || resolve(root,'..');
const {readCourse,COURSE_IDS}=await import(resolve(games,'more-cartwheel-examples/games/jetski/tools/course-read.mjs'));
assert.equal(COURSE_IDS.length,5);
const starts=resolve(process.argv[2]),out=resolve(process.argv[3]);
mkdirSync(out);

// Aim roughly 0.8 seconds ahead. Give the next buoy more clearance in
// the river current, and ease off the throttle on the tanker course.
function steer(course,state) {
  const {track,len,buoys,hook}=course;
  const dist=state['p0.dist'];
  const idx=(dist+Math.max(13,state['p0.speed']*.79))/len*track.length+track.length;
  const a=track[Math.floor(idx)%track.length],b=track[(Math.floor(idx)+1)%track.length],t=idx%1;
  const mark=buoys[state['p0.next_buoy']];
  const gap=Math.abs((mark[3]-dist+len*4.5)%len-len*.5);
  const river=hook?.kind===2,harbour=hook?.kind===3;
  const shift=mark[2]*Math.max(0,1-gap/65)*(river?9:harbour?3:0);
  const dx=a[0]+(b[0]-a[0])*t+shift*a[3]-state['p0.x'];
  const dz=a[1]+(b[1]-a[1])*t-shift*a[2]-state['p0.z'];
  const error=Math.atan2(dx,dz)-state['p0.yaw'];
  const angle=Math.atan2(Math.sin(error),Math.cos(error));
  // Compensate for the stick's dead zone and squared response.
  const lx=Math.round(-Math.sign(angle)*Math.min(1,.15+Math.sqrt(Math.abs(angle)*2.55)*.85)*100)/100;
  const axes={lx,ly:Math.abs(angle)>.7?.9:0};
  return river||harbour?{axes:{...axes,rt:harbour?.895:1}}:{buttons:['south'],axes};
}

async function race(index) {
  const id=COURSE_IDS[index],course=readCourse(id);
  const plan=JSON.parse(readFileSync(join(starts,String(index),'parallel/replay/plan.json')));
  assert.equal(plan.commands,'course '+index+';race');
  assert.deepEqual(plan.input,[{frame:195,buttons:['south']}]);
  plan.fields.push('p0.x','p0.z','p0.yaw','p0.dist','p0.passes','p0.lap','p0.finish','p0.next_buoy','race.difficulty');
  const worker=await timeline({...plan,input:[...plan.input],frames:54000});
  const rows=[];
  let best=-Infinity,last=0,longest=0;
  function observe({frame,tick,state}) {
    rows.push({frame,tick,state});
    if(frame<=plan.frames || state['p0.dist']>best+3) {
      best=state['p0.dist'];
      last=frame;
    }
    longest=Math.max(longest,frame-last);
  }
  let row;
  try {
    row=await worker.request({op:'advance',frame:plan.frames},observe);
    while(!row.failure && !row.state['p0.dq'] && row.state['p0.finish']<=0 && longest<600 && row.frame<54000) {
      const event={frame:row.frame+1,...steer(course,row.state)};
      plan.input.push(event);
      row=await worker.request({op:'advance',frame:Math.min(row.frame+8,54000),input:[event]},observe);
      assert.equal(row.depth,1);
    }
  } finally { await worker.close(); }
  const end=row.frame;
  plan.assertions.push({field:'p0.dq',equals:0,frame:plan.frames,through:end},
    {field:'race.level',equals:index,frame:end},{field:'race.difficulty',equals:1,frame:end},
    {field:'p0.lap',equals:3,frame:end},{field:'p0.finish',atLeast:1,frame:end});
  plan.frames=end;
  const file=join(out,id+'.json');
  writeFileSync(file,JSON.stringify(plan));
  const replay=join(out,id);
  const result=spawnSync(process.execPath,[join(root,'tools/cw.mjs'),'run',file,'--out',replay],
    {cwd:root,encoding:'utf8',timeout:180000});
  assert.equal(result.status,0,result.stderr+result.stdout);
  let count=0;
  for await(const actual of snapshots(join(replay,'trace.jsonl')))
    assert.deepEqual(actual,rows[count++],id+' frame '+actual.frame);
  assert.equal(count,end);
  assert.ok(longest<600,id+' stalled for '+longest+' frames');
  console.log('ok',id,{frames:end,inputs:plan.input.length,passes:row.state['p0.passes'],
    misses:row.state['p0.misses'],wallHits:row.state['p0.wall_hits'],longest});
}
for(const first of [0,2,4]) await Promise.all(COURSE_IDS.slice(first,first+2).map((_,i)=>race(first+i)));
