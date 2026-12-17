// Browser test control. Only the test clock advances gameplay.
const ctx=document.querySelector('canvas').getContext('2d');
const keys=new Set(),collected=new Set();
addEventListener('keydown',e=>keys.add(e.code));
addEventListener('keyup',e=>keys.delete(e.code));
let frame=0,x=64,remaining=600;
function tick() {
  frame++;
  if(remaining) {
    x=Math.min(624,Math.max(16,x+4*(keys.has('ArrowRight')-keys.has('ArrowLeft'))));
    for(const p of [192,448]) if(Math.abs(x-p)<=24) collected.add(p);
    remaining--;
  }
  return [frame,x,remaining,collected.size];
}
function draw() {
  ctx.fillStyle='#102038';
  ctx.fillRect(0,0,1920,1080);
  ctx.fillStyle='#57758f';
  ctx.fillRect(0,588,1920,9);
  ctx.fillStyle='#ffcd36';
  for(const x of [576,1344]) {
    ctx.beginPath();
    ctx.arc(x,540,24,0,2*Math.PI);
    ctx.fill();
  }
  ctx.fillStyle='#27ecd5';
  ctx.fillRect(3*x-48,492,96,96);
  ctx.fillStyle='#fff';
  ctx.font='72px sans-serif';
  ctx.fillText('Score '+collected.size+'     Time '+Math.ceil(remaining/60),72,168);
  ctx.fillText('Left / Right    Collect both lights',72,942);
}
draw();
window.benchmark={step(count){
  const rows=Array.from({length:count},tick);
  draw();
  return rows;
}};
