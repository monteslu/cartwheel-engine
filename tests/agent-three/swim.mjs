// Independent two-wave surface in metres, sampled at the swimmer's position.
export function createGame({THREE}) {
  const scene=new THREE.Scene(),swimmer=new THREE.Object3D();
  scene.add(swimmer);
  swimmer.position.x=-1000;
  let gate=0,depth=0;
  return {scene,step({frame,dt,buttons}) {
    const p=swimmer.position,previous=p.x;
    p.x+=50*(buttons.includes('right')-buttons.includes('left'));
    function wave(length) {
      const k=2*Math.PI/length;
      return Math.sin(k*p.x/1000-Math.sqrt(9.81*k)*frame*dt);
    }
    const surface=Math.round(120*wave(5)+40*wave(2.3));
    const swimming=p.x>=0;
    depth=swimming?THREE.MathUtils.clamp(depth+(buttons.includes('south')?50:-50),0,1500):0;
    p.y=swimming?surface-depth:0;
    if (previous<4000 && p.x>=4000 && p.y>=-2000 && p.y<=-1000) gate++;
    return {'game.x':p.x,'game.y':p.y,'game.surface':surface,'game.swimming':+swimming,'game.gate':gate};
  }};
}
