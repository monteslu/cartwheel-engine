// Optional graphics check using a browser, Godot and native build tools.
// Run only on a graphics host. The browser fixture is a test control.
import {engines} from './agent-project.mjs';
import {mkdtempSync,writeFileSync,rmSync,cpSync,appendFileSync,readFileSync} from 'node:fs';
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
  const selected=process.argv.slice(2);
  if (selected.some(name=>!engines.includes(name))) throw Error('Unknown or disabled engine');
  for(const engine of selected.length?selected:engines) {
    let root='tests/agent-web';
    if (engine==='three') {
      root=join(tmp,'browser');
      const prep=spawnSync(process.execPath,['tools/agent-web.mjs','prepare',engine,root],{encoding:'utf8'});
      assert.equal(prep.status,0,prep.stderr);
      const pkg=process.env.THREE_JS_DIR || 'deps/three.c/build/three-r187/package';
      for (const file of ['three.module.js','three.core.js'])
        cpSync(join(pkg,'build',file),join(root,file));
      cpSync('tests/agent-three/web.mjs',join(root,'game.js'));
      writeFileSync(join(root,'index.html'),readFileSync('tests/agent-web/index.html','utf8')
        .replace('<script src=', '<script type="module" src='));
    }
    const dest=grade(engine,root,engine,true);
    assert.deepEqual(readFileSync(join(dest,'recording.trace.json')),readFileSync(join(dest,'native-recording.trace.json')));
    assert.deepEqual(readFileSync(join(dest,'timeout.trace.json')),readFileSync(join(dest,'native-timeout.trace.json')));
    console.log('ok  ',engine,'native and web agree through reload and timeout');
  }
  const broken=join(tmp,'port');
  cpSync('tests/agent-web',broken,{recursive:true});
  appendFileSync(join(broken,'game.js'),"\nfetch('https://example.invalid/missing').catch(()=>{});\n");
  const dest=grade(selected[0]??'godot',broken,'blocked',false);
  const network=JSON.parse(readFileSync(join(dest,'network.json')));
  assert(network.errors.includes('Blocked or missing resource'));
  console.log('ok   external resource request rejected');
} finally {rmSync(tmp,{recursive:true,force:true});}
