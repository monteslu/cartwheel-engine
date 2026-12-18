export function createGame({THREE}) {
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(0,640,360,0,0.1,10);
  camera.position.z=1;
  scene.background=new THREE.Color(0x102038);
  function add(shape,color,x,y,z=0) {
    const mesh=new THREE.Mesh(shape,new THREE.MeshBasicMaterial({color}));
    mesh.position.set(x,y,z);
    scene.add(mesh);
    return mesh;
  }
  add(new THREE.PlaneGeometry(640,3),0x57758f,320,162.5);
  const player=add(new THREE.PlaneGeometry(32,32),0x27ecd5,64,180,0.01);
  const lights=[192,448].map(x=>add(new THREE.CircleGeometry(8,32),0xffcd36,x,180));
  let remaining=600,score=0;
  return {scene,camera,step({buttons}) {
    const p=player.position;
    if (remaining) {
      const direction=Number(buttons.includes('right'))-Number(buttons.includes('left'));
      p.x=THREE.MathUtils.clamp(p.x+4*direction,16,624);
      for (const light of lights) {
        const touching=Math.abs(p.x-light.position.x)<=24;
        if (touching && !light.userData.active) score++;
        light.userData.active = touching;
      }
      remaining--;
    }
    return {'game.x':p.x,'game.remaining':remaining,'game.score':score};
  }};
}
