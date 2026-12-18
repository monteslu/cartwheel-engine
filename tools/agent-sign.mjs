// Run only reviewed projects on an isolated graphics host.
import {mkdirSync,mkdtempSync,readFileSync,renameSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {signProject} from './lib/agent-sign-project.mjs';
import {createReplay,cpuReplayEngines} from './lib/agent-replay.mjs';
import {gradeRender} from './lib/agent-render.mjs';
import {readImage} from './lib/png.mjs';

const [action,engine,project,destination,...extra]=process.argv.slice(2);
// On split hosts, keep the reviewer build separate from the submitted build.
const split=action==='grade' && engine==='bevy' && extra.length===3 &&
  extra[0]==='--binaries' && extra[1] && extra[2];
if(!['prepare','grade'].includes(action)||!cpuReplayEngines.includes(engine)||!project||
    (action==='grade')!==!!destination||(extra.length&&!split))
  throw Error('Usage: agent-sign.mjs prepare ENGINE NEW_PROJECT | grade ENGINE PROJECT NEW_DIR [--binaries BEVY_REVIEWER BEVY_SUBMISSION]');
if(action==='prepare') {
  signProject(resolve(project),engine);
} else {
  const out=resolve(destination);
  mkdirSync(out);
  const tmp=mkdtempSync(join(tmpdir(),'cw-sign-'));
  const sweep={version:1};
  for(const [view,scale] of [['near',120],['far',60]]) {
    sweep[view]=[0,1,2].map(i=>[960-(2.5-i*.1)*scale-3,540-.8*scale-3,4.8*scale+6,1.6*scale+6].map(Math.round));
  }
  writeFileSync(join(out,'sweep.json'),JSON.stringify(sweep)+'\n');
  try {
    for(const version of ['before','reference','after']) {
      const dir=version==='after'?resolve(project):join(tmp,version);
      if(version!=='after') signProject(dir,engine,version==='reference');
      const binary=split?resolve(extra[version==='after'?2:1]):undefined;
      const replay=createReplay(engine,dir,out,binary);
      const plan={version:1,app:'station',project:dir,seed:1,frames:40,input:[],fields:['game.tick']};
      replay(version,plan);
      const captures=[12,13,14,36,37,38],name=version+'-sweep';
      const trace=replay(name,{...plan,captures,env:{CW_CAPTURE_AT:captures.join(','),CW_PROGRAMS_LOG_DIR:out}},true);
      if(trace.some(([frame,tick])=>frame!==tick)) throw Error('Wrong camera tick at '+name);
      for(const [i,tick] of captures.entries()) {
        const view=i<3?'near':'far';
        const source=join(out,name+'.png.'+tick);
        if(engine==='cartwheel') {
          const state=JSON.parse(readFileSync(source+'.json'));
          if(state['game.tick']!==tick||state['cw.gpu.errors']!==0||
             state['cw.three.missing']!==0||state['render.skipped']!==0)
            throw Error('Invalid rendered state at '+source+'.json');
        }
        renameSync(source+'.png',join(out,view+'-'+(i%3)+'-'+version+'.png'));
      }
    }
    const report=await gradeRender(sweep,path=>readImage(join(out,path.slice('render/'.length))));
    writeFileSync(join(out,'report.json'),JSON.stringify(report)+'\n');
    console.log(JSON.stringify(report));
  } finally {rmSync(tmp,{recursive:true,force:true});}
}
