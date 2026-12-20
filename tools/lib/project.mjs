import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { exportPresets, readProject } from '../cwexport/index.mjs';
import { createReadStream, realpathSync, lstatSync, readdirSync, readlinkSync, appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, sep, basename, dirname, join, resolve } from 'node:path';
import { artifact, build, check, root, sdkTarget, projectBinary, parsePlan, read, record, openRun } from './playtest.mjs';

export const templates=['empty_2d','empty_3d','platformer_2d','platformer_3d'];

function starter(app,template) {
  const input=[], frames=template==='platformer_3d'?300:120;
  const assertions=[{frame:frames,field:'game.ticks',equals:frames}];
  if (template.startsWith('platformer_')) {
    const side=template==='platformer_2d', jump=side?60:40;
    input.push({frame:10,axes:{lx:1}},{frame:jump,axes:{lx:1},buttons:['south']},{frame:jump+4,axes:{lx:1}});
    assertions.push({frame:frames,field:'player.jumps',equals:1},{frame:frames,field:side?'coins':'gems',atLeast:1});
  } else {
    input.push({frame:30,buttons:['south']},{frame:34});
    assertions.push({frame:frames,field:'game.presses',equals:1});
  }
  return {version:1,app,project:'.',frames,input,assertions};
}

// Unlike cw.json, give the agent possible actions without a winning script.
function starterSearch(app,template) {
  const base={app,project:'.'};
  if(!template.startsWith('platformer_')) return {...base,budget:8,depth:3,
    objectives:{'press twice':{field:'game.presses',atLeast:2}},
    actions:[{frames:6},{buttons:['south'],frames:6,hold:2}]};
  const pickup={field:template==='platformer_2d'?'coins':'gems',atLeast:1};
  const right={axes:{lx:1}},jump={buttons:['south']};
  return {...base,start:15,budget:64,depth:5,
    objectives:{
      'collect a pickup':pickup,
      'jump and land':{sequence:[
        {all:[{field:'player.jumps',equals:1},{field:'player.on_floor',equals:0}]},
        {frames:4,all:[{field:'player.on_floor',equals:1},pickup,{field:'player.respawns',equals:0}]}
      ]}
    },
    actions:[{...right,frames:24},{...right,...jump,frames:24},{frames:24},{...jump,frames:24}]};
}

export function createProject(path,template='empty_2d',app) {
  const project=resolve(path);
  check(templates.includes(template),'Choose a template from '+templates.join(', '),'USAGE');
  app??=basename(project).replace(/[^A-Za-z0-9_]/g,'_').replace(/^(?=\d)/,'_');
  check(/^[A-Za-z_][A-Za-z0-9_]*$/.test(app),'Use a C identifier for --app','USAGE');
  const src=join(root,'editor/templates',template);
  check(!existsSync(project),'Choose a new directory','PROJECT_EXISTS',{project});
  check(!project.startsWith(join(root,'editor/templates')+sep),'Create projects outside the template directory','USAGE');
  mkdirSync(dirname(project),{recursive:true});
  mkdirSync(project);
  // Claim the directory exclusively above. Newer Node versions also
  // apply errorOnExist to the destination directory itself.
  for(const entry of readdirSync(src)) {
    cpSync(join(src,entry),join(project,entry),{recursive:true,force:false,errorOnExist:true,
      filter:f=>!['template.cfg','.cwbuild','.cwcache','exports'].includes(basename(f))});
  }
  const settings=join(project,'project.cwproj');
  const text=readFileSync(settings,'utf8').replace(/^app = .*$/m,'app = '+app).replace(/^name = .*$/m,'name = '+app);
  // The exporter uses one macOS preset name for its Apple silicon bundle.
  const platform=sdkTarget?.startsWith('macos-')?'macos':sdkTarget;
  const native=platform?text.replace(/^export\.native\.platform = .*$/m,'export.native.platform = '+platform):text;
  writeFileSync(settings,native.trimEnd()+'\ngame_exe = '+projectBinary(app)+'\ngame_cart = .cwbuild/cart-wgpu/carts/'+app+'.wasc\n');
  const plan=join(project,'cw.json');
  writeFileSync(plan,JSON.stringify(starter(app,template),null,2)+'\n',{flag:'wx'});
  const exploration=join(project,'explore.json'),search=starterSearch(app,template);
  writeFileSync(exploration,JSON.stringify(search,null,2)+'\n',{flag:'wx'});
  const objectives=Object.keys(search.objectives);
  return {project,template,app,plan,next:['cw','test',plan],exploration,objectives,
    explore:['explore',exploration,'--objective',objectives.at(-1),'--diagnose','--minimize']};
}

