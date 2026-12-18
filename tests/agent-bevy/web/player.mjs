// Input and presentation only. Bevy supplies every simulation observation.
import init,{Pickup} from './pickup.js';
await init();
const ctx=document.querySelector('canvas').getContext('2d');
const keys=new Set();
addEventListener('keydown',e=>{
  if(['ArrowLeft','ArrowRight'].includes(e.code)) {
    e.preventDefault();
    keys.add(e.code);
  }
});
addEventListener('keyup',e=>keys.delete(e.code));
addEventListener('blur',()=>keys.clear());

const game=new Pickup();
function draw([,x,remaining,score]) {
  ctx.fillStyle='#102038';
  ctx.fillRect(0,0,1920,1080);
  ctx.fillStyle='#57758f';
  ctx.fillRect(0,588,1920,9);
  ctx.fillStyle='#ffcd36';
  for(const center of [576,1344]) {
    ctx.beginPath();
    ctx.arc(center,540,24,0,2*Math.PI);
    ctx.fill();
  }
  ctx.fillStyle='#27ecd5';
  ctx.fillRect(3*x-48,492,96,96);
  ctx.font='bold 72px sans-serif';
  ctx.fillStyle='#fff';
  ctx.fillText('Score '+score+' / 2',80,150);
  ctx.textAlign='right';
  ctx.fillText('Time '+Math.ceil(remaining/60),1840,150);
  ctx.textAlign='left';
  ctx.font='52px sans-serif';
  ctx.fillText(remaining?'←   →     Collect both lights':(score===2?'Both lights collected':'Time up')+'     Enter to replay',80,965);
}
function step(count) {
  const rows=Array.from({length:count},()=>Array.from(game.step(keys.has('ArrowLeft'),keys.has('ArrowRight'))));
  draw(rows.at(-1));
  return rows;
}
draw([0,64,600,0]);
if(new URLSearchParams(location.search).get('benchmark')==='1') {
  window.benchmark={step};
} else {
  let last=performance.now(),credit=0;
  function play(now) {
    credit+=Math.min(250,now-last)*60/1000;
    last=now;
    const count=Math.floor(credit);
    credit-=count;
    if(count>0 && !step(count).at(-1)[2]) {
      addEventListener('keydown',e=>{if(e.code==='Enter') location.reload();});
      return;
    }
    requestAnimationFrame(play);
  }
  requestAnimationFrame(play);
}
