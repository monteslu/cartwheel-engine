// Audit packed skin bindings. JOINTS values index a skin-local palette,
// so two nodes using the same mesh may have different valid ranges.
const weightLimits=['invalidSkinWeights','discardedSkinWeights','duplicateSkinJoints'];
export const maxSkinJoints=256; // three.c renderer_gen.inc, bone matrix uniform block.
export const skinLimits=[...weightLimits,'unusedSkinJoints'];
export const emptySkinCounts=()=>Object.fromEntries(skinLimits.map(key=>[key,0]));
const valid=(list,i)=>Number.isSafeInteger(i) && i>=0 && !!list?.[i];

// Walk upwards from each palette entry. Cache the result per skin so
// long shared bone chains are checked once without recursion.
function checkHierarchy(s,parents) {
  const resolved=new Map();
  let root;
  for(const joint of s.joints) {
    let node=joint;
    const path=new Set();
    while(node!==undefined && !resolved.has(node)) {
      if(path.has(node)) throw Error('Joint hierarchy cycle at node '+node);
      path.add(node);
      node=parents.get(node);
    }
    let top=node===undefined?undefined:resolved.get(node);
    for(const id of [...path].reverse()) {
      if(top===undefined || id===s.skeleton) top=id;
      resolved.set(id,top);
    }
    root??=top;
    if(top!==root || (s.skeleton!==undefined && top!==s.skeleton))
      throw Error('Joint node '+joint+' is outside the skeleton root');
  }
}

function checkBind(g,skin,attribute) {
  const id=skin.inverseBindMatrices;
  if(id===undefined) return; // The loader uses identity matrices.
  const a=g.accessors?.[id];
  if(!valid(g.accessors,id) || a.componentType!==5126 || a.normalized || a.count<skin.joints.length)
    throw Error('Expected a float inverse bind matrix for each joint');
  const get=attribute(id,'MAT4',a.count);
  const m=new Float64Array(16);
  for(let j=0;j<skin.joints.length;j++) {
    for(let k=0;k<16;k++) m[k]=get(j,k);
    const det=m[0]*(m[5]*m[10]-m[6]*m[9])-m[4]*(m[1]*m[10]-m[2]*m[9])+m[8]*(m[1]*m[6]-m[2]*m[5]);
    if(!det || Math.max(Math.abs(m[3]),Math.abs(m[7]),Math.abs(m[11]),Math.abs(m[15]-1))>1e-5)
      throw Error('Singular or non-affine inverse bind matrix at joint '+j);
  }
}

function weights(g,p,attribute,joints,used) {
  const attrs=p.attributes,vertices=g.accessors?.[attrs.POSITION]?.count;
  const sets=new Set();
  for(const name of Object.keys(attrs)) {
    const match=/^(?:JOINTS|WEIGHTS)_(\d+)$/.exec(name);
    if(match) sets.add(Number(match[1]));
  }
  if(!sets.size || p.extensions?.KHR_draco_mesh_compression)
    throw Error('Expected readable JOINTS_0 and WEIGHTS_0 streams');
  const streams=[];
  for(let set=0;set<sets.size;set++) {
    const j=attrs['JOINTS_'+set],w=attrs['WEIGHTS_'+set];
    const a=g.accessors?.[j],b=g.accessors?.[w];
    if(!valid(g.accessors,j) || ![5121,5123].includes(a.componentType) || a.normalized)
      throw Error('Expected unsigned byte or short JOINTS_'+set);
    if(!valid(g.accessors,w) || !(b.componentType===5126 ? !b.normalized :
      [5121,5123].includes(b.componentType) && b.normalized))
      throw Error('Expected float or normalized unsigned WEIGHTS_'+set);
    streams.push({joint:attribute(j,'VEC4',vertices),weight:attribute(w,'VEC4',vertices)});
  }
  const first={},quality=Object.fromEntries(weightLimits.map(k=>[k,0])),seen=new Set();
  let maxInfluences=0,maxDiscardedWeight=0;
  for(let vertex=0;vertex<vertices;vertex++) {
    seen.clear();
    let sum=0,discarded=0,negative=false,duplicate,active=0;
    for(const [set,stream] of streams.entries()) for(let lane=0;lane<4;lane++) {
      const joint=stream.joint(vertex,lane),weight=stream.weight(vertex,lane);
      if(joint>=joints) throw Error('Vertex '+vertex+' JOINTS_'+set+'['+lane+'] references joint '+joint+' of '+joints);
      sum+=weight;
      if(weight<0) negative=true;
      if(weight<=0) continue;
      used.add(joint);
      active++;
      if(set) discarded+=weight;
      if(seen.has(joint)) duplicate??=joint;
      seen.add(joint);
    }
    maxInfluences=Math.max(maxInfluences,active);
    if(negative || Math.abs(sum-1)>0.001) {
      quality.invalidSkinWeights++;
      first.invalidSkinWeights??={vertex,sum,negative};
    }
    if(discarded>0) {
      quality.discardedSkinWeights++;
      maxDiscardedWeight=Math.max(maxDiscardedWeight,discarded);
      first.discardedSkinWeights??={vertex,discarded};
    }
    if(duplicate!==undefined) {
      quality.duplicateSkinJoints++;
      first.duplicateSkinJoints??={vertex,joint:duplicate};
    }
  }
  return {vertices,maxInfluences,maxDiscardedWeight,first,...quality};
}

