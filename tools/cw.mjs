import { applyConfig, configSpec, configSchema } from './lib/command-config.mjs';
import { temporalOps } from './lib/temporal.mjs';
// One JSON result per command. stdout is the protocol, logs belong to the run directory.
import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { artifact, build, check, checkGroups, checkRecording, inspect, loadPlan, openEvidence, openRun, predicates, assertionOps, read, record, root, retest, sdk, projectBuild, workspace, minimize, trimPlan, validatePlanInput } from './lib/playtest.mjs';

import { commandSchemas, checkElapsed, failure, protocol, version } from './lib/cli-protocol.mjs';

const usage = {
  capabilities: '', art:'CART', validate:'PLAN', dev:'PLAN', timing:'TRACE FRAME|worst|stalls|tiles', optimize:'REPORT', new:'DIR', package:'PROJECT', publish:'PACKAGE_DIR', assets:'ROOTS', texture:'PNG', geometry:'MODEL.glb', scan:'MODEL.ply', visual:'MANIFEST', balance:'STUDY.json', explore:'SEARCH.json', actions:'PLAN', capture:'PLAN', budget:'CAPTURE', hotspots:'CAPTURE', visibility:'CAPTURE NODE', probe:'CAPTURE X Y', timeline:'PLAN', simulate:'PLAN', docs:'SYMBOL', build:'PLAN', run:'PLAN', test:'PLAN',
  check:'RUN RULES.json', inspect:'RUN FRAME', why:'RUN FRAME', stance:'RUN CONFIG', drift:'RUN LEFT RIGHT', desync:'LEFT.jsonl RIGHT.jsonl', netbench:'PLAN', netsearch:'PLAN', netreplay:'TRACE.jsonl', replay:'RUN', retest:'RUN', verify:'RUN', diagnose:'RUN', explain:'RUN',
  branch:'RUN FRAME INPUT.json', minimize:'RUN'
};
// Each option belongs to one or more commands. More specific constraints
// (for instance, --parts requires --ragdoll) are checked after parsing.
const planCommands=['validate','dev','actions','run','test','build','timeline','simulate','capture'];
const optionGroups={
  schema:['capabilities'],
  'elapsed-budget-ms':Object.keys(usage),
  'plan':[...planCommands,'netbench'],
  'out':['timing','dev','package','assets','texture','geometry','scan','balance','explore','actions','capture','simulate','build','run','test',
    'netbench','netsearch','netreplay','replay','retest','verify','diagnose','explain','branch','minimize'],
  'tune':['netbench'],
  'tile-size':['texture'],
  'max-bytes':['texture','geometry'],
  'mesh primitive triangles levels scene partition max-root-bytes':['geometry'],
  'case':['replay','inspect','check','diagnose','minimize','explain'],
  'against-case':['diagnose','explain'],
  'cases':['validate','dev','test','simulate'],
  'jobs':['validate','dev','test','simulate','balance','explore','verify','retest'],
  'require-new':['art'],
  'against':['netbench','art','assets','diagnose','explore','budget','explain','balance','timing','optimize','publish','why','verify'],
  'limits':['capture','budget','assets','optimize','verify'],
  'strict':['validate','explore','balance','simulate','check','verify','retest'],
  'dev':['explore','retest'],'tcc':['dev','explore','retest'],'stdio':['dev','simulate'],
  'validate':['explore','package'],'all':['verify','package','visibility'],'provenance':['assets','verify'],
  'decisions':['verify','replay','retest','explain'],
  'build-dir':['verify','replay','retest','minimize','explain'],
  'repair-input':['test'],'diagnose minimize':['test','explore'],
  'save-removals':['test','explain'],'timeline':['test','explain','explore','minimize'],
  'trials by-control':['test','explain','explore','minimize'],
  'attempts':['test','explore'],'replay-baseline max-stage-delay max-segment-delay refine-coverage':['explore'],'traces':['balance','simulate'],'offline':['netbench','diagnose'],
  'seat':['actions'],'culling':['capture','budget'],'labels post light caster occluder views at':['capture'],
  'gpu':['assets','capture'],'turntable collision lod ragdoll parts optimize':['assets'],
  'up scale texture':['scan'],'min-iou min-pixels max-pixel-drop weak-gap':['visibility'],'tolerance':['drift'],'edits used':['netreplay'],
  'template app':['new'],'preset version':['package'],'tag repo':['publish'],'dry-run':['branch','netbench','publish','simulate'],
  'workers':['simulate','explore','test'],'max-frames':['simulate'],'objective':['explore','test'],
  'field from':['why'],
  'matrix':['optimize'],
  'min-gain':['optimize','budget'],'target visual':['optimize'],'budget-ms':['timing'],'page':['docs']
};
const flags=new Set(['schema','culling','optimize','matrix','repair-input','diagnose','minimize','used','refine-coverage','replay-baseline','decisions','save-removals','offline','traces','strict','dev','by-control','tcc','stdio','dry-run','all','validate','timeline']);
const optionsByCommand=Object.fromEntries(Object.keys(usage).map(k=>[k,{}]));
const options={};
for(const [group,commands] of Object.entries(optionGroups)) for(const key of group.split(' ')) {
  options[key]={type:flags.has(key)?'boolean':'string'};
  for(const name of commands) optionsByCommand[name][key]=options[key].type;
}
// A config supplies existing options only. Keep stream mode and publication explicit.
options.config={type:'string'};
for(const [name,accepted] of Object.entries(optionsByCommand))
  if(name!=='publish' && Object.keys(accepted).length) accepted.config='string';
let configuration,canDev,elapsedLimit;
const available=name=>canDev || (name!=='dev' && name!=='tcc');
const lookup=name=>({action:'run',argv:['capabilities',name]});

