export function createGame({THREE,env}) {
  const scene=new THREE.Scene();
  const camera=new THREE.OrthographicCamera(0,640,360,0,0.1,10);
  camera.position.z=5;
  scene.background=new THREE.Color(0x102038);
  const hold=Number(env.RACE_HOLD);
  const state={'game.countdown':60};
  function mesh(shape,color) {
    const obj=new THREE.Mesh(shape,new THREE.MeshBasicMaterial({color}));
    scene.add(obj);
    return obj;
  }
  const clock=mesh(new THREE.PlaneGeometry(1,8),0xffffff);
  clock.position.set(215,180,0);
  const drivers=Array.from({length:8},(_,i)=>{
    const radius=76+i*12;
    mesh(new THREE.RingGeometry(radius-1,radius+1,96),0x334969).position.set(215,180,-1);
    const color=new THREE.Color().setHSL(i/8,.9,.62);
    const dot=mesh(new THREE.CircleGeometry(5,24),color);
    const bar=mesh(new THREE.PlaneGeometry(1,14),color);
    state['game.progress'+i]=state['game.finish'+i]=0;
    return {dot,bar,radius};
  });
  return {scene,camera,step({frame}) {
    const waiting=state['game.countdown']>0;
    if (waiting) state['game.countdown']--;
    clock.scale.x=state['game.countdown']*2;
    drivers.forEach(({dot,bar,radius},i)=>{
      const progress='game.progress'+i,finish='game.finish'+i;
      if (!waiting && i!==hold && !state[finish]) {
        state[progress]=Math.min(600,state[progress]+(5+i));
        if (state[progress]===600) state[finish]=frame;
      }
      const a=state[progress]*2*Math.PI/600;
      dot.position.set(215+radius*Math.cos(a),180+radius*Math.sin(a),0);
      bar.scale.x=state[progress]/4;
      bar.position.set(435+bar.scale.x/2,300-34*i,0);
    });
    return state;
  }};
}
