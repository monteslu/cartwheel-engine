// The coordinator keeps key.json. Only the public folder goes to reviewers.
import {createHash,randomBytes,randomInt} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {inside,evidenceFile} from './agent-evidence.mjs';
import {decodeImage,writePng} from './png.mjs';
import {boardImages} from './agent-board-views.mjs';
import {motionFiles,player} from './agent-motion.mjs';

const common=['start.png','middle.png','end.png'];
function files(task,motion) {
  const stills=task==='tabletop'?[...common,...boardImages.map(name=>'tabletop/'+name)]:common;
  return [...stills,...motionFiles(motion).filter(file=>file!=='middle.png')];
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const save=(file,obj)=>writeFileSync(file,JSON.stringify(obj,null,2)+'\n',{flag:'wx'});
function check(cond,message) { if(!cond) throw Error(message); }

export async function blind(root,plan,path) {
  const candidates=plan.attempts.filter(({expected:{id,task}})=>
    files(task,plan.config.motion).some(file=>existsSync(join(root,id,file))));
  check(candidates.length,'No captured attempts');
  for(let i=candidates.length-1;i>0;i--) {
    const j=randomInt(i+1);
    [candidates[i],candidates[j]]=[candidates[j],candidates[i]];
  }
  mkdirSync(path);
  const folder=join(path,'public');
  mkdirSync(folder);
  const entries=[],ratings=[];
  for(const {expected:{id,task}} of candidates) {
    const source=inside(root,id),code=randomBytes(12).toString('hex');
    const target=join(folder,code);
    mkdirSync(target);
    const frames={};
    if(task==='tabletop') mkdirSync(join(target,'tabletop'));
    if(plan.config.motion) {
      mkdirSync(join(target,'motion'));
      writeFileSync(join(target,'play.html'),player(plan.config.motion),{flag:'wx'});
    }
    for(const file of files(task,plan.config.motion)) {
      const {value,digest:original}=await evidenceFile(source,file,false);
      const {w,h,rgba}=decodeImage(value,file,{maxPixels:1920*1080});
      check(w===1920&&h===1080,'Expected 1080p captures in '+source);
      // Drop filenames and ancillary chunks such as software and author tags.
      writePng(join(target,file),w,h,rgba);
      frames[file]={original,public:digest(readFileSync(join(target,file)))};
    }
    const calibration=task==='tabletop'?(await evidenceFile(source,'tabletop/views.json')).digest:undefined;
    // Bound key.json even with 8,400 attempts and 61-frame clips.
    const signature=plan.config.motion?digest(JSON.stringify(frames)):frames;
    entries.push({id,code,frames:signature,calibration});
    ratings.push({code,task,visual:plan.visual.map(()=>null),motionReviewed:false,reason:'',
      board:task==='tabletop'?{overhead:'',grazing:''}:undefined});
  }
  const key=join(path,'key.json');
  save(key,{protocol:plan.protocol,entries});
  save(join(folder,'ratings.json'),{rubric:plan.visual,ratings});
  return {count:entries.length,keyDigest:digest(readFileSync(key)),folder};
}

export async function ratings(root,plan,path,keyDigest) {
  const folder=realpathSync(path);
  const key=await evidenceFile(folder,'key.json');
  check(key.digest===keyDigest&&key.value.protocol===plan.protocol,'Review key or protocol changed');
  const source=inside(folder,'public'),sheet=await evidenceFile(source,'ratings.json');
  const {rubric,ratings}=sheet.value;
  const {entries}=key.value;
  check(equal(rubric,plan.visual)&&Array.isArray(ratings)&&ratings.length===entries.length,'Review rubric or count changed');
  const byCode=new Map(ratings.map(r=>[r.code,r]));
  const results=[];
  for(const {id,code,frames,calibration} of entries) {
    const r=byCode.get(code),dir=inside(root,id);
    const expected=plan.attempts.find(a=>a.expected.id===id)?.expected;
    check(expected&&r&&r.task===expected.task,'Missing or incorrect review for '+code);
    check(Array.isArray(r.visual)&&r.visual.length===rubric.length&&r.visual.every(v=>typeof v==='boolean')&&
      r.motionReviewed===true&&typeof r.reason==='string'&&r.reason.trim(),'Incomplete review for '+code);
    if(plan.config.motion) {
      const page=await evidenceFile(inside(source,code),'play.html',false);
      check(page.digest===digest(player(plan.config.motion)),'Motion viewer changed for '+code);
    }
    const observed={};
    for(const file of files(expected.task,plan.config.motion)) {
      const original=await evidenceFile(dir,file,false);
      const copy=await evidenceFile(inside(source,code),file,false);
      observed[file]={original:original.digest,public:copy.digest};
    }
    check(equal(plan.config.motion?digest(JSON.stringify(observed)):observed,frames),'Capture changed for '+code);
    let board;
    if(expected.task==='tabletop') {
      check((await evidenceFile(dir,'tabletop/views.json')).digest===calibration,'Board calibration changed for '+code);
      board={};
      for(const view of ['overhead','grazing']) {
        const cells=r.board?.[view];
        check(typeof cells==='string' && /^[012?]{25}$/.test(cells),'Incomplete board reading for '+code);
        board[view]=cells;
      }
    }
    results.push({id,code,visual:r.visual,reason:r.reason,board});
  }
  return {protocol:plan.protocol,keyDigest,ratingsDigest:sheet.digest,results};
}
