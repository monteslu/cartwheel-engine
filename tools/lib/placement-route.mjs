// Grid axes follow the packed positions. Axis zero varies fastest.
export const maxRouteCells=1048576;

export function routeFields(r) {
  return r?[...(typeof r.start==='string'?[r.start]:[]),...(r.grid?[r.grid]:[]),
    ...(r.obstacles??[]).map(o=>o.field)]:[];
}

// A cell is blocked if its interior intersects any expanded obstacle.
// Rasterize boxes as contiguous runs on the fastest axis.
function block(dist,strides,lo,hi,axis,index) {
  if(!axis) return dist.fill(-2,index+lo[0],index+hi[0]);
  for(let i=lo[axis];i<hi[axis];i++) block(dist,strides,lo,hi,axis-1,index+i*strides[axis]);
}

export function routeFailure(row,r,targets,positions) {
  const {origin,size,cellSize,start,grid,obstacles,maxSteps}=r;
  const strides=[];
  let cells=1;
  for(const n of size) {
    strides.push(cells);
    cells*=n;
  }
  function invalid(field,expected) {
    throw Object.assign(Error('Expected '+expected+' in '+field+' at frame '+row.frame),
      {code:'INVALID_TRACE',details:{field,frame:row.frame}});
  }
  const source=typeof start==='string'?row.state[start]:start;
  if(!Array.isArray(source) || source.length!==size.length || !source.every(Number.isFinite))
    invalid(start,'one '+size.length+'D start point');
  const cellOf=p=>p.map((x,i)=>{
    const n=Math.floor((x-origin[i])/cellSize);
    return Number.isFinite(n)?n:null;
  });
  const indexOf=c=>c.reduce((n,x,i)=>n+x*strides[i],0);
  const inside=c=>c.every((x,i)=>x!==null && x>=0 && x<size[i]);
  const at=cellOf(source);
  const dist=new Int32Array(cells).fill(-1);
  if(grid) {
    // A single native debug element is serialized as a scalar.
    const raw=row.state[grid];
    const map=cells===1 && typeof raw==='number'?[raw]:raw;
    if(!Array.isArray(map) || map.length!==cells || !map.every(x=>x===0 || x===1))
      invalid(grid,cells+' binary cells');
    for(let i=0;i<cells;i++) if(map[i]) dist[i]=-2;
  }
  for(const o of obstacles??[]) {
    for(const {point} of positions(row,o.field,size.length,o.inactive)) {
      const lo=point.map((x,i)=>Math.max(0,Math.floor((x-o.halfExtents[i]-origin[i])/cellSize)));
      const hi=point.map((x,i)=>Math.min(size[i],Math.ceil((x+o.halfExtents[i]-origin[i])/cellSize)));
      if(lo.every((x,i)=>x<hi[i])) block(dist,strides,lo,hi,size.length-1,0);
    }
  }
  const root=indexOf(at);
  if(!inside(at) || dist[root]===-2) return {reason:inside(at)?'startBlocked':'startOutside',point:source,cell:at};
  const queue=new Int32Array(cells);
  let tail=1;
  queue[0]=root;
  dist[root]=0;
  // One flood fill serves all active targets, with no diagonal corner cuts.
  for(let head=0;head<tail;head++) {
    const id=queue[head];
    for(let k=0;k<size.length;k++) {
      const step=strides[k],x=Math.floor(id/step)%size[k];
      if(x && dist[id-step]===-1) {
        dist[id-step]=dist[id]+1;
        queue[tail++]=id-step;
      }
      if(x+1<size[k] && dist[id+step]===-1) {
        dist[id+step]=dist[id]+1;
        queue[tail++]=id+step;
      }
    }
  }
  for(const {slot,point} of targets) {
    const cell=cellOf(point),info={slot,point,cell,startCell:at,reachableCells:tail};
    if(!inside(cell)) return {...info,reason:'targetOutside'};
    const steps=dist[indexOf(cell)];
    if(steps===-2) return {...info,reason:'targetBlocked'};
    if(steps===-1) {
      // Break ties by shortest path from the start, then BFS axis order.
      let gap=Infinity,closestCell,stepsToClosest;
      for(let j=0;j<tail;j++) {
        const id=queue[j];
        let distance=0;
        for(let k=0;k<size.length;k++) distance+=Math.abs(Math.floor(id/strides[k])%size[k]-cell[k]);
        if(distance<gap) {
          gap=distance;
          closestCell=strides.map((stride,k)=>Math.floor(id/stride)%size[k]);
          stepsToClosest=dist[id];
        }
      }
      return {...info,reason:'disconnected',closestCell,stepsToClosest,gap};
    }
    if(steps>maxSteps) return {...info,reason:'routeLength',actual:steps,expected:maxSteps};
  }
}
