// The plan selects network conditions, never an executable or a project.
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build,projectBinary,projectBuild,root,sdk} from './lib/playtest.mjs';
import {createProject} from './lib/project.mjs';

const [players='8',rounds='720',loss='10',delay='0']=process.argv.slice(2);
const app='bench_rollback';
let exe=join(root,'build/native/tests/unit',app+(process.platform==='win32'?'.exe':''));
let temp;
try {
  if(!['linux','darwin','win32'].includes(process.platform)) throw Error('Live rollback runs need Linux, macOS or Windows');
  if(sdk) {
    // Compile the tiny simulation against the installed SDK. Compilation
    // and process startup are outside all timing windows.
    temp=mkdtempSync(join(tmpdir(),'cw-rollback-'));
    const {project}=createProject(join(temp,app),'empty_2d',app);
    for(const [from,to] of [['bench_rollback.c','main.c'],['rollback_mover.h','rollback_mover.h']])
      copyFileSync(join(root,'tests/unit',from),join(project,'src',to));
    exe=join(project,projectBinary(app));
    await build({project,app,exe,build:join(project,projectBuild)},temp);
  }
  const env={...process.env,CW_SIMULATE:'1',CW_FRAMES:'1',CW_WORKERS:'0',
    CW_MESH_PLAYERS:players,CW_MESH_ROUNDS:rounds,CW_MESH_LOSS:loss,CW_MESH_DELAY:delay};
  const run=spawnSync(exe,[],{env,timeout:60000,encoding:'utf8'});
  if(run.error || run.status!==0) {
    console.error(run.stderr || run.error?.message || 'Rollback benchmark failed');
    if(run.error?.code==='ENOENT') console.error('Run ninja -C build/native bench_rollback');
    process.exitCode=1;
  } else process.stdout.write(run.stdout);
} catch(e) {
  console.error(e.message,e.tail??'');
  process.exitCode=1;
} finally {
  if(temp) rmSync(temp,{recursive:true,force:true});
}
