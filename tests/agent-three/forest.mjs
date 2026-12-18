// Fixed forest course for the optimization benchmark. The path is free
// of trees. The supplied build issues a separate draw for every piece.
export function createGame({THREE}) {
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(66,16/9,.1,175);
  scene.background=new THREE.Color(0xbad9ff);
  scene.fog=new THREE.FogExp2(scene.background,.018);
  scene.add(new THREE.HemisphereLight(0xfff3d1,0x507171,1.6));
  const sun=new THREE.DirectionalLight(0xffedbe,2.3);
  sun.position.set(-4,3,-2);
  scene.add(sun);
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(360,360),
    new THREE.MeshLambertMaterial({color:0x51492b}));
  ground.rotation.x=-Math.PI/2;
  scene.add(ground);
  let seed=618371;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
  const trunk=new THREE.CylinderGeometry(.05,1,1,6);
  // Each whorl has its own branch angles, droop, gaps and ragged tips.
  // Use vertex colors to keep the underside dark at grazing angles.
  function whorl() {
    const points=[],colors=[];
    function tri(a,b,c,shade) {
      points.push(...a,...b,...c);
      for (const k of [.52,1,.86]) colors.push(shade*k,shade*k,shade*k);
    }
    const count=8+Math.floor(rand()*9);
    for (let i=0;i<count;i++) {
      const angle=(i+rand()*.76)*Math.PI*2/count;
      const r=.58+.55*rand(),y=.08-rand()*.35;
      const xy=(a,d,h)=>[Math.cos(a)*d,h,Math.sin(a)*d];
      const base=[0,.24+rand()*.25,0],tip=xy(angle,r,y),width=.14+rand()*.23;
      const left=xy(angle-width,r*.6,y-.06),right=xy(angle+width,r*.67,y-.04);
      const ridge=xy(angle,r*.65,y+.16),shade=.75+rand()*.45;
      tri(base,ridge,left,shade);
      tri(base,right,ridge,shade);
      tri(ridge,tip,left,shade);
      tri(ridge,right,tip,shade);
      tri(left,tip,right,.48);
      tri(base,left,right,.42);
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    geometry.computeVertexNormals();
    return geometry;
  }
  const crowns=Array.from({length:11},whorl);
  const wood=new THREE.MeshLambertMaterial({color:0x674533,flatShading:true});
  const needles=Array.from({length:15},()=>new THREE.MeshLambertMaterial({
    color:new THREE.Color().setHSL(.22+rand()*.18,.32+rand()*.35,.18+rand()*.21),
    flatShading:true,vertexColors:true,side:THREE.DoubleSide}));
  function add(shape,material,x,y,z,r,h) {
    const mesh=new THREE.Mesh(shape,material);
    mesh.position.set(x,y,z);
    mesh.rotation.set((rand()-.5)*.14,rand()*6.28,(rand()-.5)*.16);
    mesh.scale.set(r,h,r*(.76+.48*rand()));
    if (shape===trunk) mesh.rotation.x=mesh.rotation.z=0;
    scene.add(mesh);
  }
  for(let i=0;i<1250;i++) {
    const z=12-rand()*135;
    const bank=rand()<.5?-1:1;
    const opening=2.4+Math.sin(z*.17+bank*1.9)*2.3;
    const x=bank*(4+opening+rand()*58)+Math.sin(z*.1)*1.4;
    const h=3+rand()**2*14,r=h*(.09+rand()*.14);
    add(trunk,wood,x,.42*h,z,h*.023,h*.88);
    const count=5+Math.floor(rand()*6),base=.17+rand()*.32;
    const leaves=needles[Math.floor(rand()*needles.length)];
    for(let j=0;j<count;j++) {
      const t=(j+rand()*.42)/count;
      add(crowns[Math.floor(rand()*crowns.length)],leaves,x,
        h*(base+t*(1-base)),z,r*(1-t*.83),h*(.18+.2*rand()));
    }
  }
  let distance=0,lateral=0;
  return {scene,camera,step({frame,buttons}) {
    if (buttons.includes('up')) distance++;
    lateral+=Number(buttons.includes('right'))-Number(buttons.includes('left'));
    camera.position.set(lateral*.022,3.2+Math.sin(frame*.032),16-distance*.24);
    camera.lookAt(Math.sin(frame*.023)*4,5,-10-distance*.24);
    return {tick:frame,distance,lateral};
  }};
}
