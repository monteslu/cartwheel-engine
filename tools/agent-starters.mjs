// Prepare only public participant projects. Reviewers keep their graders separate.
import {execFileSync} from 'node:child_process';
import {mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {cpuReplayEngines} from './lib/agent-replay.mjs';
import {root} from './lib/playtest.mjs';
import {duplicateProject,separate} from './lib/agent-fixtures.mjs';

const [blanks,destination,...engines]=process.argv.slice(2);
if(!blanks || !destination || !engines.length || new Set(engines).size!==engines.length ||
   !engines.every(name=>cpuReplayEngines.includes(name)))
  throw Error('Usage: agent-starters.mjs BLANK_PROJECTS NEW_STARTERS ENGINE... (cartwheel godot three bevy)');

const fromScratch=['jump','race','tabletop','swim','arena','dungeon'];
const supplied={replay:'regression',collision:'collision',render:'sign',optimize:'forest',feature:'feature',web:'web'};
const dest=resolve(destination);
separate(blanks,dest);
mkdirSync(dest);
try {
  for(const engine of engines) {
    const home=join(dest,engine);
    mkdirSync(home);
    await duplicateProject(join(blanks,engine),fromScratch.map(task=>join(home,task)));
    for(const [task,command] of Object.entries(supplied)) {
      execFileSync(process.execPath,[join(root,'tools/agent-'+command+'.mjs'),'prepare',engine,join(home,task)],
        {cwd:root,stdio:['ignore',2,2],timeout:180000});
    }
  }
  console.log(JSON.stringify({engines,fromScratch,supplied:Object.keys(supplied),
    projects:engines.length*(fromScratch.length+Object.keys(supplied).length)}));
} catch(error) {
  rmSync(dest,{recursive:true,force:true});
  throw error;
}
