// Measure the float arrays for one copy of each playable channel. Shared
// samplers expand per channel, as in three.c's glTF loader.
export const animationLimits=['animationBytes','unsupportedChannels','invalidRotations'];
export const emptyAnimationCounts=()=>Object.fromEntries(animationLimits.map(k=>[k,0]));
const valid=(a,i)=>Number.isSafeInteger(i)&&i>=0&&i<a?.length;
function requireData(condition,message) {
  if(!condition) throw Error(message);
}

function inspect(g,read,sampler,node,target) {
  const {input,output,interpolation='LINEAR'}=sampler;
  requireData(['STEP','LINEAR','CUBICSPLINE'].includes(interpolation),'Unknown interpolation');
  requireData(valid(g.accessors,input)&&valid(g.accessors,output),'Missing sampler accessor');
  const a=g.accessors[input],b=g.accessors[output],keys=a.count;
  requireData(a.componentType===5126&&!a.normalized,'Expected float key times');
  const time=read(input,'SCALAR',keys,{indices:false});
  let end=-1;
  for(let k=0;k<keys;k++) {
    const t=time(k,0);
    requireData(t>=0&&t>end,'Expected increasing nonnegative time at key '+k);
    end=t;
  }
  const morph=target==='weights',rotation=target==='rotation';
  const cubic=interpolation==='CUBICSPLINE';
  let width=rotation?4:3;
  if(morph) {
    const primitives=g.meshes?.[node.mesh]?.primitives;
    width=primitives?.[0]?.targets?.length;
    requireData(width&&primitives.every(p=>p.targets?.length===width),'Missing or inconsistent morph targets');
  } else requireData(node.matrix===undefined,'Animated transforms require TRS nodes');
  requireData(b.componentType===5126?!b.normalized:
    (rotation||morph)&&[5120,5121,5122,5123].includes(b.componentType)&&b.normalized,
    'Invalid animation value component type');
  const rows=keys*(cubic?3:1);
  requireData(!cubic||keys>=2,'Cubic spline needs at least two keys');
  const value=read(output,morph?'SCALAR':rotation?'VEC4':'VEC3',rows*(morph?width:1),{indices:false});
  const result={keys,interpolation,start:time(0,0),end,width,animationBytes:4*(keys+rows*width),invalidRotations:0};
  for(let row=0;row<rows;row++) {
    let norm=0;
    for(let c=0;c<width;c++) {
      const x=morph?value(row*width+c,0):value(row,c);
      norm+=x*x;
    }
    // The incoming and outgoing derivatives are not unit quaternions.
    if(rotation&&(!cubic||row%3===1)&&Math.abs(Math.sqrt(norm)-1)>0.001) {
      result.invalidRotations++;
      result.firstInvalidRotation??={key:cubic?(row-1)/3:row,length:Math.sqrt(norm)};
    }
  }
  return result;
}

export function animationAudit(g,read,path,errors) {
  const result={...emptyAnimationCounts(),clips:[]};
  for(const [animation,a] of (g.animations??[]).entries()) {
    const clip={animation,name:a.name??'animation_'+animation,end:0,...emptyAnimationCounts(),channels:[]};
    result.clips.push(clip);
    const seen=new Set();
    if(!a.channels?.length) errors.push({path,animation,code:'ANIMATION_DATA',detail:'Missing animation channels'});
    for(const [channel,ch] of (a.channels??[]).entries()) {
      const {node,path:target,extensions}=ch.target??{};
      const context={animation,channel,sampler:ch.sampler,node,target};
      try {
        requireData(valid(a.samplers,ch.sampler),'Missing channel sampler');
        if(target==='pointer'&&typeof extensions?.KHR_animation_pointer?.pointer==='string') {
          clip.unsupportedChannels++;
          clip.channels.push({...context,unsupported:true,pointer:extensions.KHR_animation_pointer.pointer});
          continue;
        }
        requireData(valid(g.nodes,node)&&['translation','rotation','scale','weights'].includes(target),'Invalid channel target');
        const id=node+'/'+target;
        requireData(!seen.has(id),'Duplicate channel target');
        seen.add(id);
        const report=inspect(g,read,a.samplers[ch.sampler],g.nodes[node],target);
        clip.channels.push({...context,...report});
        clip.end=Math.max(clip.end,report.end);
        clip.animationBytes+=report.animationBytes;
        clip.invalidRotations+=report.invalidRotations;
      } catch(error) {
        errors.push({path,code:'ANIMATION_DATA',...context,detail:error.message});
      }
    }
    for(const key of animationLimits) result[key]+=clip[key];
  }
  return result;
}
