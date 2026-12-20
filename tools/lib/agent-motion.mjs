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
