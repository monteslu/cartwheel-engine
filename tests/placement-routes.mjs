import assert from 'node:assert/strict';
import {placementFailure,placementFields} from '../tools/lib/placements.mjs';

const sample={origin:[0,0],size:[3,3],cellSize:1,start:'spawn',grid:'map',maxSteps:4};
const rules=(route=sample)=>[{
  field:'goals',dimensions:route.size.length,frame:2,through:3,route,
  inactive:Array(route.size.length).fill(99)
}];
assert.deepEqual(placementFields(rules(),3),['goals','spawn','map']);
const issue=(state,route=sample)=>placementFailure({frame:2,tick:4,state},rules(route));
const base={spawn:[0,0],goals:[99,99,2,0],map:[0,1,0,0,0,0,0,0,0]};
assert(!issue(base));
assert(!issue({spawn:[0,0],goals:[0,0],map:0},{...sample,size:[1,1],maxSteps:0}));
assert.equal(issue(base,{...sample,maxSteps:3}).actual,4);
assert.equal(issue({...base,spawn:[-0.01,0]}).reason,'startOutside');
assert.equal(issue({...base,spawn:[1,0]}).reason,'startBlocked');
assert.equal(issue({...base,goals:[3,0]}).reason,'targetOutside');
assert.equal(issue({...base,goals:[1,0]}).reason,'targetBlocked');
const wall={...base,map:[0,1,0,0,1,0,0,1,0]};
assert.deepEqual(issue(wall),{frame:2,tick:4,field:'goals',op:'placement',reason:'disconnected',
  slot:1,point:[2,0],cell:[2,0],startCell:[0,0],reachableCells:3,closestCell:[0,0],stepsToClosest:0,gap:2});
for(const map of [[0],null,[...base.map,0],base.map.map(n=>n*2)])
  assert.throws(()=>issue({...base,map}),{code:'INVALID_TRACE'});
assert.throws(()=>issue({...base,spawn:[1]}),{code:'INVALID_TRACE'});
for(const patch of [{size:[1025,1024]},{size:[0,1]},{cellSize:0},{origin:[0]},{start:[]},
    {maxSteps:-1},{maxSteps:1.2},{grid:null},{obstacles:[]},{obstacles:[{field:'wall',halfExtents:[1,0]}]}])
  assert.throws(()=>placementFields(rules({...sample,...patch}),3),/Invalid placement/);

// A one-cell floor gap can be detoured only by climbing one layer.
const volume={origin:[-3,-3,-3],size:[3,2,2],cellSize:2,start:[-2,-2,-2],
  obstacles:[{field:'boxes',halfExtents:[1,2,1],inactive:[99,99,99]}],maxSteps:3};
const scene={goals:[2,-2,-2],boxes:[99,99,99,0,-1,-2]};
assert.equal(issue(scene,volume).actual,4);
assert(!issue(scene,{...volume,maxSteps:4}));
assert.equal(issue({...scene,boxes:[0,-1,-2,0,-1,0]},volume).reason,'disconnected');
assert.equal(issue({...scene,map:Array(12).fill(0).with(7,1)},{...volume,grid:'map'}).actual,6);

// Exhaust every 3x3 bitmap against a coordinate-based reference flood.
// Check both cell indexing and box rasterization on each map.
for(let bits=0;bits<512;bits+=2) {
  const map=Array.from({length:9},(_,i)=>(bits>>i)&1);
  const boxes=map.flatMap((n,i)=>n?[i%3+.5,Math.floor(i/3)+.5]:[]);
  const distance=new Map([['0,0',0]]),queue=[[0,0]];
  for(const [x,y] of queue) for(const [a,b] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]) {
    if(a<0||a>2||b<0||b>2||map[a+3*b]||distance.has(String([a,b]))) continue;
    distance.set(String([a,b]),distance.get(String([x,y]))+1);
    queue.push([a,b]);
  }
  for(let i=1;i<9;i++) {
    const goals=[i%3,Math.floor(i/3)],steps=distance.get(String(goals));
    const expected=map[i]?'targetBlocked':steps===undefined?'disconnected':'routeLength';
    const {grid,...route}={...sample,maxSteps:0};
    for(const r of [{...route,grid},{...route,obstacles:[{field:'boxes',halfExtents:[.5,.5]}]}]) {
      const result=issue({spawn:[0,0],goals,map,boxes},r);
      assert.equal(result.reason,expected);
      assert.equal(result.actual,steps);
      assert.equal(result.reachableCells,distance.size);
    }
  }
}
