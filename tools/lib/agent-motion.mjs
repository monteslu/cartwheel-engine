// A separate deterministic capture pass keeps image readback out of frame timings.
export function motionFiles(motion) {
  if(motion===undefined) return [];
  const {radius,fps}=motion??{};
  if(!Number.isInteger(radius)||radius<1||radius>30||!Number.isInteger(fps)||fps<1||fps>60||
      Object.keys(motion).length!==2)
    throw Error('Expected motion {radius: 1..30, fps: 1..60}');
  return Array.from({length:2*radius+1},(_,i)=>i===radius?'middle.png':'motion/'+(150-radius+i)+'.png');
}

// Only validated numbers and fixed filenames enter the offline page.
export function player(motion) {
  const files=motionFiles(motion);
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Motion review</title>
<style>
body{background:#14181f;color:#e7ecf4;font:16px system-ui;margin:0}
header{position:sticky;top:0;display:flex;align-items:center;gap:.6rem;padding:.7rem;background:#202935;flex-wrap:wrap}
button{background:#334358;border:1px solid #8394ab;border-radius:5px;color:inherit;padding:.5rem;font:inherit}
input{flex:auto;accent-color:#70efca} output{font-variant-numeric:tabular-nums}
img{display:block;width:100%;margin:auto} img.full{width:1920px}
</style>
<header>
<button id="play" disabled>Play</button><button id="prev" disabled>Previous</button>
<button id="next" disabled>Next</button><button id="size">Actual pixels</button>
<input id="seek" type="range" min="0" max="${files.length-1}" value="${motion.radius}" aria-label="Frame" disabled>
<output>Loading frames…</output></header>
<img src="middle.png" alt="Gameplay">
<script>
const get=id=>document.getElementById(id);
const view=document.querySelector('img'),label=document.querySelector('output');
const files=${JSON.stringify(files)},fps=${motion.fps};
const frames=files.map(file=>{const img=new Image();img.src=file;return img});
let index=${motion.radius},timer;
function show(i){
  index=(i+files.length)%files.length;
  view.src=frames[index].src;
  get('seek').value=index;
  label.textContent='Frame '+(150+index-${motion.radius})+' · '+fps+' fps target';
}
function pause(){clearInterval(timer);timer=null;get('play').textContent='Play'}
get('size').onclick=()=>{get('size').textContent=view.classList.toggle('full')?'Fit width':'Actual pixels'};
Promise.all(frames.map(img=>img.decode())).then(()=>{
  show(index);
  for(const id of ['play','prev','next','seek'])get(id).disabled=false;
  get('play').onclick=()=>{
    if(timer)return pause();
    get('play').textContent='Pause';
    timer=setInterval(()=>show(index+1),1000/fps);
  };
  get('seek').oninput=e=>{pause();show(Number(e.target.value))};
  get('prev').onclick=()=>{pause();show(index-1)};
  get('next').onclick=()=>{pause();show(index+1)};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
}).catch(()=>label.textContent='Missing or unreadable frame');
</script></html>`;
}

// Predeclare where a specific replay must visibly advance. Existing
// studies only count whole-frame holds and leave them to the reviewer.
export function validateMotionChecks({motion,motionChecks},tasks) {
  if(motionChecks===undefined) return;
  const fail=where=>{throw Error('Invalid motionChecks at '+where);};
  if(!motion || !motionChecks || typeof motionChecks!=='object' || Array.isArray(motionChecks) ||
      !Object.keys(motionChecks).length) fail('protocol (requires motion and at least one task)');
  const frames=2*motion.radius+1;
  const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
  for(const [task,rules] of Object.entries(motionChecks)) {
    if(!tasks.some(t=>t.task===task) || !Array.isArray(rules) || !integer(rules.length,1,8)) fail(task);
    const names=new Set();
    for(const [index,rule] of rules.entries()) {
      const {name,box,minDelta,minPixels,minTransitions,maxHold,maxReturnPixels,presence}=rule??{};
      const invalid=()=>fail(task+'['+index+']');
      if(typeof name!=='string'||!name.trim()||names.has(name.trim())||
          !Array.isArray(box)||box.length!==4||!box.every(Number.isSafeInteger)||
          Object.keys(rule).some(k=>!['name','box','minDelta','minPixels','minTransitions','maxHold','maxReturnPixels','presence'].includes(k))) invalid();
      if(presence!==undefined) {
        const {rgb,tolerance,minPixels}=presence??{};
        if(!Array.isArray(rgb)||rgb.length!==3||!rgb.every(c=>integer(c,0,255))||
            !integer(tolerance,0,254)||!integer(minPixels,1,box[2]*box[3])||
            Object.keys(presence).length!==3) invalid();
      }
      names.add(name.trim());
      const [x,y,w,h]=box;
      if(x<0||y<0||w<1||h<1||x+w>1920||y+h>1080||!integer(minDelta,1,255)||
          !integer(minPixels,1,w*h)||!integer(minTransitions,1,frames-1)||
          !integer(maxHold,1,frames)||
          (maxReturnPixels!==undefined && !integer(maxReturnPixels,0,w*h))) invalid();
    }
  }
}

// Input is decoded 1920x1080 RGBA. Require opaque samples and count qualifying
// pixels so a published result can be checked against the original frames.
export function motionRegions(rules,firstFrame) {
  const regions=rules.map(({name})=>({name,changes:[],transitions:0,longestHold:1,holdStart:firstFrame}));
  const holds=rules.map(()=>1);
  const checkReturns=rules.some(r=>r.maxReturnPixels!==undefined);
  for(const [i,r] of rules.entries()) {
    if(r.maxReturnPixels!==undefined) regions[i].returns=[];
    if(r.presence) Object.assign(regions[i],{matches:[],missingFrames:[]});
  }
  const changedAt=(a,b,i,d)=>Math.abs(a[i]-b[i])>=d || Math.abs(a[i+1]-b[i+1])>=d ||
    Math.abs(a[i+2]-b[i+2])>=d;
  let prior,older;
  return {
    add(rgba) {
      for(const [index,{box,minDelta,minPixels,presence}] of rules.entries()) {
        if(!prior && !presence) continue;
        const [x,y,w,h]=box;
        const region=regions[index];
        let changed=0,returned=0,matches=0;
        for(let row=y;row<y+h;row++) {
          const start=(row*1920+x)*4;
          for(let i=start;i<start+4*w;i+=4) {
            if(rgba[i+3]!==255 || (prior && prior[i+3]!==255))
              throw Error('Expected opaque motion pixels in '+rules[index].name);
            if(presence && Math.abs(rgba[i]-presence.rgb[0])<=presence.tolerance &&
                Math.abs(rgba[i+1]-presence.rgb[1])<=presence.tolerance &&
                Math.abs(rgba[i+2]-presence.rgb[2])<=presence.tolerance) matches++;
            if(!prior || !changedAt(rgba,prior,i,minDelta)) continue;
            changed++;
            if(region.returns && older && changedAt(prior,older,i,minDelta) &&
                !changedAt(rgba,older,i,minDelta)) returned++;
          }
        }
        if(presence) {
          if(matches<presence.minPixels) region.missingFrames.push(firstFrame+region.matches.length);
          region.matches.push(matches);
        }
        if(!prior) continue;
        if(region.returns && older) region.returns.push(returned);
        region.changes.push(changed);
        if(changed>=minPixels) {
          region.transitions++;
          holds[index]=1;
        } else if(++holds[index]>region.longestHold) {
          region.longestHold=holds[index];
          region.holdStart=firstFrame+region.changes.length+1-region.longestHold;
        }
      }
      if(checkReturns) older=prior;
      prior=rgba;
    },
    report() {
      return regions.map((region,i)=>({...region,passed:region.transitions>=rules[i].minTransitions &&
        region.longestHold<=rules[i].maxHold && !region.missingFrames?.length &&
        (!region.returns || region.returns.every(n=>n<=rules[i].maxReturnPixels))}));
    }
  };
}
