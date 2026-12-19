// Store a shared prefix once. Buffer at most one block per active lane and
// concatenate gzip members so long branches never require a full trace in RAM.
import { appendFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { check, sha } from './playtest.mjs';
import { compareSnapshots, snapshots } from '../state-trace.mjs';

const segment=(dir,id)=>join(dir,'traces',id+'.jsonl.gz');
export function traceWriter(dir,count) {
  mkdirSync(join(dir,'traces'));
  const receipt={version:1,tails:new Array(count)};
  function begin(index) {
    const path=segment(dir,index);
    let data='';
    function flush() {
      if(!data) return;
      appendFileSync(path,gzipSync(data,{level:1}));
      data='';
    }
    return {
      add({frame,tick,state,quit}) {
        data+=JSON.stringify({frame,tick,state,quit})+'\n';
        if(data.length>=65536) flush();
      },
      end() {
        flush();
        if(index==='prefix') receipt.prefix=sha(path);
        else receipt.tails[index]=sha(path);
      }
    };
  }
  return {begin,receipt};
}

async function* branch(dir,batch,index) {
  const pieces=batch.prefix?['prefix',index]:[index];
  let frame=0;
  for(const id of pieces) {
    const path=segment(dir,id);
    const expected=id==='prefix'?batch.traces.prefix:batch.traces.tails[id];
    check(statSync(path,{throwIfNoEntry:false})?.isFile() && sha(path)===expected,
      'Simulation trace changed','ARTIFACT_CHANGED',{index,segment:id});
    for await(const row of snapshots(path,frame)) {
      frame=row.frame;
      yield row;
    }
  }
}

export async function firstChange(source,before,dir,after,index) {
  const comparison=await compareSnapshots(branch(source,before,index),branch(dir,after,index));
  return {index,...comparison};
}
