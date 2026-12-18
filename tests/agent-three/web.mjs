// Browser control for the generated pickup project. Draw the actual scene
// and step the same game module used by the Node baseline.
import * as THREE from './three.module.js';
import {createGame} from './game.mjs';

const game=createGame({THREE});
const renderer=new THREE.WebGLRenderer({antialias:true});
renderer.setSize(1920,1080);
document.body.append(renderer.domElement);
const overlay=document.querySelector('canvas');
overlay.style.position='absolute';
const ctx=overlay.getContext('2d');
const keys=new Set();
addEventListener('keydown',e=>keys.add(e.code));
addEventListener('keyup',e=>keys.delete(e.code));
let frame=0;
window.benchmark={step(count){
  const buttons=['left','right'].filter(b=>keys.has(b==='left'?'ArrowLeft':'ArrowRight'));
  const rows=Array.from({length:count},()=>{
    const state=game.step({frame:++frame,dt:1/60,buttons});
    return [frame,state['game.x'],state['game.remaining'],state['game.score']];
  });
  renderer.render(game.scene,game.camera);
  const [,,remaining,score]=rows.at(-1);
  ctx.clearRect(0,0,1920,1080);
  ctx.fillStyle='#fff';
  ctx.font='72px sans-serif';
  ctx.fillText('Score '+score+'     Time '+Math.ceil(remaining/60),72,168);
  ctx.fillText('Left / Right    Collect both lights',72,942);
  return rows;
}};
