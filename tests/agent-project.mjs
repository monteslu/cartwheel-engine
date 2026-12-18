// Optional third adapter requires the matching unpacked Three.js package.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';

export const engines=['cartwheel','godot',...(process.env.CW_AGENT_THREE==='1'?['three']:[])];

export function prepareProject(engine,task,project) {
  if (engine==='three') {
    mkdirSync(project);
    cpSync('tests/agent-three/'+task+'.mjs',join(project,'game.mjs'));
  } else cpSync(join('tests/agent-repair',engine),project,{recursive:true});
}

// Start from outside the prepared directory, just like the documented
// reproduction command. This exercises relative recording paths too.
export function playRecording(project) {
  const trace=execFileSync(process.execPath,['tools/lib/agent-three.mjs',join(project,'recording.json')],{encoding:'utf8'});
  return trace.trim().split('\n').map(line=>{
    assert(line.startsWith('TRACE '));
    return JSON.parse(line.slice(6));
  });
}
