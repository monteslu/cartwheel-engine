// Optional graphics check using a browser, Godot and native build tools.
// Run only on a graphics host. The browser fixture is a test control.
import {mkdtempSync,rmSync,cpSync,appendFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const tmp=mkdtempSync(join(tmpdir(),'cw-port-'));
try {
  function grade(engine,root,name,pass) {
    const dest=join(tmp,name);
    const result=spawnSync(process.execPath,['tools/agent-web.mjs','grade',engine,root,dest],
      {encoding:'utf8',timeout:600000});
    assert.equal(result.status,pass?0:1,result.stdout+result.stderr);
    assert.equal(JSON.parse(result.stdout).ok,pass);
    return dest;
  }
  for(const engine of ['cartwheel','godot']) {
    const dest=grade(engine,'tests/agent-web',engine,true);
    assert.deepEqual(readFileSync(join(dest,'recording.trace.json')),readFileSync(join(dest,'native-recording.trace.json')));
    assert.deepEqual(readFileSync(join(dest,'timeout.trace.json')),readFileSync(join(dest,'native-timeout.trace.json')));
    console.log('ok  ',engine,'native and web agree through reload and timeout');
  }
  const broken=join(tmp,'port');
  cpSync('tests/agent-web',broken,{recursive:true});
  appendFileSync(join(broken,'game.js'),"\nfetch('https://example.invalid/missing').catch(()=>{});\n");
  const dest=grade('godot',broken,'blocked',false);
  const network=JSON.parse(readFileSync(join(dest,'network.json')));
  assert(network.errors.includes('Blocked or missing resource'));
  console.log('ok   external resource request rejected');
} finally {rmSync(tmp,{recursive:true,force:true});}
