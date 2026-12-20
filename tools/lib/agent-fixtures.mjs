// Evaluator-owned trees. Hash regular files without interpreting or running
// them. Keep empty directories and executable bits when copying a project.
import {createHash} from 'node:crypto';
import {chmodSync,copyFileSync,createReadStream,lstatSync,mkdirSync,readdirSync,
  realpathSync,rmSync,writeFileSync,constants} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';

const hash=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const check=(ok,message)=>{if(!ok) throw Error(message);};
const segment=s=>/^[^\\/:*?"<>|\x00-\x1f]+$/.test(s) && !/[. ]$/.test(s) &&
  !/^(con|nul|aux|prn|com[1-9]|lpt[1-9])(\.|$)/i.test(s);

export function separate(input,output) {
  const dest=resolve(output);
  const sub=relative(realpathSync(input),join(realpathSync(dirname(dest)),basename(dest)));
  check(isAbsolute(sub)||sub==='..'||sub.startsWith('..'+sep),'Choose an output outside the input tree');
}

async function scan(root) {
  check(lstatSync(root).isDirectory(),'Expected a fixture directory, without links');
  const entries=[];
  async function walk(prefix) {
    const names=new Set();
    for(const name of readdirSync(join(root,prefix)).sort()) {
      const path=prefix+name,file=join(root,path),stat=lstatSync(file);
      const key=name.normalize('NFC').toLowerCase();
      check(segment(name) && !names.has(key),'Nonportable fixture path '+path);
      names.add(key);
      if(stat.isDirectory()) {
        entries.push({path:path+'/'});
        await walk(path+'/');
      } else {
        check(stat.isFile(),'Refusing link or special fixture '+path);
        const sha=createHash('sha256');
        for await(const data of createReadStream(file)) sha.update(data);
        entries.push({path,size:stat.size,executable:Boolean(stat.mode&0o111),sha256:sha.digest('hex')});
      }
    }
  }
  await walk('');
  return entries;
}

function copy(root,entries,dest) {
  mkdirSync(dest);
  for(const {path,executable} of entries) {
    const target=join(dest,path);
    if(path.endsWith('/')) mkdirSync(target);
    else {
      copyFileSync(join(root,path),target,constants.COPYFILE_EXCL);
      chmodSync(target,executable?0o755:0o644);
    }
  }
}

export async function duplicateProject(source,projects) {
  const entries=await scan(source);
  check(entries.some(r=>r.sha256),'Missing blank project files in '+source);
  for(const project of projects) {
    copy(source,entries,project);
    check(hash(entries)===hash(await scan(project)),'Blank project changed during copy');
  }
}

export async function inventory(root,engines,tasks) {
  const entries=await scan(root),names=engines.map(e=>e.name);
  check(names.every(name=>segment(name) && name===name.trim()),'Use portable engine names for frozen fixtures');
  const groups=new Map();
  for(const {task} of tasks) {
    groups.set('evaluator/'+task+'/',[]);
    for(const name of names) groups.set('starters/'+name+'/'+task+'/',[]);
  }
  const parents=new Set(['starters/','evaluator/',...names.map(name=>'starters/'+name+'/')]);
  for(const entry of entries) {
    if(parents.has(entry.path)) continue;
    const parts=entry.path.split('/');
    const prefix=parts.slice(0,parts[0]==='starters'?3:2).join('/')+'/';
    const group=groups.get(prefix);
    check(group && entry.path.startsWith(prefix),'Unexpected fixture path '+entry.path);
    if(entry.path!==prefix) group.push({...entry,path:entry.path.slice(prefix.length)});
  }
  for(const [prefix,rows] of groups) check(rows.some(r=>r.sha256),'Missing fixture files in '+prefix);
  const files=entries.filter(r=>r.sha256);
  return {entries,groups,summary:{fixtures:'tree-v1:'+hash(entries),files:files.length,
    bytes:files.reduce((n,row)=>n+row.size,0),projects:tasks.length*engines.length}};
}

const starter=({engine,task})=>'starters/'+engine+'/'+task+'/';
export function starterHash(bundle,expected) {
  return hash(bundle.groups.get(starter(expected)));
}
export async function freeze(root,bundle,dest) {
  copy(root,bundle.entries,dest);
  check('tree-v1:'+hash(await scan(dest))===bundle.summary.fixtures,'Fixture changed during copy');
}

export async function stage(root,bundle,{prompt,expected},dest) {
  separate(root,dest);
  const rows=bundle.groups.get(starter(expected));
  const project=join(dest,'project');
  mkdirSync(dest);
  try {
    copy(join(root,'fixtures',starter(expected)),rows,project);
    check(hash(await scan(project))===expected.starterHash,'Starter changed during copy');
    writeFileSync(join(dest,'prompt.txt'),prompt,{flag:'wx'});
    writeFileSync(join(root,expected.id,'staged.json'),JSON.stringify(expected,null,2)+'\n',{flag:'wx'});
  } catch(error) {
    rmSync(dest,{recursive:true,force:true});
    throw error;
  }
  return {expected,project};
}
