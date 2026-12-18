import assert from 'node:assert/strict';
import {captureApp,host,gpu} from './lib/render-capture.mjs';

function flight(mode) {
  const env=mode ? {OW_REMOTE:String(mode)} : {};
  const image=captureApp('open_world','spectator',String(mode),env,60,host,['ow fly','ow radius 600']);
  const s=image.state;
  console.log(host,gpu,mode,s['stream.remote'],s['stream.loaded'],s['stream.active'],s['stream.hash'],s['origin.x']);
  return image;
}
const a=flight(0), b=flight(1);
assert.equal(Buffer.compare(a.rgba,b.rgba),0,'remote loading changed the player view');
const solo=a.state, spectator=b.state, player=flight(2).state;
for (const field of ['world.tick','stream.active','stream.hash','stream.rebases','origin.x','origin.z'])
  assert.equal(spectator[field],solo[field],field);
assert.equal(solo['stream.remote'],0);
assert.equal(spectator['stream.remote'],2);
assert.equal(player['stream.remote'],3);
assert.ok(spectator['stream.loaded']>solo['stream.loaded']);
assert.ok(player['stream.active']>solo['stream.active']);
assert.notEqual(player['stream.hash'],solo['stream.hash']);
assert.notEqual(player['origin.x'],solo['origin.x']);