export function skinAudit(g,attribute,path,errors) {
  const result={...emptySkinCounts(),skinBindings:[],skinPalettes:[]};
  const bindings=new Map(),usage=new Map();
  const fail=(context,detail)=>errors.push({path,code:'SKIN_DATA',...context,detail});
  if(!g.skins?.length && !g.nodes?.some(n=>n.skin!==undefined)) return result;
  const parents=new Map();
  for(const [node,n] of (g.nodes??[]).entries()) for(const child of n.children??[]) {
    if(!valid(g.nodes,child) || parents.has(child)) fail({node},'Missing or multiply parented child '+child);
    else parents.set(child,node);
  }
  for(const [skin,s] of (g.skins??[]).entries()) {
    if(!Array.isArray(s?.joints) || !s.joints.length || !s.joints.every(id=>valid(g.nodes,id)) ||
       new Set(s.joints).size!==s.joints.length || (s.skeleton!==undefined && !valid(g.nodes,s.skeleton))) {
      fail({skin},'Expected distinct joint nodes and a valid skeleton root');
      continue;
    }
    try { checkHierarchy(s,parents); checkBind(g,s,attribute); }
    catch(error) { fail({skin},error.message); }
  }
  for(const [node,n] of (g.nodes??[]).entries()) {
    const {mesh,skin}=n;
    if(skin===undefined) continue;
    if(!valid(g.skins,skin) || !valid(g.meshes,mesh)) {
      fail({node,mesh,skin},'Skinned node references an unknown skin or mesh');
      continue;
    }
    const key=mesh+'/'+skin;
    if(!bindings.has(key)) bindings.set(key,{mesh,skin,nodes:[]});
    bindings.get(key).nodes.push(node);
  }
  for(const binding of bindings.values()) {
    const {mesh,skin}=binding,joints=g.skins[skin].joints?.length;
    if(!joints) continue;
    if(!usage.has(skin)) usage.set(skin,new Set());
    const used=usage.get(skin);
    for(const [primitive,p] of g.meshes[mesh].primitives.entries()) {
      try {
        const report=weights(g,p,attribute,joints,used);
        result.skinBindings.push({...binding,primitive,joints,...report});
        for(const k of weightLimits) result[k]+=report[k];
      } catch(error) { fail({...binding,primitive},error.message); }
    }
  }
  for(const [skin,used] of usage){
    const joints=g.skins[skin].joints.length,unused=joints-used.size;
    result.unusedSkinJoints+=unused;
    result.skinPalettes.push({skin,joints,weighted:used.size,unused});
    if(joints>maxSkinJoints) errors.push({path,skin,code:'SKIN_PALETTE',joints,weighted:used.size,
      limit:maxSkinJoints,detail:'Skin exceeds the renderer joint palette limit'});
  }
  return result;
}