// Offer only read-only lookups. Never reissue an operation with guessed arguments.
async function usageHelp(result) {
  const {spellings}=await import('./lib/spelling.mjs');
  const known=Object.hasOwn(usage,command);
  const query=result.subject??command;
  if(!known || result.subject!==undefined) {
    const names=spellings(query,Object.keys(usage).filter(available));
    if(names.length) {
      result.suggestions=names.map(name=>({name,next:lookup(name)}));
      result.next=names.length===1?lookup(names[0]):{action:'inspect',field:'suggestions'};
    }
    return;
  }
  if(command==='capabilities' || !available(command) || result.next.action!=='run' ||
     result.next.argv[0]!=='capabilities') return;
  result.next=lookup(command);
  if(result.code==='ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    // Re-tokenize without strict validation to recover the name, never the value.
    const {tokens}=parseArgs({args:process.argv.slice(2),allowPositionals:true,options,tokens:true,strict:false});
    const unknown=tokens.find(t=>t.kind==='option' && !Object.hasOwn(options,t.name));
    if(unknown) result.option=unknown.name;
  }
  if(result.option && !Object.hasOwn(optionsByCommand[command],result.option)) {
    const names=spellings(result.option,Object.keys(optionsByCommand[command]).filter(available));
    if(names.length) result.suggestions=names.map(name=>({name,next:lookup(command)}));
  }
}
// parseArgs may reject options before it returns the command.
let command=process.argv[2]?.startsWith('-') ? '' : process.argv[2]??'',dir;
async function main() {
  // Only exact help forms are queries. Never drop extra arguments or execute
  // the requested operation while an agent is discovering its options.
  canDev=!sdk || (process.platform==='linux' && existsSync(join(root,'bin/cwhot')) &&
    read(join(root,'manifest.json')).target==='linux-'+process.arch);
  const raw=process.argv.slice(2);
  const help=arg=>arg==='--help'||arg==='-h';
  let input=raw;
  if(raw[0]==='help'||help(raw[0])) input=['capabilities',...raw.slice(1)];
  else if(raw.length===2 && !raw[0].startsWith('-') && help(raw[1])) input=['capabilities',raw[0]];
  const {positionals,values,tokens} = parseArgs({args:input,allowPositionals:true,options,tokens:true});
  [command='capabilities']=positionals;
  check(Object.hasOwn(usage,command),'Unknown command. Run cw capabilities.','USAGE');
  const seen=new Set();
  for(const {kind,name,value} of tokens) if(kind==='option') {
    check(!seen.has(name),'Repeated option --'+name,'USAGE',{option:name});
    seen.add(name);
    check(value===undefined || value.trim(),'Empty value for --'+name,'USAGE',{option:name});
    check(Object.hasOwn(optionsByCommand[command],name),'Option --'+name+' does not apply to '+command,'USAGE',{option:name});
  }
  const args = positionals.slice(1);
  if(values.config) configuration=applyConfig(values,command,optionsByCommand,args);
  const objectiveTest=command==='test' && values.objective!==undefined;
  const searching=command==='explore' || objectiveTest;
  check(!objectiveTest || values.cases===undefined,'Choose test --objective or test --cases','USAGE');
  if(values['elapsed-budget-ms']!==undefined) {
    const limit=Number(values['elapsed-budget-ms']);
    check(Number.isFinite(limit) && limit>0,'--elapsed-budget-ms requires a positive number','USAGE',{option:'elapsed-budget-ms'});
    elapsedLimit=limit;
  }
  if(values.workers!==undefined || values.jobs!==undefined) {
    check(values.jobs===undefined || values.workers===undefined,'Choose --jobs or --workers','USAGE');
    const option=values.workers!==undefined?'workers':'jobs';
    const count=values[option];
    check(/^[1-9]\d*$/.test(count) && Number(count)<=32,'Use --'+option+' 1..32','USAGE',
      {option,range:{min:1,max:32}});
    values.jobs=count;
    check(command!=='test' || objectiveTest || values.workers===undefined,'test --workers requires --objective. Use --jobs with --cases','USAGE');
  }
  check(values.attempts===undefined || (searching && /^[1-9]\d*$/.test(values.attempts) && Number.isSafeInteger(Number(values.attempts))),
    '--attempts N requires explore or test --objective and a positive integer','USAGE');
  check(canDev || (command!=='dev' && !values.dev),
    'Live editing needs a matching Linux desktop SDK with cwhot','UNSUPPORTED');
  check(values['budget-ms']===undefined || (command==='timing' && Number.isFinite(Number(values['budget-ms'])) &&
    Number(values['budget-ms'])>0),'--budget-ms requires timing and a positive number','USAGE');
  if (command==='scan') {
    check(['y','z'].includes(values.up??'y') && Number.isFinite(Number(values.scale??1)) &&
      Number(values.scale??1)>0 && (values.texture===undefined || values.texture.trim()),
      'Expected --up y|z, positive --scale and a texture path if supplied','USAGE');
  }
  check(values.turntable===undefined || (command==='assets' && values.turntable && ['gl','webgpu'].includes(values.gpu??'gl')),
    '--turntable MODEL [--gpu gl|webgpu] requires assets','USAGE');
  check(values.parts===undefined || (values.ragdoll && /^(?:[1-9]|[12][0-9]|3[0-2])$/.test(values.parts)),
    '--parts 1..32 requires --ragdoll','USAGE');
  check(values.lod===undefined || (values.collision && /^(0|[1-9][0-9]?)$/.test(values.lod)),'--lod 0..99 requires --collision','USAGE');
  check(!values.offline || command==='netbench' || (command==='diagnose' && values.out===undefined),
    '--offline requires diagnose without --out or netbench --against DIR','USAGE');
  const strictBatch=values.strict && ['verify','retest'].includes(command);
  check(!values.strict || strictBatch || ['validate','simulate','check'].includes(command) || (command==='explore' && values.validate) || (command==='balance' && values.against),'--strict requires check, simulate, verify/retest of a simulation batch, validate, explore --validate or balance --against','USAGE');
  check(!values.dev || (command==='explore' || (command==='retest' && (sdk || values['build-dir']===undefined))),
    '--dev requires explore or retest. Combining it with --build-dir requires a Linux SDK','USAGE');
  check(!values.tcc || command==='dev' || values.dev,'--tcc requires dev, explore --dev or retest --dev','USAGE');
  check(values.tolerance===undefined || (command==='drift' && values.tolerance.trim() &&
    Number.isFinite(Number(values.tolerance)) && Number(values.tolerance)>=0),
    '--tolerance requires drift and a nonnegative number','USAGE');
  const needsPlan = planCommands.includes(command) || command==='netbench';
  if (needsPlan && !args.length) args.push(values.plan ?? (command==='netbench'?'netbench.json':objectiveTest?'explore.json':'cw.json'));
  else check(!values.plan,'Use --plan only instead of a positional plan','USAGE');
  const projectCheck=command==='verify' && values.all;
  check(values.provenance===undefined || ((command==='assets' || projectCheck) && values.provenance.trim()),
    '--provenance FILE requires assets or verify --all','USAGE');
  if (!args.length && (projectCheck || command==='package')) args.push('.');
  if(command==='capabilities') check(args.length<=1,'Expected cw capabilities [COMMAND]','USAGE');
  else check(args.length===(usage[command] ? usage[command].split(' ').length : 0),'Expected cw '+command+' '+usage[command],'USAGE');
  const [source,frame,changes] = args;
  check(values.labels===undefined || (command==='capture' && values.labels.trim() &&
    ['culling','views','post','light','caster','occluder','limits','at'].every(key=>values[key]===undefined)),
    'Use capture --labels FILE with --gpu and no scene views or budget options','USAGE');
  check(values.page===undefined || (!source.startsWith('node:') && /^[1-9]\d*$/.test(values.page) && Number.isSafeInteger(Number(values.page))),
    '--page requires a symbol, search or guide and a positive page number','USAGE');
  check(!values.all || projectCheck || command==='visibility' || (command==='package' && values.preset===undefined),'Use --all or --preset with package','USAGE');
  check(command==='capture' || command==='budget' || command==='assets' || command==='optimize' || projectCheck || values.limits===undefined,'--limits requires capture, budget, assets, optimize or verify --all','USAGE');
  const packageCheck=command==='verify' && !values.all && existsSync(join(source,'packages.json'));
  check(!values.decisions || (['verify','replay','retest','explain'].includes(command) && !projectCheck && !packageCheck),
    '--decisions requires replay, verify, retest or explain on recordings','USAGE');
  check(command==='netbench' || command==='art' || (command==='assets' && values.turntable && values.against?.trim()) || values.offline || command==='explore' || command==='budget' || command==='explain' || command==='balance' || command==='timing' || command==='optimize' || command==='publish' || command==='why' || packageCheck || values.against===undefined,
    '--against requires netbench, art, assets --turntable, explore generation, diagnose --offline, budget, explain, balance, timing, why, optimize, publish or package verification','USAGE');
  for(const flag of ['max-stage-delay','max-segment-delay']) if(values[flag]!==undefined)
    check(values['replay-baseline'] && /^(0|[1-9]\d*)$/.test(values[flag]) &&
      Number(values[flag])<=2147483647,
      '--'+flag+' requires --replay-baseline and 0..2147483647 frames','USAGE');
  check(!values['replay-baseline'] || (command==='explore' && values.against),
    '--replay-baseline requires explore --against REPORT','USAGE');
  const repairInput=values['repair-input'];
  check(!repairInput || (command==='test' && values.cases),'--repair-input requires test --cases FILE','USAGE');
  const intervention=command==='explain' || repairInput;
  check(!values['by-control'] || intervention || values.minimize || searching || command==='minimize',
    '--by-control requires explore, explain, minimize, test --objective, test --minimize or test --repair-input','USAGE');
  check(intervention || !values['save-removals'],'--save-removals requires explain or test --repair-input','USAGE');
  const interventionOptions={decisions:values.decisions,budget:Number(values.trials??64),fast:values.timeline,saveRemovals:values['save-removals'],byControl:values['by-control']};
  const maxTrials=intervention?64:command==='minimize'||values.minimize?128:0;
  check(values.trials===undefined || (maxTrials && /^[1-9]\d*$/.test(values.trials) && Number(values.trials)<=maxTrials),
    'Use --trials 1..64 with explain or --repair-input, or 1..128 with minimize alone','USAGE');
  check(!values.timeline || command!=='test' || objectiveTest || repairInput || values.minimize,'Use test --timeline with --objective, --repair-input or --minimize','USAGE');
  check(values.seat===undefined || (command==='actions' && /^[0-7]$/.test(values.seat)), '--seat 0..7 requires actions','USAGE');
  const batchCheck=['verify','retest'].includes(command) && !values.all && !packageCheck && existsSync(join(source,'batch.json'));
  check(values['build-dir']===undefined || (values['build-dir'] && (['retest','verify','replay'].includes(command) ||
    (['minimize','explain'].includes(command) && values.case!==undefined)) &&
    !projectCheck && !packageCheck),'--build-dir DIR requires retest, verify, replay, minimize BATCH --case N or explain BATCH --case N','USAGE');
  check(command==='simulate' || (['validate','dev','test'].includes(command) && !values.stdio && values.cases) || (values.cases===undefined && (command==='balance' || searching || batchCheck || values.jobs===undefined)),'Use --jobs with explore, test --objective, balance, simulate, verify/retest BATCH or validate/test/dev --cases FILE','USAGE');
  check(command!=='assets' || !values.gpu || values.turntable,'Use --gpu with assets --turntable','USAGE');
  check(!strictBatch || batchCheck,'--strict requires a simulation batch','USAGE');
  if (command==='capabilities') {
    check(!values.schema || source!==undefined,'Use cw capabilities COMMAND --schema','USAGE');
    const {maxStallProbes}=await import('./lib/recovery.mjs');
    const {targets}=await import('./lib/perf-report.mjs');
    const {regionSize,views,lodPalette}=await import('./lib/capture.mjs');
    const region={size:regionSize,box:['x','y','width','height'],metrics:{extraLayers:'overdraw',lightCandidates:'light_count'}};
    const {previewLimits,growthLimits,minTimingSamples}=await import('./lib/turntable.mjs');
    const {strokeSpec,glyphSpec}=await import('./lib/strokes.mjs');
    const {presenceSpec}=await import('./lib/presence.mjs');
    const {markerSpec,markersSpec}=await import('./lib/marker.mjs');
    const {rewardStateLimit}=await import('./lib/progress.mjs');
    const capabilities={
      protocol,configuration:source===undefined?{...configSpec,schema:configSchema(optionsByCommand)}:undefined,lookup:'capabilities [COMMAND]',
      docs:(await import('./lib/docs.mjs')).docsSpec,
      validate:(await import('./lib/plan-review.mjs')).validation,
      capabilities:{usage:'[COMMAND]',schema:'capabilities COMMAND --schema',aliases:['help','--help','-h'],offline:true},
      build:{usage:'[PLAN] [--out DIR]',compile:true,record:false},
      run:{usage:'[PLAN] [--out DIR]',compile:false,record:true},
      branch:{usage:'RUN FRAME INPUT.json [--dry-run | --out DIR]',prefix:'inclusive',frameBase:1,
        minPrefix:0,tail:'absolute',dryRun:{offline:true,unit:'frames',source:'script',impulses:['text','wheel']}},
      commands:{...usage},templates:(await import('./lib/project.mjs')).templates,defaultPlan:'cw.json',predicates:assertionOps,
      plan:{version,selector:{syntax:'name[index]',base:0,arrays:'numeric'},required:['app','frames'],observe:['fields','assertions','progress','rewardLoops','temporal','placements','limits'],optional:['seed','input','env','commands','build','exe','project']},
      visual:{usage:usage.visual,velocity:{views:['object_id','velocity'],alternative:'velocity_packed',limits:['maxVelocityMismatch','minVelocityCoverage','maxReprojectedChange'],colorThreshold:16,minFrames:2,consecutive:true},outline:{view:'object_id',weakOutline:{below:[1,255],maxConnected:'nonnegative edge count',metric:'maximum absolute RGB channel difference'},edgeAgainst:['subtree',0],limits:['minEdgeGap','minEdgeGapP10','minChannelGap','minChannelGapP10'],range:[0,255]},lod:{view:'object_id',limits:['maxLodLevel','maxLodPop']},version:1,strokeCheck:strokeSpec,glyphCheck:glyphSpec,presence:presenceSpec,markerCheck:markerSpec,markers:markersSpec,offline:true,flicker:{limits:['maxShimmer','maxObjectFlicker'],minFrames:4,flickerHold:[0,15],observations:'issues[].sequence.observations'},rigidMeshes:{view:'object_id',bounds:['minWorldSize','maxWorldSize'],sizeRatio:['reference','axis','referenceAxis','min','max'],axes:'local XYZ in world units'},ink:['black','white'],scenery:{motifScales:[1,2,3,4],tiling:{minSide:24,grid:(await import('./lib/repetition.mjs')).gridScan},tilingWindows:{sizes:(await import('./lib/repetition.mjs')).tilingWindows,default:[256]},tilingPlane:{regionOnly:true,tracked:'frames[].planes[region.name]',corners:'clockwise screen pixels',size:[24,1024]},motionTiling:{minSide:24,minFrames:2},motionMotifs:{minSide:25,minFrames:2,copies:3,quarterTurns:true,reflections:true},motifs:{minSide:25,copies:3,quarterTurns:true,reflections:true},seams:{minSide:32}}},
      art:(await import('./check-art.mjs')).artSpec,
      inspect:{usage:'RUN FRAME | BATCH FRAME --case N | EARLY_EXIT_DIR FRAME',offline:true,caseBase:0},
      check:{usage:'RUN RULES.json [--strict] | BATCH RULES.json [--case N] [--strict]',offline:true,caseBase:0,groups:checkGroups,temporal:temporalOps},
      temporal:temporalOps,
      rewardLoops:{mode:['return','stay'],within:'maximum replay frames between first and last qualifying payouts',flows:'subtract cumulative counter payments',returnTo:'fixed fields',returnFields:'discover recurring states',returnBuckets:'field widths, floor(value / width)',maxStatesPerRule:rewardStateLimit},
      backend:'native-cpu',
      simulationErrors:{code:'SIMULATION_ERROR',severity:'error',optional:['missingAsset','frame','seed','log']},
      dev:{usage:'[--tcc] [--stdio | --cases FILE [--jobs N]]',maxCases:256,maxWorkers:32,platform:'linux',host:'cwhot',process:'fresh',stdio:{retest:'RUN | BATCH',jobs:'batch only'}},
      test:{objective:{usage:'[PROJECT|SEARCH.json] --objective NAME [--attempts N] [--workers N | --jobs N] [--timeline] [--diagnose] [--minimize [--trials N]] [--by-control]',defaultPlan:'explore.json',attempts:'per seed',selection:'exact name'},usage:'PLAN [--cases FILE [--jobs N] [--repair-input [--timeline] [--save-removals]]] [--diagnose] [--minimize [--timeline]] [--trials N] [--by-control]',maxCases:256,maxWorkers:32,firstFailure:'case index',comparison:'first passing case with matching checks',maxTrials:128,repairInput:{maxTrials:64,comparison:'first passing case differing only in recorded inputs'}},
      replay:{usage:'RUN [--decisions] [--build-dir DIR] | BATCH --case N [--build-dir DIR]',caseBase:0},
      retest:{usage:'RUN | BATCH [--jobs N] [--decisions] '+(!canDev?'[--build-dir DIR]':sdk?'[--build-dir DIR] [--dev [--tcc]]':'[--build-dir DIR | --dev [--tcc]]'),requires:'failed recording'},
      why:{usage:'RUN FRAME [--against OTHER_RUN] [--field NAME] [--from START]',held:{source:'script',keys:'scancodes',since:'one-based frame'},window:{inclusive:true,maxEventsPerRun:64,heldDifferences:true,firstByKind:true},offline:true,maxEvents:256,fieldHistory:{recent:8,maxRoutes:3}},
      diagnose:{firstByKind:true,usage:'RUN [--offline [--against PASSING_RUN]] | BATCH --case N --offline [--against-case M|auto]',caseBase:0,
        history:{prefix:4096,tail:64,optionalStream:'decisions.jsonl',recent:32,atEdit:256}},
      minimize:{usage:'(FAILED_RUN | BATCH --case N [--build-dir DIR]) [--trials N] [--by-control] [--timeline]',caseBase:0,maxTrials:128,timeline:{platform:'linux',maxCheckpoints:15,confirmations:2}},
      explain:{removalRoute:true,decisionReplay:true,caseBase:0,selection:['changesThroughFailure','totalChanges','index'],usage:'(FAILED_RUN --against PASSING_RUN | BATCH --case N [--against-case M|auto] [--build-dir DIR]) [--decisions] [--trials N] [--timeline] [--by-control] [--save-removals]',maxTrials:64},
      timing:{resolution:(await import('./lib/frame-timing.mjs')).resolutionSpec,stallWork:(await import('./lib/frame-timing.mjs')).stallWorkSpec,tiles:(await import('./lib/frame-timing.mjs')).tileSpec,maxRuns:(await import('./lib/frame-timing.mjs')).stallLimit,usage:'TRACE FRAME|worst|stalls [--budget-ms N] [--against AFTER_TRACE] | TRACE tiles [--against AFTER_TRACE] [--out DIR]',offline:true,defaultBudgetMs:1000/60},
      optimize:{targets,assetOwners:{path:'cases[].measurements[].assetPeak.largest',max:4,order:'bytes descending, then UTF-8 path ascending'},peakDetail:'cases[].measurements[].stalls.peak.explanation',memoryLimits:(await import('./lib/optimize.mjs')).memoryLimits,stallLimits:(await import('./lib/optimize.mjs')).stallLimits,matrix:{version:1,requiredEvidence:(await import('./lib/optimize.mjs')).matrixEvidence,usage:'MATRIX.json --matrix --against BUILD [--min-gain PERCENT]',required:['target','report'],optional:['limits','visual'],selection:'lowest worst p95 relative to target budget'},usage:'--against BUILD [--target NAME] [--limits FILE] [--visual FILE] [--min-gain PERCENT]'},
      new:{usage:'DIR [--template NAME] [--app NAME]',exploration:{file:'explore.json',names:'objectives',argv:'explore'}},
      publish:{usage:'--repo OWNER/REPO --tag vX.Y.Z [--against OTHER_PACKAGE_DIR] [--dry-run]'},
      verify:{projectFailure:{field:'firstFailure',recordings:['recording','repeat'],diagnosis:'failedRecording',mismatch:'difference'},usage:'RUN [--decisions] | BATCH [--jobs N] [--decisions] | PACKAGE_DIR [--against OTHER_PACKAGE_DIR] | --all [PROJECT] [--limits FILE] [--provenance FILE]'},
      package:{usage:'[--all | --preset NAME,...] [--validate] [--version VERSION]'},
      scan:(await import('./lib/scan.mjs')).scanSpec,
      geometry:{usage:'MODEL.glb [--scene default|N | --mesh N --primitive N] [--triangles N] [--levels N] [--partition median|boundary] [--max-bytes N] [--max-root-bytes N] [--out NEW_DIR]',
        formats:['CWG1','CWG2'],partitions:['median','boundary'],defaults:{mesh:0,primitive:0,triangles:8192,levels:4,partition:'median'},exactSizeWithoutOutput:true},
      texture:{usage:'PNG [--tile-size N] [--max-bytes N] [--out NEW_DIR]',format:'CVT1',
        tileSizes:(await import('./texture-pages.mjs')).textureSizes,defaultTileSize:128,headerOnlyWithoutOutput:true},
      assets:{materialLimits:(await import('./lib/assets.mjs')).materialLimits,instances:{setting:'mesh.expand_instances',extension:'EXT_mesh_gpu_instancing',attributes:['TRANSLATION','ROTATION','SCALE']},sceneLimits:(await import('./lib/scene-cost.mjs')).sceneLimits,optimization:(await import('./lib/pack-optimization.mjs')).packProfiles,textureLimits:(await import('./lib/texture-audit.mjs')).textureLimits,previewLimits,growthLimits,minTimingSamples,pruneUnused:{setting:'mesh.prune_unused',resources:['materials','textures','images','samplers']},animationLimits:(await import('./lib/animation-audit.mjs')).animationLimits,animationReduction:['animation.translation_error','animation.scale_error','animation.rotation_error_degrees'],skinLimits:(await import('./lib/skin-audit.mjs')).skinLimits,skinCompaction:{setting:'mesh.compact_skin',maxJoints:(await import('./lib/skin-audit.mjs')).maxSkinJoints},skinReduction:{setting:'mesh.reduce_skin',maxInfluences:4},provenance:(await import('./lib/provenance.mjs')).provenanceSpec,usage:'[--optimize] [--provenance FILE] [--turntable MODEL [--gpu gl|webgpu] [--against DIR]] [--limits FILE] [--collision MODEL [--lod N]] [--ragdoll MODEL [--parts N]]'},balance:{usage:'[--jobs N] [--traces] [--against balance.json [--strict]]',traceComparison:['first','byField'],timing:{selection:['from','through'],offsets:['early','late'],limits:['minWinRate','minWindow'],profiles:['name','from','through','weights','minWinRate','minCompletion'],maxTrials:10000},tournament:{seats:2,seatRange:[2,7],orders:'all permutations',maxGames:10000,limits:['minPairedRate','maxSeatGap','rejectDominant']},stages:{max:64,rates:['minReach','minRetention']}},
      actions:{usage:'[--seat 0..7]'},explore:{goalPredicates:assertionOps,equalsField:{tolerance:'optional nonnegative absolute error',distance:'gap beyond tolerance'},workers:{flags:['--workers','--jobs'],min:1,max:32,single:'linux-timeline',seeds:'across-seeds'},stageDelay:{flag:'--max-stage-delay',segmentFlag:'--max-segment-delay',requires:['--against','--replay-baseline','goal.sequence'],unit:'frames',code:'BASELINE_STAGE_DELAYED',stages:'completion and segment changes across retained wins'},stageProgress:{requires:['seeds','goal.sequence'],outcomes:['reached','missed'],ranking:'most missed seeds, earliest stage on ties'},objectives:{source:'objectives',selection:'exact name',flag:'--objective',maxNames:256},temporal:temporalOps,discover:{source:'controls file or live seat',fields:['frames','hold','pairs','seat'],seats:[0,7],maxPairInputs:(await import('./lib/action-inputs.mjs')).maxPairInputs,selection:'first choice per action, unique inputs'},validate:(await import('./lib/plan-review.mjs')).searchValidation,usage:'[--validate [--strict]] [--diagnose [--refine-coverage]] [--minimize [--trials N]] [--objective NAME] [--attempts N] [--jobs N | --workers N] [--against REPORT [--replay-baseline [--max-stage-delay N]]] [--timeline] [--by-control]'+(canDev?' [--dev [--tcc]]':''),maxSeeds:256,maxWorkers:32,parallelism:{seeds:'seeds',single:'sibling actions with --timeline',order:'action index'},byControl:["success","failure","nearest","partial"],comparison:{requires:'same seeded plan',fields:['lost','gained','changes','replays'],missDirections:['closer','farther','changed','observed','unobserved']},setup:'inputs before start',goalGap:{predicates:['equals','atLeast','atMost'],scope:'single-field sequence stage'},goalGaps:{ordering:'pareto',requires:'multiple fields and at least one bound',equalityOnly:'binary'},partial:{progress:['matched','unmet','remainingFrames','distanceField','distance']},generation:{placements:{dimensions:[2,3],checks:['min','max','minCount','maxCount','minSpacing','clearance','route'],route:{maxCells:(await import('./lib/placement-route.mjs')).maxRouteCells,required:['origin','size','cellSize','start'],sources:['grid','obstacles'],limit:'maxSteps',neighbors:'axis adjacent'}},fields:['coins.xz'],frame:1,minDistinct:2},goal:{predicates,reach:{region:'Room/Map/Nav',body:'Room/Hero',target:[440,40],within:50},sequence:[{all:[{field:'score',atLeast:1}],frames:1,distance:'nav.post_distance'}]},navigation:{distance:'nav.post_distance',sceneDistance:{region:'Room/Map/Nav',body:'Room/Hero',target:[440,40]},targetDimensions:[2,3],movingTargets:true,maxDestinations:4},recovery:{maxStallProbes,refinement:{maxRetries:1,requires:"diagnose"},maxDepth:64,maxBudget:10000,cycles:true,parallelPrefixes:true,requires:'coverage'}},
      stance:{usage:'RUN CONFIG',version:1,required:['feet','maxSlide'],optional:['minStances'],foot:['name','x','z'],contact:[['contact'],['clearance','plantBelow','releaseAbove']],optionalSegment:'segment',support:['supportX','supportZ','yaw'],tiltedSupport:['y','supportX','supportY','supportZ','rotation'],rotationOrder:'xyzw',height:['y','planeY','maxLift','maxPenetration']},
      netbench:(await import('./lib/netbench.mjs')).spec,
      netsearch:{usage:'PLAN [--out DIR]',version:1,operations:['add','set','xor'],maxTrials:4096,requirements:{max:16,at:'state tick',bounds:['min','max'],inclusive:true}},
      netreplay:{usage:'TRACE.jsonl [--used] [--edits FILE] [--out DIR]',format:'CWR1',branch:{format:'CWB1',fields:['tick','player','hex'],maxEdits:65536},defaultSource:'known'},
      desync:{usage:'LEFT.jsonl RIGHT.jsonl',traceVersion:1,reasons:['input','prediction','state'],gzip:true},
      drift:{usage:'RUN LEFT RIGHT [--tolerance NUMBER]',assertionOptions:['tolerance','maxMismatchFrames']},
      budget:{usage:'CAPTURE --limits FILE [--against CAPTURE] | CAPTURE --against CAPTURE [--culling [--min-gain PERCENT]]',culling:{backend:'webgpu',pixels:'exact',metric:'kept',offline:true}},
      capture:{lod:{source:'object_id',palette:lodPalette},culling:{backend:'webgpu',view:'color',blocking:true},labels:'--gpu gl|webgpu|both --labels FILE',usage:'--gpu gl|webgpu|both [--culling] [--post PATH] [--views LIST] [--light PATH] [--caster PATH] [--occluder PATH] [--at FRAMES|violations] [--limits FILE]',metrics:(await import('./lib/render-budget.mjs')).renderMetrics,views},
      visibility:{usage:usage.visibility,weakOutline:{option:'weak-gap',minimum:1,maximum:255,integer:true},sequence:{flag:'all',firstDiagnosticFrame:3,pixelDrop:{option:'max-pixel-drop',minimum:0,maximumExclusive:1,relativeTo:'previous diagnostic sample per backend'}},coverage:{option:'min-pixels',minimum:1,integer:true},comparison:{option:'min-iou',minimumExclusive:0,maximum:1,requires:['gl','webgpu'],empty:null},states:['visible','obstructed','hidden','unobserved'],hiddenLimit:(await import('./lib/visibility.mjs')).hiddenLimit,neighbors:{limit:(await import('./lib/visibility.mjs')).neighborLimit,order:'edges descending, objectId ascending'},requiredViews:['object_id'],controls:['occluder_off','light_off','shadow_off','caster_off','ssgi_off','bloom_off']},
      hotspots:{usage:usage.hotspots,requiredViews:['object_id'],anyView:Object.values(region.metrics),region},
      probe:{usage:usage.probe,origin:'top-left',region},
      simulate:{maxCases:10000,maxWorkers:32,stdio:{request:['id','cases','reset','maxFrames','dryRun'],checkpoint:'prefix'},usage:'PLAN (--cases FILE | --stdio) [--jobs N | --workers N] [--max-frames N] [--dry-run | [--strict] [--traces]]',pendingPlan:'pending.json',failurePlan:'failure.json'},
      timeline:{linux:process.platform==='linux',operations:['inspect','push','advance','pop','seek'],maxDepth:16,maxWorkers:32,simulate:'--cases FILE [--jobs N]'},
      configured:existsSync(join(workspace,'build/native/CMakeCache.txt')) || existsSync(join(workspace,projectBuild,'CMakeCache.txt'))
    };
    for(const name of ['verify','retest'])
      capabilities[name].simulation='BATCH [--jobs N] [--build-dir DIR] [--strict]';
    if(sdk) {
      const {version,commit,target}=read(join(root,'manifest.json'));
      capabilities.sdk={version,commit,target};
      if(!canDev) {
        delete capabilities.commands.dev;
        delete capabilities.dev;
      }
    }
    if(source!==undefined) {
      check(Object.hasOwn(capabilities.commands,source),'Unknown or unavailable command. Run cw capabilities.','USAGE',{subject:source});
      const accepted={...optionsByCommand[source]};
      if(!canDev) { delete accepted.dev; delete accepted.tcc; }
      const plan=planCommands.includes(source);
      if(values.schema) {
        const max=source==='capabilities'?1:usage[source].split(' ').length;
        const optional=plan || ['capabilities','netbench','package','verify'].includes(source);
        return {subject:source,schemas:commandSchemas(source,accepted,max,optional?0:max)};
      }
      return {subject:source,elapsedBudgetSpec:protocol.elapsedBudget,positionals:source==='capabilities'?'[COMMAND]':usage[source],options:accepted,configuration:accepted.config?configSpec:undefined,
        ...(plan?{defaultPlan:capabilities.defaultPlan,plan:capabilities.plan,predicates:assertionOps}:{}),
        ...(source==='new'?{templates:capabilities.templates}:{}),
        ...(source==='simulate'?{maxWorkers:capabilities.timeline.maxWorkers}:{}),
        details:capabilities[source]??{},sdk:capabilities.sdk};
    }
    return capabilities;
  }
  if (command==='netbench') {
    const {prepare,measure}=await import('./lib/netbench.mjs');
    const job=prepare(source,values);
    if(values['dry-run']) return {dryRun:true,...job.preview};
    if(!values.offline) dir=artifact(values.out);
    return measure(job,dir);
  }
  if (command==='netsearch') {
    dir=artifact(values.out);
    return (await import('./lib/netsearch.mjs')).netsearch(source,dir);
  }
  if (command==='netreplay') {
    dir=artifact(values.out);
    return (await import('./lib/desync.mjs')).netreplay(source,dir,values.used,values.edits);
  }
  if (command==='desync') return (await import('./lib/desync.mjs')).desync(source,frame);
  if (command==='art') return (await import('./check-art.mjs')).auditArt(source,values.against,values['require-new']);
  if (command==='publish') return await (await import('./lib/project.mjs')).publish(source,values);
  if (projectCheck) {
    dir=artifact(values.out);
    return await (await import('./lib/project.mjs')).verifyProject(source,dir,values.limits,values.provenance);
  }
  if (packageCheck) {
    check(!values.out,'Package verification writes no artifacts','USAGE');
    return await (await import('./lib/project.mjs')).verifyPackages(source,values.against);
  }
  if (batchCheck) {
    dir=artifact(values.out);
    return await (await import('./lib/dev.mjs')).verifyBatch(resolve(source),dir,Number(values.jobs??1),
      {retest:command==='retest',strict:values.strict,decisions:values.decisions,buildDir:values['build-dir'],module:values.dev,tcc:values.tcc});
  }
  if (command==='package') {
    dir=artifact(values.out);
    return await (await import('./lib/project.mjs')).packageProject(source,dir,values);
  }
  if (command==='new') return (await import('./lib/project.mjs')).createProject(source,values.template,values.app);
  if(command==='geometry') {
    const {packGeometry}=await import('./geometry-pages.mjs');
    const opts={}, limits={};
    if(values.partition!==undefined) {
      check(['median','boundary'].includes(values.partition),'Expected --partition median or boundary','USAGE');
      opts.partition=values.partition;
    }
    for(const key of ['mesh','primitive','triangles','levels','scene','max-bytes','max-root-bytes']) {
      const v=values[key];
      if(v===undefined) continue;
      if(key==='scene'&&v==='default') {opts.scene=true;continue;}
      check(/^\d+$/.test(v)&&Number.isSafeInteger(Number(v)),'Expected nonnegative integer --'+key,'USAGE');
      if(key==='max-bytes') limits.totalBytes=Number(v);
      else if(key==='max-root-bytes') limits.rootBytes=Number(v);
      else opts[key]=Number(v);
    }
    check(opts.scene===undefined||(opts.mesh===undefined&&opts.primitive===undefined),'Choose --scene or one primitive','USAGE');
    check(opts.levels===undefined||(opts.levels>=1&&opts.levels<=8),'Use --levels 1..8','USAGE');
    check(opts.triangles===undefined||(opts.triangles>=1&&opts.triangles<=21845),'Use --triangles 1..21845','USAGE');
    const bytes=(await import('node:fs')).readFileSync(source);
    try {
      if(!values.out||Object.keys(limits).length) {
        const plan=await packGeometry(bytes,undefined,opts);
        const violations=Object.entries(limits).filter(([key,limit])=>plan[key]>limit)
          .map(([key,limit])=>({key,value:plan[key],limit,overBytes:plan[key]-limit}));
        check(!violations.length,'Geometry pack exceeds storage budget','GEOMETRY_BUDGET',{...plan,violations});
        if(!values.out) return plan;
      }
      return await packGeometry(bytes,values.out,opts);
    } catch(e) {
      e.code??='INVALID_GEOMETRY';
      throw e;
    }
  }
  if (command==='texture') {
    const {textureSizes,texturePages}=await import('./texture-pages.mjs');
    const n=Number(values['tile-size']??128), limit=values['max-bytes'];
    check(textureSizes.includes(n) && (limit===undefined || (/^\d+$/.test(limit) && Number.isSafeInteger(Number(limit)))),
      'Expected --tile-size 32, 64, 128 or 256 and nonnegative integer --max-bytes','USAGE');
    try {
      return await texturePages(source,values.out,n,limit===undefined?undefined:Number(limit));
    } catch(e) {
      if(!e.code || e.code.startsWith('Z_')) e.code='INVALID_TEXTURE';
      throw e;
    }
  }
  if (command==='scan') {
    dir=artifact(values.out);
    return (await import('./lib/scan.mjs')).scan(source,dir,values);
  }
  if (command==='assets') {
    dir=artifact(values.out);
    const summary=await (await import('./lib/assets.mjs')).assets(source,dir,values.limits,undefined,{
      optimize:values.optimize,provenance:values.provenance,preview:values.turntable,against:values.against,gpu:values.gpu,collision:values.collision,lod:Number(values.lod??0),ragdoll:values.ragdoll,parts:Number(values.parts??32)
    });
    check(!summary.errors.length,'Packed assets failed validation','ASSET_INVALID',summary);
    check(!summary.comparison?.changedPixels,'Turntable pixels changed','VISUAL_REGRESSION',summary);
    check(!summary.violations.length,'Asset budget exceeded','ASSET_BUDGET',summary);
    return summary;
  }
  if (command==='balance') {
    dir=artifact(values.out);
    const summary=await (await import('./lib/balance.mjs')).study(source,Number(values.jobs??1),dir,values.against,values);
    check(!summary.failed,'A trial violated a gameplay assertion','ASSERTION_FAILED',summary);
    check(!summary.violations.length,'Balance limits exceeded','BALANCE_REGRESSION',summary);
    return summary;
  }
  if (searching) {
    check(!values['refine-coverage'] || (values.diagnose && !values.against),
      'Use --refine-coverage with --diagnose and without --against','USAGE');
    check(!values.validate || !(values.out!==undefined || values.minimize || values.diagnose || values['by-control'] || values['replay-baseline']),
      'Search validation writes no recordings and cannot reduce, diagnose or replay','USAGE');
    const searchOptions={
      objectiveName:values.objective,
      validate:values.validate,strict:values.strict,minimize:values.minimize,
      trials:values.trials===undefined?undefined:Number(values.trials),
      attempts:values.attempts===undefined?undefined:Number(values.attempts),
      module:values.dev,tcc:values.tcc,byControl:values['by-control'],
      replayBaseline:values['replay-baseline'],against:values.against,
      maxSegmentDelay:values['max-segment-delay']===undefined?undefined:Number(values['max-segment-delay']),
      maxStageDelay:values['max-stage-delay']===undefined?undefined:Number(values['max-stage-delay']),
      jobs:values.jobs===undefined?undefined:Number(values.jobs)
    };
    const {explore,searchVerdict,retryCoverage}=await import('./lib/explore.mjs');
    const reserve=()=>{ dir=artifact(values.out); return dir; };
    const searchPlan=objectiveTest && statSync(source,{throwIfNoEntry:false})?.isDirectory()
      ? join(source,'explore.json') : source;
    const summary=await explore(searchPlan,reserve,values.timeline,searchOptions);
    if(objectiveTest) summary.mode='objective';
    if (values.validate) return summary;
    if (values.diagnose) {
      try {
        const {reviewSearch}=await import('./lib/explain.mjs');
        summary.review=await reviewSearch(summary,dir);
      } catch (error) {
        summary.review={error:{code:error.code??'REVIEW_FAILED',message:error.message}};
      }
    }
    if(values['refine-coverage'] && summary.review?.kind==='recovery') {
      try {
        summary.review.retry=await retryCoverage(summary,searchOptions,values.timeline);
      } catch(error) {
        summary.review.retry={ok:false,code:error.code??'REVIEW_FAILED',message:error.message};
      }
    }
    return searchVerdict(summary);
  }
  if (command==='timing') {
    const {timing,compareTiming,compareTiles,tileTimings,writeTileMap}=await import('./lib/frame-timing.mjs');
    const budgetMs=Number(values['budget-ms']??1000/60);
    check(values.against===undefined||values.against.trim(),'Expected --against AFTER_TRACE','USAGE');
    try {
      if(frame==='tiles') {
        check(values['budget-ms']===undefined,'Tile scans do not support frame budgets','USAGE');
        const report=values.against?compareTiles(read(source),read(values.against)):tileTimings(read(source));
        if(values.out!==undefined) {
          check(values.out.trim(),'Expected --out DIR','USAGE');
          dir=artifact(values.out);
          const view=report.comparison??report;
          view.map=writeTileMap(view,dir);
        }
        return report;
      }
      check(values.out===undefined,'Use --out with timing TRACE tiles','USAGE');
      return values.against?compareTiming(read(source),read(values.against),frame,budgetMs):timing(read(source),frame,budgetMs);
    } catch (error) {
      if (error instanceof SyntaxError) error.code='INVALID_TRACE';
      throw error;
    }
  }
  if (command==='optimize' && values.matrix) {
    check(!values.target && !values.visual && !values.limits,'Specify target, visual and limits per matrix entry','USAGE');
    return (await import('./lib/optimize.mjs')).optimizeMatrix(source,values.against,values['min-gain']);
  }
  if (command==='optimize') return (await import('./lib/optimize.mjs')).optimize(source,values.against,values.limits,values.visual,values['min-gain'],values.target);
  if (command==='visual') return (await import('./lib/visual.mjs')).audit(resolve(source));
  if (command==='docs') return (await import('./lib/docs.mjs')).docs(source,values.page);
  if (command==='budget') return (await import('./lib/render-budget.mjs')).rebudget(resolve(source),values.limits,values.against,values.culling,values['min-gain']);
  if (command==='visibility') return (await import('./lib/visibility.mjs')).explainVisibility(resolve(source),frame,
    values['min-iou']===undefined?undefined:Number(values['min-iou']),values.all,{
      weakGap:values['weak-gap']===undefined?undefined:Number(values['weak-gap']),
      minPixels:values['min-pixels']===undefined?undefined:Number(values['min-pixels']),
      maxPixelDrop:values['max-pixel-drop']===undefined?undefined:Number(values['max-pixel-drop'].trim()||NaN)
    });
  if (command==='hotspots') return (await import('./lib/capture.mjs')).hotspots(resolve(source));
  if (command==='probe') return (await import('./lib/capture.mjs')).probe(resolve(source),+frame,+changes);
  if(['diagnose','explain'].includes(command) && (values.case!==undefined || values['against-case']!==undefined)) {
    const valid=n=>/^(0|[1-9]\d*)$/.test(n) && Number.isSafeInteger(Number(n));
    const other=values['against-case'];
    check((command==='explain' || values.offline) && !values.against && valid(values.case) &&
      (other===undefined || other==='auto' || valid(other)),
      'Use explain BATCH --case N or diagnose BATCH --case N --offline with optional --against-case M|auto','USAGE');
    const timeline=await import('./lib/timeline.mjs');
    const index=Number(values.case), against=other===undefined || other==='auto'?other:Number(other);
    if(command==='diagnose') return timeline.diagnoseSimulation(resolve(source),index,against);
    dir=artifact(values.out);
    return timeline.explainSimulation(resolve(source),index,against??'auto',values['build-dir'],dir,interventionOptions);
  }
  if (values.offline) {
    check(values.against===undefined || values.against.trim(),'Expected a comparison recording','USAGE');
    return (await import('./lib/explain.mjs')).diagnoseOffline(openEvidence(source),values.against && openEvidence(values.against));
  }
  if(command==='inspect' && existsSync(join(source,'early-exit.json'))) {
    check(values.case===undefined || /^(0|[1-9]\d*)$/.test(values.case),'Expected zero-based case index','USAGE');
    return (await import('./lib/timeline.mjs')).inspectEarlyExit(resolve(source),Number(frame),
      values.case===undefined?undefined:Number(values.case));
  }
  if(values.case!==undefined || (command==='check' && existsSync(join(source,'batch.json')))) {
    check(!values.decisions && (values.case===undefined || /^(0|[1-9]\d*)$/.test(values.case)),
      'Use --case with a zero-based simulation index and no --decisions','USAGE');
    const index=values.case===undefined?undefined:Number(values.case);
    const timeline=await import('./lib/timeline.mjs');
    if(command==='minimize') {
      dir=artifact(values.out);
      const original=join(dir,'original');
      const replay=await timeline.replaySimulation(resolve(source),index,values['build-dir'],original,{allowFailure:true});
      const reduction=await minimize(openRun(original),dir,Number(values.trials??128),values['by-control'],values.timeline);
      return {...reduction,original,simulation:replay.simulation,comparison:replay.comparison};
    }
    if(command==='replay') return timeline.replaySimulation(resolve(source),index,values['build-dir'],values.out);
    return timeline.reviewSimulation(resolve(source),{index,strict:values.strict,
      frame:command==='inspect'?Number(frame):undefined,rules:command==='check'?read(frame):undefined});
  }
  if (command==='check') {
    const summary=await checkRecording(openEvidence(source),read(frame));
    check(!values.strict || !summary.pendingTemporal,'Recording ends with unfinished checks','PENDING_TEMPORAL',summary);
    return summary;
  }
  if (command==='stance') return (await import('./lib/stance.mjs')).stance(openEvidence(source),read(frame));
  if (command==='drift') return (await import('./lib/drift.mjs')).drift(openEvidence(source),frame,changes,Number(values.tolerance??0));
  if (command==='why') {
    check(values.against===undefined || values.against.trim(),'Expected --against OTHER_RUN','USAGE');
    return (await import('./lib/explain.mjs')).why(openEvidence(source),Number(frame),values.against && openEvidence(values.against),values.field,values.from===undefined?undefined:Number(values.from));
  }
  if (command==='inspect') return await inspect(resolve(source),Number(frame));
  if (command==='dev' && values.stdio) {
    dir=artifact(values.out);
    await (await import('./lib/dev.mjs')).session(source,dir,values.tcc,configuration,elapsedLimit);
    return;
  }
  if (['validate','dev','test'].includes(command) && values.cases) {
    const {scenarios,dev,testBatch}=await import('./lib/dev.mjs');
    const batch=scenarios(source,read(values.cases),Number(values.jobs??1));
    if (command==='validate') return (await import('./lib/plan-review.mjs')).reviewPlans(batch,values.strict);
    dir=artifact(values.out);
    if (command==='test') return await testBatch(batch,dir,reviewFailure);
    return await dev(batch.plans[0],dir,batch,values.tcc);
  }
  const preview=command==='branch' && values['dry-run'];
  const original = needsPlan ? undefined : preview ? openEvidence(source) : openRun(resolve(source),values['build-dir']);
  const p = original?.plan ?? loadPlan(source);
  if (command==='validate') return (await import('./lib/plan-review.mjs')).reviewPlans({plans:[p],jobs:1},values.strict);
  if (values['build-dir']) {
    check(command!=='replay' || original.report.mode!=='module','Use verify or retest to move a module run to a native build','USAGE');
  }
  if (command==='retest') {
    dir=artifact(values.out);
    if (values.dev) return await (await import('./lib/dev.mjs')).retestModule(original,dir,values.tcc,undefined,values.decisions);
    return await retest(original,dir,{decisions:values.decisions});
  }
  if (command==='dev') {
    dir=artifact(values.out);
    return await (await import('./lib/dev.mjs')).dev(p,dir,null,values.tcc);
  }
  if (command==='capture') {
    dir=artifact(values.out);
    return await (await import('./lib/capture.mjs')).capture(p,dir,values);
  }
  if (command==='simulate') {
    check(!!values.cases!==!!values.stdio,'Choose --cases FILE or --stdio','USAGE');
    const jobs=values.jobs??'1', limit=values['max-frames'];
    check(limit===undefined||(/^\d+$/.test(limit)&&Number.isSafeInteger(Number(limit))),
      'Use a nonnegative integer --max-frames','USAGE');
    check(!values['dry-run']||(!values.out&&!values.traces&&!values.strict&&!values.stdio),
      'Simulation --dry-run cannot write output, save traces or check verdicts','USAGE');
    const {simulationWork,runSimulation,simulationSession,simulationVerdict}=await import('./lib/timeline.mjs');
    const maxFrames=limit===undefined?undefined:Number(limit);
    if(values.stdio) {
      dir=artifact(values.out);
      return simulationSession(source,dir,{elapsedLimit,configuration,jobs:Number(jobs),maxFrames,traces:values.traces,strict:values.strict});
    }
    const cases=read(values.cases);
    const work=simulationWork(p,cases,Number(jobs),maxFrames);
    if(values['dry-run']) return {dryRun:true,...work};
    dir=artifact(values.out);
    const summary=await runSimulation(p,cases,work,dir,values.traces);
    return simulationVerdict(summary,values.strict);
  }
  if (command==='timeline') {
    await (await import('./lib/timeline.mjs')).drive(p,elapsedLimit,configuration);
    return;
  }
  if (command==='explain') {
    check(values.against,'Specify --against PASSING_RUN','USAGE');
    const passing=openRun(resolve(values.against));
    dir=artifact(values.out);
    return await (await import('./lib/explain.mjs')).explain(original,passing,dir,interventionOptions);
  }
  if (command==='minimize') {
    dir=artifact(values.out);
    return await minimize(original,dir,Number(values.trials??128),values['by-control'],values.timeline);
  }
  if (command==='diagnose') {
    const {failure,comparison}=original.report;
    const at = failure?.frame ?? (comparison && !comparison.match ? comparison.frame : p.frames);
    dir = artifact(values.out);
    const cut = trimPlan(p,at);
    const reproduction = await record(cut,dir,{reference:original,prefix:at});
    check(reproduction.comparison.match,'Reproduction diverged','DIVERGED',{comparison:reproduction.comparison});
    const history = read(join(dir,'events.json'));
    return {failure,comparison,observation:reproduction.last,events:history.events.slice(-32),evicted:history.evicted,
      inputs:p.input.filter(e=>e.frame<=at).slice(-8)};
  }
  let prefix;
  if (command==='branch') {
    prefix=Number(frame);
    check(Number.isSafeInteger(prefix) && prefix>=0 && prefix<p.frames,'Expected a frame before the end of the run');
    check(!values['dry-run'] || !values.out,'Branch --dry-run cannot write output','USAGE');
    const tail=read(changes);
    try { validatePlanInput(tail); }
    catch(error) { check(false,error.message); }
    check(tail.every((v,i)=>v.frame>prefix && v.frame<=p.frames && (!i || v.frame>tail[i-1].frame)),
      'Branch events must increase strictly after the prefix and end within the run');
    if(values['dry-run']) {
      const {previewBranch}=await import('./lib/control-edits.mjs');
      return {dryRun:true,...previewBranch(p.input,prefix,tail,p.frames)};
    }
    p.input=p.input.filter(e=>e.frame<=prefix).concat(tail);
  }
  dir = artifact(values.out);
  // Review inside the build callback. Never let a secondary
  // failure hide the assertion or replace the original trace.
  async function reviewFailure(result,plans) {
    if (!values.diagnose && !values.minimize && !repairInput) return;
    const source=result.first ? join(dir,'case-'+result.first.index) : dir;
    const review=result.review={source,caseIndex:result.first?.index};
    try {
      const run=openRun(source);
      if (values.diagnose) {
        const {diagnoseOffline,sameChecks,why}=await import('./lib/explain.mjs');
        const control=plans && result.results.find(r=>r.ok && sameChecks(plans[result.first.index],plans[r.index]));
        let passing;
        if (control) {
          review.passingCase=control.index;
          passing=openEvidence(join(dir,'case-'+control.index));
        }
        review.diagnosis=await diagnoseOffline(run,passing);
        review.route=await why(run,review.diagnosis.observation.frame,passing);
      }
      if (values.minimize) {
        const reduced=artifact(join(source,'reduced'));
        review.reduction=await minimize(run,reduced,Number(values.trials??128),values['by-control'],values.timeline);
      }
      if (repairInput) {
        const {inputControl,explain}=await import('./lib/explain.mjs');
        const control=result.results.find(r=>r.ok && inputControl(plans[result.first.index],plans[r.index]));
        if (!control) review.inputRepair={skipped:'NO_INPUT_CONTROL'};
        else {
          const passing=openRun(join(dir,'case-'+control.index));
          const edited=artifact(join(source,'input-repair'));
          review.inputRepair={passingCase:control.index,...await explain(run,passing,edited,interventionOptions)};
        }
      }
    } catch (error) {
      review.error={code:error.code??'REVIEW_FAILED',message:error.message};
    }
  }
  async function execute(compilation) {
    if (command==='build') return {compilation};
    const result=await record(p,dir,{reference:original,prefix,decisions:values.decisions,allowChange:command==='verify',seat:command==='actions'?Number(values.seat??0):undefined});
    check(!result.comparison || result.comparison.match,'Trace diverged','DIVERGED',{...result,compilation});
    if (command==='test' && result.failure) await reviewFailure(result);
    check(!result.failure,'Gameplay assertion failed','ASSERTION_FAILED',{...result,compilation});
    return { ...result,compilation };
  }
  return ['build','test','verify'].includes(command) ? build(p,dir,execute) : execute();
}
try {
  const data=await main();
  if (data) {
    const result=checkElapsed({dir,configuration,...data,version,command,ok:true},elapsedLimit);
    console.log(JSON.stringify(result));
    if(!result.ok) process.exitCode=1;
  }
} catch (e) {
  const result=failure(e,{command,dir});
  if(result.category==='usage') await usageHelp(result);
  console.log(JSON.stringify(checkElapsed({configuration,...result},elapsedLimit)));
  process.exitCode=1;
}
