export function createGame({THREE,seed,env}) {
  const scene=new THREE.Scene(),player=new THREE.Object3D();
  scene.add(player);
  if (Number(env.DUNGEON_SEED)!==seed) throw Error('Seed mismatch');
  const column=3+seed%4,key=env.DUNGEON_NO_KEY==='1'?-1:16+column;
  const rows=[0,2|(1<<(2*(column-1))),0,1<<(2*column),0,0,0,0];
  const layout={'game.seed':seed,'game.start':0,'game.key':key,'game.exit':9};
  rows.forEach((row,i)=>layout['game.row'+i]=row);
  const p=player.position;
  let held=0,won=0;
  return {scene,step({frame,buttons}) {
    let move=0;
    if (frame>1 && !won) {
      if (env.DUNGEON_BOT==='1') move=held?(p.x>1?1:3):(p.x<column?2:4);
      else move=1+['left','right','up','down'].findIndex(b=>buttons.includes(b));
      const x=p.x+(move===2)-(move===1),y=p.y+(move===4)-(move===3);
      const next=x+8*y;
      if (x>=0 && x<8 && y>=0 && y<8 && !((rows[y]>>(2*x))&3) && (next!==9 || held)) {
        p.set(x,y,0);
        if (next===key) held=1;
        if (next===9) won=1;
      }
    }
    return {...layout,'game.cell':p.x+8*p.y,'game.move':move,'game.held':held,'game.won':won};
  }};
}