async function inventory(base,path) {
  const st=lstatSync(path);
  const name=relative(base,path).split(sep).join('/');
  check(name && !name.startsWith('../') && name!=='..','Export outside package directory','INVALID_PACKAGE');
  if (st.isSymbolicLink()) return [{name,link:readlinkSync(path)}];
  if (st.isDirectory()) {
    const entries=[];
    for (const file of readdirSync(path).sort()) entries.push(...await inventory(base,join(path,file)));
    return entries;
  }
  check(st.isFile(),'Unsupported package entry '+name,'INVALID_PACKAGE');
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return [{name,bytes:st.size,executable:!!(st.mode&0o111),sha256:hash.digest('hex')}];
}

export async function packageProject(path,dir,options) {
  const project=resolve(path);
  const {keys,presets}=readProject(project);
  const selected=options.preset===undefined ? Object.keys(presets) : options.preset.split(',');
  check(selected.length && selected.every(s=>Object.hasOwn(presets,s)) && new Set(selected).size===selected.length,
    'Choose distinct export presets from project.cwproj','INVALID_PRESET',{available:Object.keys(presets)});
  const base=join(dir,'packages');
  const log=join(dir,'export.log');
  writeFileSync(log,'');
  const results=await exportPresets({project,presets:selected,out:base,validate:options.validate,
    version:options.version,onLog:line=>appendFileSync(log,line+'\n')});
  for (const result of results) {
    if (!result.ok || options.validate) continue;
    const files=[];
    for (const file of result.files) {
      const target=resolve(project,file);
      check(existsSync(target),'Missing output '+file,'INVALID_PACKAGE');
      files.push(relative(dir,target).split(sep).join('/'));
    }
    result.files=files;
  }
  const entries=existsSync(base) ? await inventory(dir,base) : [];
  const summary={app:keys.app,validatedOnly:!!options.validate,results,files:entries.length,
    bytes:entries.reduce((sum,f)=>sum+(f.bytes??0),0)};
  writeFileSync(join(dir,'packages.json'),JSON.stringify({version:1,...summary,entries},null,2)+'\n');
  check(results.every(r=>r.ok),'One or more exports failed','EXPORT_FAILED',summary);
  return summary;
}

async function verifiedPackage(path) {
  const dir=resolve(path), report=read(join(dir,'packages.json'));
  check(report.version===1 && !report.validatedOnly && report.results?.length &&
    report.results.every(r=>r.ok && r.files?.length) && report.entries?.length,
    'Expected a completed package build','INVALID_PACKAGE');
  const current=await inventory(dir,join(dir,'packages'));
  const files=new Map(current.map(f=>[f.name,f]));
  const changed=[];
  for (const file of report.entries) {
    if (!isDeepStrictEqual(files.get(file.name),file)) changed.push(file.name);
    files.delete(file.name);
  }
  changed.push(...files.keys());
  check(!changed.length,'Package files changed','ARTIFACT_CHANGED',{changed});
  return {report,current};
}

export async function verifyPackages(path,against) {
  const {report,current}=await verifiedPackage(path);
  const summary={app:report.app,verified:current.length,presets:report.results.map(r=>r.preset)};
  if (against===undefined) return summary;
  const baseline=await verifiedPackage(against);
  check(realpathSync(join(path,'packages'))!==realpathSync(join(against,'packages')),
    'Choose two distinct package directories','PACKAGE_MISMATCH');
  const targets=r=>r.results.map(({preset,platform,version,files})=>({preset,platform,version,files:[...files].sort()}))
    .sort((a,b)=>a.preset.localeCompare(b.preset));
  const expected=targets(baseline.report),actual=targets(report);
  check(report.app===baseline.report.app && isDeepStrictEqual(actual,expected),
    'Compare the same app, versions, presets and deliverables','PACKAGE_MISMATCH',
    {expected:{app:baseline.report.app,targets:expected},actual:{app:report.app,targets:actual}});
  const previous=new Map(baseline.current.map(f=>[f.name,f]));
  const differences=[];
  for(const entry of current) {
    const before=previous.get(entry.name);
    if(!isDeepStrictEqual(entry,before)) differences.push({name:entry.name,before:before??null,after:entry});
    previous.delete(entry.name);
  }
  for(const before of previous.values()) differences.push({name:before.name,before,after:null});
  const comparison={against:resolve(against),match:!differences.length,differences};
  check(comparison.match,'Verified exports differ','PACKAGE_DIFFERENCE',{...summary,comparison});
  return {...summary,comparison};
}

