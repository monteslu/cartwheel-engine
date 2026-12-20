// Board coordinates run from (0,0) to (5,5). The reviewer records the
// playing area's corners in board order, even if the camera is rotated.
import {reference} from './agent-tabletop.mjs';

const rows=reference();
const wins=rows.filter((row,i)=>row[4] && !rows[i-1][4]);
// A stride coprime to 56 visits every win before repeating and
// alternates the winner while varying the line from trial to trial.
export const boardTick=trial=>wins[((trial-1)*17)%wins.length][0];
export const boardImages=['overhead','grazing'].flatMap(view=>[view+'.png',view+'-empty.png']);
function check(ok,message) { if(!ok) throw Error('Tabletop: '+message); }

function projection(view,corners) {
  check(Array.isArray(corners) && corners.length===4 && corners.every(p=>
    Array.isArray(p) && p.length===2 && p.every((v,i)=>Number.isFinite(v) && v>=0 && v<=(i?1080:1920))),
    view+' needs four visible corners');
  const sub=([x,y],[u,v])=>[x-u,y-v];
  const cross=([x,y],[u,v])=>x*v-y*u;
  const edge=corners.map((a,i)=>sub(corners[(i+1)%4],a));
  check(edge.every((e,i)=>cross(e,edge[(i+1)%4])>0),view+' corners must be convex and clockwise');
  // Solve the square-to-quadrilateral homography. A bilinear blend
  // would put the middle rows too close to the camera under perspective.
  const [a,b,c,d]=corners;
  const u=sub(b,c),v=sub(d,c),w=sub(sub(a,b),v);
  const g=cross(w,v)/cross(u,v),h=cross(u,w)/cross(u,v);
  const project=(x,y)=>a.map((n,i)=>(n+x*((1+g)*b[i]-n)+y*((1+h)*d[i]-n))/(1+g*x+h*y));
  // Singular values of the local Jacobian in pixels per cell. The
  // ratio also works for a board turned diagonally in the frame.
  function axes(x,y) {
    const p=project(x,y),den=5*(1+g*x+h*y);
    const [m,n]=p.map((q,i)=>((1+g)*b[i]-a[i]-g*q)/den);
    const [r,s]=p.map((q,i)=>((1+h)*d[i]-a[i]-h*q)/den);
    const sum=Math.hypot(m+s,n-r),diff=Math.hypot(m-s,n+r);
    return [(sum-diff)/2,(sum+diff)/2];
  }
  const [small,large]=axes(.5,.5),ratio=small/large;
  check(view==='overhead'?ratio>=.8:ratio<=.65,view+' angle outside expected range');
  for(const x of [0,1]) for(const y of [0,1])
    check(axes(x,y)[0]>=30,view+' board too small to inspect');
  return {project,ratio};
}

function occupancy(view,corners,full,empty,owners) {
  const {project,ratio}=projection(view,corners);
  const cells=owners.map((owner,cell)=>{
    let changed=0;
    // Sample the inner 60% to avoid grid lines and edges of adjacent pieces.
    const size=20;
    for(let j=0;j<size;j++) for(let i=0;i<size;i++) {
      const [x,y]=project((cell%5+.2+.6*(i+.5)/size)/5,(Math.floor(cell/5)+.2+.6*(j+.5)/size)/5);
      const k=4*(Math.floor(y)*1920+Math.floor(x));
      check(full[k+3]===255 && empty[k+3]===255,view+' needs opaque board pixels');
      if(Math.max(Math.abs(full[k]-empty[k]),Math.abs(full[k+1]-empty[k+1]),
        Math.abs(full[k+2]-empty[k+2]))>=32) changed++;
    }
    return {cell,owner,changed:changed/(size*size)};
  });
  const vacant=cells.filter(c=>!c.owner).map(c=>c.changed).sort((a,b)=>a-b);
  const background=vacant[Math.floor(vacant.length/2)];
  check(background<=.1,view+' empty cells changed too much, check camera and lighting');
  for(const {owner,cell,changed} of cells) if(owner)
    check(changed>=background+.15,view+' missing visible change at cell '+cell+' for player '+owner);
  return {ratio,background,cells};
}

export async function gradeBoardViews(spec,read) {
  const row=Number.isSafeInteger(spec?.tick) && rows[spec.tick-1];
  check(row && row[4],'select a winning tick from the rules replay');
  const [tick,p1,p2,,winner]=row;
  const owners=Array.from({length:25},(_,i)=>p1&(1<<i)?1:p2&(1<<i)?2:0);
  const result={tick,winner};
  const overhead=await read('overhead.png'),grazing=await read('grazing.png');
  check(!Buffer.from(overhead.rgba).equals(grazing.rgba),'Expected different tabletop views');
  for(const [view,image] of [['overhead',overhead],['grazing',grazing]]) {
    const empty=await read(view+'-empty.png');
    check([image,empty].every(im=>im.w===1920 && im.h===1080),'Expected 1080p captures');
    result[view]=occupancy(view,spec[view],image.rgba,empty.rgba,owners);
  }
  return result;
}
