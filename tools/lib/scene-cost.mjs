// Follow the scene selected by three.c's glTF loader. Count base triangle
// primitives before runtime visibility, LOD, batching or additional passes.
export const sceneLimits=['sceneTriangles','scenePrimitives','unsupportedInstanceNodes'];
export const emptySceneCounts=()=>Object.fromEntries(sceneLimits.map(k=>[k,0]));

export function sceneCost(g,primitives,path,errors) {
  const totals=emptySceneCounts();
  const scene={index:g.scene===undefined?(g.scenes?.length?0:null):g.scene,meshes:[]};
  const result={...totals,scene};
  if(scene.index===null && g.scene===undefined) return result;
  const valid=(a,i)=>Number.isSafeInteger(i) && i>=0 && !!a?.[i];
  const fail=(detail,node)=>{
    errors.push({path,code:'SCENE_DATA',detail,node});
    return result;
  };
  if(!valid(g.scenes,scene.index)) return fail('Invalid default scene');
  const roots=g.scenes[scene.index].nodes??[];
  if(!Array.isArray(roots)) return fail('Invalid scene roots');
  const meshes=new Map();
  for(const {mesh,mode,triangles} of primitives) {
    if(![4,5,6].includes(mode)) continue;
    if(!meshes.has(mesh)) meshes.set(mesh,{mesh,placements:0,triangles:0,primitives:0});
    const entry=meshes.get(mesh);
    entry.primitives++;
    entry.triangles+=triangles;
  }
  const stack=roots.slice().reverse(),seen=new Set();
  while(stack.length) {
    const id=stack.pop();
    if(!valid(g.nodes,id)) return fail('Invalid node reference',id);
    if(seen.has(id)) return fail('Cycle or repeated node in default scene',id);
    seen.add(id);
    const node=g.nodes[id],children=node.children??[];
    if(!Array.isArray(children)) return fail('Invalid child list',id);
    for(let i=children.length-1;i>=0;i--) stack.push(children[i]);
    if(node.mesh===undefined) continue;
    if(!valid(g.meshes,node.mesh)) return fail('Invalid mesh reference',id);
    // The loader places the base mesh once and does not expand this extension.
    if(node.extensions?.EXT_mesh_gpu_instancing) {
      scene.firstUnsupportedInstanceNode??=id;
      totals.unsupportedInstanceNodes++;
    }
    const entry=meshes.get(node.mesh);
    if(!entry) continue;
    if(!entry.placements) entry.firstNode=id;
    entry.placements++;
    totals.sceneTriangles+=entry.triangles;
    totals.scenePrimitives+=entry.primitives;
    if(!Number.isSafeInteger(totals.sceneTriangles)) return fail('Unsafe scene triangle count',id);
  }
  for(const m of meshes.values()) if(m.placements)
    scene.meshes.push({...m,sceneTriangles:m.triangles*m.placements,scenePrimitives:m.primitives*m.placements});
  scene.meshes.sort((a,b)=>b.sceneTriangles-a.sceneTriangles || a.mesh-b.mesh);
  return {...totals,scene};
}
