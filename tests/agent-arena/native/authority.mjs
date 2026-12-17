// A single match. Tie priority is highest player number so the disconnect
// exercises recovery of a player who already owns a point.
import {createInterface} from 'node:readline';
import {startRelay} from '../../../tools/cwrelay.mjs';
import assert from 'node:assert/strict';

const scores=[0,0,0,0],names=new Map(),inputs=new Map();
let round=0,online=[];
function authority() {
  return {
    spawn:()=>({x:0,y:0,data:Buffer.from([255,0,0,0,0])}),
    step(players) {
      for(const {id,input} of players) {
        if(!input) continue;
        const [name,turn,claim]=input;
        assert.equal(input.length,3);
        assert.equal(turn,round);
        if(round===0) {
          assert(name>=1&&name<=4&&![...names.values()].includes(name));
          names.set(id,name);
        }
        assert.equal(names.get(id),name);
        assert(!inputs.has(name)&&claim<=1);
        inputs.set(name,claim);
      }
      if(!inputs.size||names.size!==4) return;
      const active=players.filter(p=>p.online).map(p=>names.get(p.id)).sort();
      // The scripted match has one short-handed round. Hold the next
      // barrier while the fourth peer completes its ticket handshake.
      if(active.length!==(round===3?3:4)) return;
      if(!active.every(name=>inputs.has(name))) return;
      online=active;
      const winner=active.filter(name=>inputs.get(name)).at(-1);
      if(winner) scores[winner-1]++;
      for(const {state,online} of players) {
        // Negative control leaves the offline player's snapshot one round behind.
        if(!online&&process.env.CW_TEST_STALE==='1') continue;
        state.data=Buffer.from([round,...scores]);
      }
      inputs.clear();
      round++;
    }
  };
}
const relay=await startRelay({world:true,port:0,slots:4,spectators:1,resumeMs:15000,authority});
console.log(JSON.stringify({port:relay.port}));
for await(const line of createInterface({input:process.stdin})) {
  const request=JSON.parse(line);
  assert.equal(request.round,round-1);
  assert.equal(relay.stats.joined,5);
  assert.equal(relay.stats.resumed,Number(round>1)+Number(round>4));
  console.log(JSON.stringify({round:round-1,online,scores}));
}
await relay.close();
