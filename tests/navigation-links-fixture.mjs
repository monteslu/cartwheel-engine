// A jump and a climb require off-mesh links. The pad on the starting
// island stays reachable. The last point is outside the baked mesh.
import assert from 'node:assert/strict';
export const commands=['8 1.2 -8','-12 3.5 -9','Level/PadMesh','80 0 0']
  .map((goal,i)=>'nav_watch '+i+' Level/Nav Level/Agents/Agent '+goal);
export const fields=['cw.nav_distance','links.connected'];
export function checkLinks(state,off) {
  const [jump,climb,pad,outside]=state['cw.nav_distance'];
  assert.equal(state['links.connected'],off?0:3);
  assert(pad>0);
  assert.equal(outside,-1);
  if (off) assert.deepEqual([jump,climb],[-1,-1]);
  else assert(jump>0 && climb>jump);
}
