export function createGame({THREE}) {
  const scene=new THREE.Scene(),player=new THREE.Object3D();
  scene.add(player);
  let speed=0,jumps = 0;
  return {scene,step({buttons}) {
    const p=player.position;
    if (buttons.includes('right')) p.x++;
    if (buttons.includes('south') && jumps < 2) { jumps++; speed=6; }
    p.y+=--speed;
    const grounded=p.y<=0 && (p.x<=7 || p.x>=21);
    if (grounded) { p.y=speed=0; jumps=0; }
    return {'game.x':p.x,'game.y':p.y,'game.grounded':+grounded,'game.goal':+(grounded && p.x>=30)};
  }};
}
