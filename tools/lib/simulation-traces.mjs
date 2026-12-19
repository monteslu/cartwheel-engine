// Store a shared prefix once. Buffer at most one block per active lane and
// concatenate gzip members so long branches never require a full trace in RAM.
import { copyFileSync, appendFileSync, mkdirSync, statSync } from 'node:fs';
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
  function copyPrefix(previous) {
    const path=segment(dir,'prefix');
    copyFileSync(previous.path,path);
    check(sha(path)===previous.hash,'Shared simulation trace changed','ARTIFACT_CHANGED',{segment:'prefix'});
    receipt.prefix=previous.hash;
  }
  function cachePrefix(path) {
    copyFileSync(segment(dir,'prefix'),path);
    return {path,hash:receipt.prefix};
  }
  return {begin,receipt,copyPrefix,cachePrefix};
}

export async function* traceSegment(dir,batch,id) {
  const shared=id==='prefix';
  const expected=shared?batch.traces.prefix:batch.traces.tails[id];
  yield* verifiedSegment(dir,id,expected,shared?0:batch.prefix,shared?batch.prefix:batch.results[id].frame);
}

export async function* verifiedSegment(dir,id,expected,start,end) {
  const path=segment(dir,id);
  check(statSync(path,{throwIfNoEntry:false})?.isFile() && sha(path)===expected,
    'Simulation trace changed','ARTIFACT_CHANGED',{segment:id});
  let frame=start;
  for await(const row of snapshots(path,frame)) {
    frame=row.frame;
    yield row;
  }
  check(frame===end,
    'Incorrect simulation trace length','ARTIFACT_CHANGED',{segment:id});
}

export async function* branch(dir,batch,index) {
  if(batch.prefix) yield* traceSegment(dir,batch,'prefix');
  yield* traceSegment(dir,batch,index);
}

export async function firstChange(source,before,dir,after,index) {
  const comparison=await compareSnapshots(branch(source,before,index),branch(dir,after,index));
  return {index,...comparison};
}
