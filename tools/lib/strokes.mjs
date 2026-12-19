// Group touching text cores, including diagonals. One glyph may have
// multiple components and joined letters can share one component.
export const strokeSpec={
  type:'object',additionalProperties:false,properties:{
    minEdges:{type:'integer',minimum:1,default:12},
    minContrast:{type:'number',exclusiveMinimum:1,maximum:21,default:4.5}
  }
};

export function strokeGroups(coverage,[x,y,w,h],threshold){
  const ids=new Uint32Array(coverage.length),groups=[],stack=[];
  for(let start=0;start<coverage.length;start++){
    if(coverage[start]<threshold || ids[start]) continue;
    const group={left:w,top:h,right:0,bottom:0,pixels:0,pairs:[]};
    const id=groups.push(group);
    ids[start]=id;
    stack.push(start);
    while(stack.length){
      const n=stack.pop(),u=n%w,v=Math.floor(n/w);
      group.pixels++;
      group.left=Math.min(group.left,u);
      group.top=Math.min(group.top,v);
      group.right=Math.max(group.right,u);
      group.bottom=Math.max(group.bottom,v);
      for(let row=Math.max(0,v-1);row<=Math.min(h-1,v+1);row++){
        for(let col=Math.max(0,u-1);col<=Math.min(w-1,u+1);col++){
          const neighbor=row*w+col;
          if(!ids[neighbor] && coverage[neighbor]>=threshold){
            ids[neighbor]=id;
            stack.push(neighbor);
          }
        }
      }
    }
  }
  return {
    sample(n,r,ratio){groups[ids[n]-1].pairs.push({n,r,ratio});},
    report({minEdges=12,minContrast=4.5},frame,name,issues){
      let checked=0,failed=0,weakest;
      const point=n=>[x+n%w,y+Math.floor(n/w)];
      for(const {left,top,right,bottom,pixels,pairs} of groups){
        if(pairs.length<minEdges) continue;
        checked++;
        pairs.sort((a,b)=>a.ratio-b.ratio);
        const {n,r,ratio}=pairs[Math.floor(pairs.length/2)];
        if(ratio<minContrast) failed++;
        if(!weakest || ratio<weakest.contrastRatio){
          weakest={box:[x+left,y+top,right-left+1,bottom-top+1],pixels,edgeSamples:pairs.length,
            contrastRatio:ratio,hotspot:point(n),neighbor:point(r)};
        }
      }
      if(!checked) issues.push({frame,name,issue:'insufficient stroke samples',box:[x,y,w,h],
        observed:groups.reduce((max,g)=>Math.max(max,g.pairs.length),0),limit:minEdges});
      if(failed) issues.push({frame,name,issue:'low stroke contrast',failed,
        observed:weakest.contrastRatio,limit:minContrast,...weakest});
      return {components:groups.length,checked,failed,weakest};
    }
  };
}
