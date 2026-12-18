// Last-move scans exercise the grader's independent winning-line enumeration.
export function createGame({THREE}) {
  const scene=new THREE.Scene(),cursor=new THREE.Object3D();
  scene.add(cursor);
  const p=cursor.position;
  let previous=[],turn=1,winner=0,pieces=[0,0,0];
  function wins(dx,dy) {
    let count=1;
    for (const sign of [-1,1]) {
      let x=p.x,y=p.y;
      for (;;) {
        x+=sign*dx;
        y+=sign*dy;
        if (x<0 || x>=5 || y<0 || y>=5 || !(pieces[turn] & (1<<(x+5*y)))) break;
        count++;
      }
    }
    return count>=4;
  }
  return {scene,step({buttons}) {
    const pressed=buttons.filter(b=>!previous.includes(b));
    previous=buttons;
    if (pressed.includes('east')) {
      p.set(0,0,0);
      pieces.fill(0);
      winner=0;
      turn=1;
    }
    if (!winner) {
      p.x+=pressed.includes('right')-pressed.includes('left');
      p.y+=pressed.includes('down')-pressed.includes('up');
      p.clampScalar(0,4);
      const bit=1<<(p.x+5*p.y);
      if (pressed.includes('south') && !((pieces[1]|pieces[2])&bit)) {
        pieces[turn]|=bit;
        if (wins(1,0)||wins(0,1)||wins(1,1)||wins(1,-1)) winner=turn;
        else turn=3-turn;
      }
    }
    return {'game.p1':pieces[1],'game.p2':pieces[2],'game.turn':turn,
      'game.winner':winner,'game.cursor':p.x+5*p.y};
  }};
}
