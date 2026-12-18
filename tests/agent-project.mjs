// Optional third adapter requires the matching unpacked Three.js package.
import {cpSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';

export const engines=['cartwheel','godot',...(process.env.CW_AGENT_THREE==='1'?['three']:[])];

export function prepareProject(engine,task,project) {
  if (engine==='three') {
    mkdirSync(project);
    cpSync('tests/agent-three/'+task+'.mjs',join(project,'game.mjs'));
  } else cpSync(join('tests/agent-repair',engine),project,{recursive:true});
}
