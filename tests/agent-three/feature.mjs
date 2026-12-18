import {readFileSync} from 'node:fs';

export function createGame({THREE,env}) {
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(0,1920,1080,0,0.1,10);
  camera.position.z=1;
  scene.background=new THREE.Color(0x102038);
  const colors=[0x405472,0xff723d,0x27ecd5];
  function box(x,y,w,h,color=0) {
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color:colors[color]}));
    mesh.position.set(x,y,0);
    scene.add(mesh);
    return mesh;
  }
  const cells=Array.from({length:9},(_,i)=>box(192+192*i,538,184,184));
  const marker=box(192,414,184,22);
  const bars=[box(100,814,18,32,1),box(1820,814,18,32,2)];
  const data=env.PLACEMENT_SAVE?readFileSync(env.PLACEMENT_SAVE,'utf8'):'0 0 1 0 0 0';
  let [p1,p2,turn,score1,score2,cursor]=data.trim().split(/\s+/).map(Number);
  let previous=[];
  return {scene,camera,step({buttons}) {
    const pressed=new Set(buttons.filter(b=>!previous.includes(b)));
    previous=buttons;
    if (pressed.has('left') && cursor>0) cursor--;
    if (pressed.has('right') && cursor<8) cursor++;
    const bit=1<<cursor;
    if (pressed.has('south') && !((p1|p2)&bit)) {
      if (turn===1) {p1|=bit; score1+=cursor+1;}
      else {p2|=bit; score2+=cursor+1;}
      turn=3-turn;
    }
    cells.forEach((cell,i)=>cell.material.color.setHex(colors[p1&(1<<i)?1:p2&(1<<i)?2:0]));
    marker.position.x=cells[cursor].position.x;
    marker.material.color.setHex(colors[turn]);
    bars[0].scale.x=score1;
    bars[0].position.x=100+9*score1;
    bars[1].scale.x=score2;
    bars[1].position.x=1820-9*score2;
    return {'game.p1':p1,'game.p2':p2,'game.turn':turn,'game.score1':score1,'game.score2':score2,'game.cursor':cursor};
  }};
}
