// Group touching text cores, including diagonals. One glyph may have
// multiple components and joined letters can share one component.
export const strokeSpec={
  type:'object',additionalProperties:false,properties:{
    minEdges:{type:'integer',minimum:1,default:12},
    minContrast:{type:'number',exclusiveMinimum:1,maximum:21,default:4.5}
  }
};

function components(coverage,w,h,threshold,visit,finish){
  const ids=new Uint32Array(coverage.length),groups=[],stack=[];
  let count=0;
  for(let start=0;start<coverage.length;start++){
    if(coverage[start]<threshold || ids[start]) continue;
    const group={left:w,top:h,right:0,bottom:0,pixels:0};
    const id=++count;
    if(!finish) {
      group.pairs=[];
      groups.push(group);
    }
    ids[start]=id;
    stack.push(start);
    while(stack.length){
      const n=stack.pop(),u=n%w,v=Math.floor(n/w);
      group.pixels++;
      visit?.(group,n,u,v);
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
    finish?.(group);
  }
  return {groups,ids,count};
}

export function strokeGroups(coverage,[x,y,w,h],threshold){
  const {groups,ids}=components(coverage,w,h,threshold);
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

// Compare against approved foreground pixels. Group the reference, so
// a completely hidden letter still contributes a component to the test.
export const glyphSpec={
  type:'object',required:['color'],additionalProperties:false,properties:{
    color:{type:'array',minItems:3,maxItems:3,items:{type:'integer',minimum:0,maximum:255}},
    tolerance:{type:'integer',minimum:0,maximum:127,default:40},
    radius:{type:'integer',minimum:0,maximum:2,default:1},
    minPixels:{type:'integer',minimum:1,default:12},
    minCoverage:{type:'number',exclusiveMinimum:0,maximum:1,default:0.9}
  }
};

export function glyphCoverage(image,reference,[x,y,w,h],rule,frame,name,issues){
  const {color,tolerance=40,radius=1,minPixels=12,minCoverage=0.9}=rule;
  const matches=(rgba,i)=>Math.abs(rgba[i]-color[0])<=tolerance &&
    Math.abs(rgba[i+1]-color[1])<=tolerance && Math.abs(rgba[i+2]-color[2])<=tolerance;
  const index=(u,v)=>4*((y+v)*image.w+x+u);
  const mask=new Uint8Array(w*h);
  for(let v=0;v<h;v++) for(let u=0;u<w;u++)
    mask[v*w+u]=matches(reference.rgba,index(u,v));
  let checked=0,failed=0,weakest,largest=0;
  const {count}=components(mask,w,h,1,(group,n,u,v)=>{
    for(let j=Math.max(0,v-radius);j<=Math.min(h-1,v+radius);j++)
      for(let i=Math.max(0,u-radius);i<=Math.min(w-1,u+radius);i++)
        if(matches(image.rgba,index(i,j))) return;
    group.missing=(group.missing??0)+1;
    group.first??=n;
  },({left,top,right,bottom,pixels,missing=0,first})=>{
    largest=Math.max(largest,pixels);
    if(pixels<minPixels) return;
    checked++;
    const coverage=(pixels-missing)/pixels;
    if(coverage<minCoverage) failed++;
    if(!weakest || coverage<weakest.coverage){
      weakest={box:[x+left,y+top,right-left+1,bottom-top+1],pixels,missing,coverage};
      if(missing){
        const u=first%w,v=Math.floor(first/w),i=index(u,v);
        weakest.hotspot=[x+u,y+v];
        weakest.referenceRgb=Array.from(reference.rgba.subarray(i,i+3));
      }
    }
  });
  if(!checked) issues.push({frame,name,issue:'insufficient reference glyphs',box:[x,y,w,h],
    observed:largest,limit:minPixels});
  if(failed) issues.push({frame,name,issue:'lost glyph coverage',failed,
    observed:weakest.coverage,limit:minCoverage,...weakest});
  return {components:count,checked,failed,weakest};
}