export async function verifyProject(path,dir,limits,provenance) {
  const project=resolve(path);
  const {keys,presets}=readProject(project);
  const folder=join(project,'tests/playtests');
  const plans=[join(project,'cw.json')];
  if (existsSync(folder)) for (const name of readdirSync(folder).sort())
    if (name.endsWith('.json')) plans.push(join(folder,name));
  const cases=plans.map(file=>{
    const p=parsePlan({project,...read(file)},dirname(file));
    check(p.project===project && p.app===keys.app,'Expected '+keys.app+' in '+file,'PROJECT_MISMATCH');
    return p;
  });
  const trials=[];
  const compilation=await build(cases[0],dir,async compiled=>{
    for (const [i,p] of cases.entries()) {
      const first=artifact(join(dir,'trial-'+i));
      const result=await record(p,first);
      const repeat=await record(p,artifact(first+'-repeat'),{reference:openRun(first)});
      const {comparison}=repeat;
      trials.push({plan:relative(project,plans[i]),frames:p.frames,recording:first,repeat:repeat.dir,
        failure:result.failure??repeat.failure,failedRecording:result.failure?first:repeat.failure?repeat.dir:undefined,
        match:comparison.match,difference:comparison.match?undefined:comparison,trace:result.hashes['trace.jsonl']});
    }
    return compiled;
  });
  const roots=join(project,'roots.txt');
  let audit;
  if (existsSync(roots) || limits!==undefined || provenance!==undefined) {
    const {assets}=await import('./assets.mjs');
    audit=await assets(roots,artifact(join(dir,'assets')),limits,cases[0].build,{provenance});
  }
  const exports=Object.keys(presets).length ?
    await packageProject(project,artifact(join(dir,'exports')),{validate:true}) : undefined;
  const firstFailure=trials.find(t=>!t.match || t.failure);
  const summary={app:keys.app,compilation,trials,firstFailure,audit,exports};
  writeFileSync(join(dir,'verification.json'),JSON.stringify(summary,null,2)+'\n');
  check(!firstFailure && !audit?.errors.length && !audit?.violations.length,
    'Project verification failed','VERIFY_FAILED',summary);
  return summary;
}

// Upload only top-level deliverables returned by the exporters, never the
// contents of build directories (which can include local signing settings).
export async function publish(path,options) {
  const dir=resolve(path), {repo,tag}=options;
  check(typeof repo==='string' && /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9_][\w.-]*$/.test(repo) &&
    typeof tag==='string' && /^v\d+\.\d+\.\d+([-+][\w.+-]+)?$/.test(tag),
    'Supply --repo OWNER/REPO and --tag vX.Y.Z','USAGE');
  const {comparison}=await verifyPackages(dir,options.against);
  const report=read(join(dir,'packages.json')), files=[], names=new Set();
  for (const result of report.results) {
    check('v'+result.version===tag,'Tag does not match '+result.preset+' version','VERSION_MISMATCH');
    const start=files.length;
    for (const file of result.files) {
      const item=report.entries.find(entry=>entry.name===file);
      if (!item?.sha256) continue; // staged directory
      const name=basename(file);
      check(/^[\w.-]+$/.test(result.preset) && !['.','..'].includes(result.preset) &&
        file==='packages/'+result.preset+'/'+name && /^[\w.+-]+\.(zip|tar\.gz|AppImage|apk|wasc)$/.test(name),
        'Unexpected release asset '+file,'INVALID_PACKAGE');
      check(!names.has(name),'Release asset names collide: '+name,'INVALID_PACKAGE');
      names.add(name);
      files.push({name,sha256:item.sha256,path:join(dir,file)});
    }
    check(files.length>start,'No release asset for '+result.preset,'INVALID_PACKAGE');
  }
  const summary={repo,tag,files,dryRun:!!options['dry-run'],comparison};
  if (summary.dryRun) return summary;
  const r=spawnSync('gh',['release','create',tag,'--repo',repo,'--verify-tag','--generate-notes',
    ...files.map(f=>f.path)],{encoding:'utf8'});
  check(r.status===0,r.error?.message||r.stderr.trim()||'GitHub release failed','PUBLISH_FAILED',summary);
  return {...summary,url:r.stdout.trim()};
}
