import pieces from './hall.mjs';

export function createGame({THREE}) {
  const scene=new THREE.Scene(),bracket=new THREE.Group();
  scene.add(bracket);
  const camera=new THREE.PerspectiveCamera(73.739795,16/9,0.1,40);
  const light=new THREE.DirectionalLight(0xffffff,2.5);
  light.position.set(.25,.2,1);
  scene.add(light,new THREE.AmbientLight(0xffffff,1));
  for (const {name,parent,size,pos,color} of pieces) {
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(...size),
      new THREE.MeshLambertMaterial({color:new THREE.Color(...color)}));
    mesh.name=name;
    mesh.position.set(...pos);
    (parent==='Bracket'?bracket:scene).add(mesh);
  }
  return {scene,camera,step({frame}) {
    const travel=THREE.MathUtils.clamp((frame-18)/14,0,1);
    camera.position.set((13-frame+24*travel)*.1,0,6+6*travel);
    bracket.position.z=frame===13 || frame===37?-.003:.003;
    return {'game.tick':frame};
  }};
}
