// Thin Walls. The projectile can cross both walls between ticks.
export function createGame({THREE}) {
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(0,640,360,0,0.1,10);
  camera.position.z=1;
  scene.background=new THREE.Color(0x102038);
  function rectangle(x,y,w,h,color) {
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color}));
    mesh.position.set(x+w/2,360-y-h/2,0);
    scene.add(mesh);
    return mesh;
  }
  const west=300,east=340,width=3,top=140,height=80;
  rectangle(west,top,width,height,0xffcd36);
  rectangle(east,top,width,height,0xff705a);
  const shot=rectangle(64,180,1,1,0x27ecd5);
  let x,y,speed,hits=0,wall=0;
  return {scene,camera,step({frame,buttons,dt}) {
    if (frame===1) {
      speed=buttons.includes('left')?-96:96;
      x=speed>0?64:576;
      y=buttons.includes('right')?139:180;
    }
    if (!hits) {
      x+=speed;
      if (y>=top && y<=top+height) for (const id of [1,2]) {
        const start=id===1?west:east;
        if (x>=start && x<=start+width) {
          wall=id;
          hits++;
          break;
        }
      }
      shot.position.set(x+0.5,360-y-0.5,0.01);
    }
    return {'game.x':x,'game.y':y,'game.speed':speed,'game.hits':hits,'game.wall':wall,
      'game.step_us':Math.round(dt*1e6),'game.west':west,'game.east':east,'game.width':width,
      'game.top':top,'game.height':height};
  }};
}
