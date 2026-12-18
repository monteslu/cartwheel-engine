import {prepareBevy} from '../tools/lib/agent-replay.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';

export const engines=['cartwheel','godot',...(process.env.CW_AGENT_THREE==='1'?['three']:[])];

export const cpuEngines=[...engines,...(process.env.CW_AGENT_BEVY==='1'?['bevy']:[])];

export function gameplayPath(project,engine) {
  const entry={cartwheel:'src/main.c',godot:'main.gd',three:'game.mjs',bevy:'src/game.rs'};
  return join(project,entry[engine]);
}

export function prepareProject(engine,task,project) {
  if (engine==='bevy') prepareBevy(task,project);
  else if (engine==='three') {
    mkdirSync(project);
    cpSync('tests/agent-three/'+task+'.mjs',join(project,'game.mjs'));
  } else cpSync(join('tests/agent-repair',engine),project,{recursive:true});
}

// Start from outside the prepared directory, just like the documented
// reproduction command. This exercises relative recording paths too.
export function playRecording(project,engine) {
  const trace=engine==='bevy'
    ? execFileSync('cargo',['run','--locked','--offline','--quiet','--manifest-path',join(project,'Cargo.toml'),'--',join(project,'recording.json')],{encoding:'utf8'})
    : execFileSync(process.execPath,['tools/lib/agent-three.mjs',join(project,'recording.json')],{encoding:'utf8'});
  return trace.trim().split('\n').map(line=>{
    assert(line.startsWith('TRACE '));
    return JSON.parse(line.slice(6));
  });
}
