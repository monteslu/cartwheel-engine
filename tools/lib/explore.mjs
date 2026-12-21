import { spellings } from './spelling.mjs';
import { pendingTemporal, temporalFields, temporalOps, temporalPrefix } from './temporal.mjs';
import { discoveredInputs } from './action-inputs.mjs';
import { debugField } from './limits.mjs';
// Bounded search over input sequences. Use --timeline to reuse single-threaded Linux simulations.
import { branchWindows } from './progress.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { build, check, compiledDigest, executable, openRun, parsePlan, record, simulationError, simulateTrial } from './playtest.mjs';
import { generationCheck } from './generation.mjs';
import { appendAction, recover, recoveryOptions, searchTemporal } from './recovery.mjs';
import { searchComparison, seedOutcome } from './search-comparison.mjs';
import { further, improves, searchGoal } from './search-goal.mjs';
import { actionCycles, coverageTracker } from './search-coverage.mjs';
import { snapshots } from '../state-trace.mjs';

// Count one confirmed route per seed. A violation or a failed required
// recovery is a different outcome, even when another route reached the goal.
function stageProgress(sequence,results,out) {
  if (!sequence) return;
  const eligible=results.filter(r=>r.status==='reached' || r.status==='missed');
  let entered=eligible.length,bottleneck;
  const stages=sequence.map(({all,frames=1},index)=>{
    const stage=index+1;
    const times=[],blocked=all.map(()=>0);
    let firstMiss,hold=0,unobserved=0;
    for (const r of eligible) {
      if (r.milestones.length>index) {
        times.push(r.milestones[index]);
        continue;
      }
      if (r.milestones.length!==index) continue;
      const {seed,frame,recording,progress}=r;
      if (!progress) unobserved++;
      else if (!progress.unmet.length) hold++;
      else for (const [i,c] of all.entries()) {
        if (progress.unmet.some(u=>u.field===c.field && Object.hasOwn(c,u.op) &&
          (u.op==='equalsField'?c.equalsField===u.expectedField && c.tolerance===u.tolerance:c[u.op]===u.expected))) blocked[i]++;
      }
      if (!firstMiss || (!firstMiss.inspect && recording))
        firstMiss={seed,frame,progress,inspect:recording?['inspect',resolve(out,'seed-'+seed,recording),String(frame)]:undefined};
    }
    times.sort((a,b)=>a-b);
    const reached=times.length,missed=entered-reached;
    const row={stage,frames,entered,reached,missed,retention:entered?reached/entered:null,
      medianFrame:reached?(times[Math.floor((reached-1)/2)]+times[Math.floor(reached/2)])/2:null,
      conditions:all.map((condition,i)=>({condition,unmet:blocked[i]})),hold,unobserved,firstMiss};
    if (missed && (!bottleneck || missed>bottleneck.missed)) bottleneck={stage,missed};
    entered=reached;
    return row;
  });
  return {eligible:eligible.length,excluded:results.length-eligible.length,stages,bottleneck};
}

function priority(a,b) {
  return b.stages-a.stages || b.streak-a.streak ||
    (a.cost===b.cost ? 0 : a.cost-b.cost) || b.novelty-a.novelty || b.score-a.score;
}

// Start with the shortest, earliest tied route. A single scan is enough:
// any branch dominating a later replacement also dominated its predecessor.
function orderRoutes(queue) {
  queue.sort((a,b)=>priority(a,b) || (a.goalGap??0)-(b.goalGap??0) || a.route.length-b.route.length);
  if (!queue[0]?.goalGaps) return;
  let best=0;
  for (let i=1;i<queue.length && !priority(queue[i],queue[0]);i++)
    if (improves(queue[i].goalGaps,queue[best].goalGaps)) best=i;
  if (best) queue.unshift(queue.splice(best,1)[0]);
}

function expandCatalogue(controls,{pairs,frames,hold}) {
  const actions=discoveredInputs(controls.actions,pairs).map(input=>({
    ...input,frames,...(hold===undefined?{}:{hold})
  }));
  check(actions.length,'No playable inputs in the selected seat catalogue');
  return actions;
}

function validateActions(target,actions,out) {
  parsePlan({...target,temporal:undefined,frames:actions.length,input:actions.map(({frames,hold,...event},i)=>({...event,frame:i+1}))},out);
}

// Turn scene destinations into the same command and field names used by
// the runtime debugger. Saved plans stay executable without the search tool.
function resolveDestinations(plan) {
  const watches=new Map();
  function path(s) {
    check(typeof s==='string' && s.length>0 && Buffer.byteLength(s)<=255 && !/[;\x00-\x1f]/.test(s),
      'Use a scene path of 1..255 bytes without semicolons or control characters');
    return JSON.stringify(s);
  }
  function resolveDistance(container) {
    const spec=container?.distance;
    if (!spec || typeof spec!=='object') return;
    check(Object.keys(spec).length===3 && ['region','body','target'].every(k=>Object.hasOwn(spec,k)),
      'Expected a navigation distance field or region, body and target');
    const {region,body,target}=spec;
    if (Array.isArray(target))
      check([2,3].includes(target.length) && target.every(n=>Number.isFinite(n) && Number.isFinite(Math.fround(n))),
        'Use two or three finite coordinates or a target node path');
    const args=[path(region),path(body),Array.isArray(target)?target.join(' '):path(target)].join(' ');
    if (!watches.has(args)) {
      check(watches.size<4,'Use up to four distinct navigation destinations');
      watches.set(args,watches.size);
    }
    container.distance='cw.nav_distance['+watches.get(args)+']';
  }
  resolveDistance(plan.navigation);
  // A watch reports -1 for an unreachable target. A radius check alone
  // would incorrectly succeed whenever a door closes or the target despawns.
  if (plan.goal?.reach!==undefined) plan.goal={sequence:[plan.goal]};
  if (Array.isArray(plan.goal?.sequence)) for (const stage of plan.goal.sequence) {
    if (stage?.reach===undefined) {
      resolveDistance(stage);
      continue;
    }
    const reach=stage.reach;
    check(reach && Number.isFinite(reach.within) && reach.within>=0 &&
      stage.distance===undefined && (stage.all===undefined || Array.isArray(stage.all)),
      'Use reach with region, body, target and nonnegative within, optional all and no separate distance');
    const {within,...destination}=reach;
    delete stage.reach;
    stage.distance=destination;
    resolveDistance(stage);
    const field=stage.distance;
    stage.all=[{field,atLeast:0},{field,atMost:within},...(stage.all??[])];
  }
  if (watches.size) {
    check(plan.commands===undefined || (typeof plan.commands==='string' && !plan.commands.includes('nav_watch')),
      'Use scene destinations or manual nav_watch commands separately');
    plan.commands=[plan.commands,...Array.from(watches,([args,i])=>'@2 nav_watch '+i+' '+args)].filter(Boolean).join(';');
  }
}

export async function explore(config,directory,useTimeline,{objectiveName,module=false,tcc=false,jobs,attempts,validate=false,strict=false,minimize=false,trials,against,replayBaseline=false,maxStageDelay,maxSegmentDelay,byControl=false,expectedBinary}={}) {
  const dev=module ? await import('./dev.mjs') : null;
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const plan = read(config);
  // Resolve before navigation watches, validation and baseline comparison.
  // Persist only the selected predicate so unrelated edits cannot affect a replay.
  if(plan.objectives!==undefined) {
    const choices=plan.objectives;
    check(choices && typeof choices==='object' && !Array.isArray(choices) && plan.goal===undefined,
      'Use either goal or an objectives object');
    const objectives=Object.keys(choices);
    check(objectives.length>0 && objectives.length<=256 &&
      objectives.every(name=>name.trim()===name && name.length>0 && name.length<=128 && !/[\x00-\x1f]/.test(name)),
      'Use 1..256 objective names of 1..128 characters without surrounding whitespace or controls');
    if(objectiveName===undefined || !Object.hasOwn(choices,objectiveName)) {
      const names=spellings(objectiveName??'',objectives);
      const suggestions=names.map(name=>({name,next:{action:'run',
        argv:['explore',resolve(config),'--objective='+name,'--validate']}}));
      check(false,'Choose an exact name with --objective','USAGE',
        {objectives,...(suggestions.length?{suggestions}:{})});
    }
    plan.goal=choices[objectiveName];
    delete plan.objectives;
  } else check(objectiveName===undefined,'--objective requires a plan with objectives','USAGE');
  if (attempts!==undefined) plan.budget=attempts;
  const {seeds}=plan;
  if (seeds!==undefined) {
    check(plan.seed===undefined && Array.isArray(seeds) && seeds.length>0 && seeds.length<=256 &&
      new Set(seeds).size===seeds.length && seeds.every(n=>Number.isInteger(n) && n>=0 && n<=0xffffffff),
      'Use 1..256 unique unsigned 32-bit seeds instead of seed');
  }
  check(jobs===undefined || (Number.isInteger(jobs) && jobs>=1 && jobs<=32),
    'Use --jobs or --workers with a count from 1 to 32','USAGE');
  // One world shares checkpoints between sibling inputs. Seed batches
  // spend the worker budget across worlds and only checkpoint on request.
  if (!seeds && jobs!==undefined) useTimeline=true;
  // Resolve named actions once and record the concrete input so saved replays
  // remain usable without a copy of the action catalogue.
  if (plan.discover!==undefined) {
    const spec=plan.discover;
    check(plan.actions===undefined && spec?.frames!==undefined &&
      (spec.seat===undefined || (plan.controls===undefined && Number.isInteger(spec.seat) && spec.seat>=0 && spec.seat<=7)) &&
      (spec.pairs===undefined || typeof spec.pairs==='boolean') &&
      Object.keys(spec).every(k=>['frames','hold','pairs','seat'].includes(k)),
      'Use discover instead of actions with frames, optional hold, boolean pairs and either a live seat 0..7 or a controls file');
  }
  if (plan.controls!==undefined) {
    const controls=read(resolve(dirname(config),plan.controls));
    check(Array.isArray(controls?.actions),'Expected an action catalogue from cw actions');
    if (plan.discover) {
      plan.actions=expandCatalogue(controls,plan.discover);
      delete plan.discover;
    }
    check(Array.isArray(plan.actions),'Expected actions or discover');
    plan.actions=plan.actions.map(a=>{
      if (a.action===undefined) return a;
      if (Object.keys(a).some(k=>!['action','frames','hold','binding'].includes(k)))
        throw Error('Named actions cannot also specify raw inputs');
      const action=controls.actions.find(entry=>entry.name===a.action);
      const choice=action?.choices.find(c=>a.binding===undefined || a.binding===c.binding);
      if (!choice) throw Error('No usable binding for '+a.action);
      return {...choice.input,frames:a.frames,...(a.hold===undefined?{}:{hold:a.hold})};
    });
  }
  if (plan.actions?.some(a=>a.action!==undefined || a.binding!==undefined))
    throw Error('Named actions require controls from cw actions');
  if (plan.sweep!==undefined && typeof plan.sweep!=='boolean') throw Error('Expected boolean sweep');
  resolveDestinations(plan);
  const { app, goal, avoid, rewards = {}, budget = 24, depth = 5, start = 1, seed = 1 } = plan;
  // Live controls depend on the build and seed. Check their common duration
  // offline and validate the actual inputs once the game has supplied them.
  const actions=plan.discover?[plan.discover]:plan.actions;
  const integer = n => Number.isSafeInteger(n) && n > 0;
  if (!app || ![budget,depth,start].every(integer) || !Array.isArray(actions) || !actions.length ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !actions.every(a => integer(a.frames) && (!('hold' in a) || (integer(a.hold) && a.hold <= a.frames))) ||
      (avoid && (!avoid.field || !Number.isFinite(avoid.atLeast))) ||
      !Object.values(rewards).every(Number.isFinite)) throw Error('Invalid search plan');
  const navigation=plan.navigation;
  if (navigation!==undefined && (typeof navigation?.distance!=='string' ||
      Object.keys(navigation).length!==1))
    throw Error('Expected navigation with a distance field');
  const objective=searchGoal(goal,start,navigation);
  const recovery=recoveryOptions(plan);
  const maxFrames=start-1+(depth+(recovery?.depth??0))*Math.max(...actions.map(a=>a.frames));
  if (!Number.isSafeInteger(maxFrames) || maxFrames>=2147483647) throw Error('Search exceeds the replay frame range');
  const limits=plan.limits??[];
  if (!Array.isArray(limits)) throw Error('Invalid limits');
  const guards=avoid?[...limits,{field:avoid.field,below:avoid.atLeast}]:limits;
  // Validate before applying the search start so an invalid from cannot be masked.
  temporalFields(plan.temporal,maxFrames);
  const temporal=searchTemporal(plan);
  check(!temporal?.some(r=>r.from>maxFrames),'Temporal rule starts after the search horizon');
  const projection=coverageTracker({...plan,temporal,limits:guards},maxFrames);
  const fields = [...new Set([...projection.fields, ...objective.fields,
    ...(navigation?[navigation.distance]:[]), ...(avoid ? [avoid.field] : []), ...Object.keys(rewards)])];
  if (!fields.every(debugField)) throw Error('Invalid debug field');
  const base=dirname(resolve(config));
  const target=parsePlan({
    version:1,app,project:plan.project,exe:plan.project?plan.exe:plan.exe && resolve(plan.exe),
    build:plan.project?plan.build:plan.build && resolve(plan.build),
    fields,frames:1,seed,env:plan.env,commands:plan.commands,limits:guards,
    rewardLoops:plan.rewardLoops?.map(r=>({...r,from:Math.max(start,r.from??1)})),
    progress:plan.progress?.map(r=>({...r,from:Math.max(start,r.from??1)}))
  },base);
  if (plan.setup!==undefined) {
    check(Array.isArray(plan.setup) && start>1 && plan.setup.every(e=>e?.frame<start),'Use setup inputs before the first search action');
    parsePlan({...target,input:plan.setup,frames:start-1},base);
  }
  check(against===undefined || seeds,'Use --against with a seeded search','USAGE');
  const baseline=against===undefined ? undefined : read(against);
  if(temporal) target.temporal=temporal;
  const generation=generationCheck(plan,target,against,baseline);
  check(!replayBaseline || against,'Baseline replay requires --against','USAGE');
  for(const delay of [maxStageDelay,maxSegmentDelay]) check(delay===undefined || (replayBaseline && goal.sequence && Number.isSafeInteger(delay) &&
    delay>=0 && delay<=2147483647),'Stage delay needs baseline replay of an ordered goal','USAGE');
  const study=await searchComparison(plan,against,baseline,objective,replayBaseline,maxStageDelay,maxSegmentDelay);
  // Validate every candidate up front, including actions the budget may never reach.
  if (!plan.discover) validateActions(target,actions,base);
  if (validate) return {objective:objectiveName,...(await import('./plan-review.mjs')).reviewSearchPlan(plan,fields,jobs,strict)};
  // The CLI reserves the output only after static checks. Direct callers
  // may already own a directory, including a recovery run inside a search.
  const out=resolve(typeof directory==='function'?directory():directory);
  async function launch(compilation) {
    const files=dev?.moduleFiles(target,tcc);
    const exe=files?.host??executable(target);
    const digest=()=>dev ? dev.moduleFiles(target,tcc).binary : compiledDigest(exe,true).toString('hex');
    const binary=files?.binary??digest();
    check(expectedBinary===undefined || binary===expectedBinary,'Build changed before coverage retry','BINARY_CHANGED');
    function checkBuild() {
      check(digest()===binary,'Build changed during search','BINARY_CHANGED');
    }
    const context={objectiveName,files,exe,binary,checkBuild,module,tcc,compilation,objective,recovery,maxFrames,fields,useTimeline,byControl,minimize,trials};
    if (!seeds) return runSearch(plan,target,out,{...context,lanes:Math.min(jobs??1,budget)});
    // All workers share one build lock and identity, never a simulation or tracker.
    const began=performance.now(), results=new Array(seeds.length);
    const workers=Math.min(jobs??1,seeds.length);
    let cursor=0,error;
    async function next() {
      while (!error && cursor<seeds.length) {
        const index=cursor++, seed=seeds[index];
        const dir=resolve(out,'seed-'+seed);
        try {
          mkdirSync(dir);
          const layout=await generation?.observe(dir,seed,index,context);
          const {seeds:_,generation:spec,...single}=plan;
          const r=await runSearch({...single,seed},{...target,seed},dir,context);
          const {status,point}=seedOutcome(r);
          const baselineReplay=await study?.replay?.(index,{...target,seed},dir,context);
          results[index]={seed,status,layout,discovery:r.discovery,report:r.report,attempts:r.attempts,
            runs:r.runs+(generation?2:0)+(baselineReplay?1:0),
            ticks:r.ticks+2*(generation?.frame??0)+(baselineReplay?.frames??0),baselineReplay,
            frame:point?.frame,recording:point?.recording,progress:r.partial?.progress,
            milestones:goal.sequence && (status==='reached' || status==='missed') ? point?.milestones??[] : undefined};
        } catch(e) { error??=e; }
      }
    }
    await Promise.all(Array.from({length:workers},next));
    if (error) throw error;
    checkBuild();
    const totals={reached:0,missed:0,violation:0,recoveryFailed:0,attempts:0,runs:0,ticks:0};
    for (const r of results) {
      totals[r.status]++;
      for (const key of ['attempts','runs','ticks']) totals[key]+=r[key];
    }
    const summary={objective:objectiveName,app,binary,compilation,workers,count:results.length,...totals,
      stageProgress:stageProgress(goal.sequence,results,out),
      generation:generation?.summarize(results),
      comparison:await study?.compare(results,out,binary),
      firstFailure:results.find(r=>r.status!=='reached'),elapsedMs:performance.now()-began,report:resolve(out,'report.json')};
    writeFileSync(summary.report,JSON.stringify({...summary,plan,results},null,2)+'\n');
    return summary;
  }
  if (dev) return dev.buildModule(target,out,tcc,launch);
  return target.project ? build(target,out,launch) : launch();
}

async function runSearch(plan,target,out,context) {
  const {files,exe,binary,checkBuild,module,tcc,compilation,objective,recovery,maxFrames,fields,useTimeline,byControl}=context;
  const {app,goal,navigation,rewards={},budget=24,depth=5,start=1,seed=1}=plan;
  const capture=(plan,dir)=>record(plan,dir,{module,tcc});
  const time=performance.now();
  const path=name=>resolve(out,name);
  const save=(name,value)=>writeFileSync(path(name),JSON.stringify(value,null,2)+'\n');
  let runs=0,ticks=0;
  const setup=plan.setup??[];
  let actions=plan.actions, discovery;
  if (plan.discover) {
    const seat=plan.discover.seat??0, frames=Math.max(1,start-1);
    const dir=path('controls');
    mkdirSync(dir);
    const probe=parsePlan({...target,temporal:undefined,input:setup,frames},out);
    const recorded=await record(probe,dir,{module,tcc,seat});
    checkBuild();
    actions=expandCatalogue(recorded.controls,plan.discover);
    validateActions(target,actions,out);
    discovery={seat,frames,count:actions.length,catalogue:'controls/actions.json'};
    runs++;
    ticks+=frames;
  }
  const tracker=coverageTracker({...plan,actions,limits:target.limits,temporal:target.temporal},maxFrames);
  function prefixPlan(frames) {
    return {...target,frames,temporal:temporalPrefix(target,frames)};
  }
  const attempts=[];
  function script(route) {
    const input = setup.slice();
    let frame = start;
    for (const index of route) frame=appendAction(input,frame,actions[index]);
    return { input, frames: Math.max(1, frame - 1) };
  }
  function routePlan(route) {
    const {frames,input}=script(route);
    return {...prefixPlan(frames),input};
  }
  function observe(result, row) {
    for (const k of fields) if (!Number.isFinite(row.state[k])) throw Error('Expected scalar ' + k);
    if (row.quit && row.frame<start)
      throw Object.assign(Error('Game quit before search start at frame '+row.frame),{code:'EARLY_EXIT'});
    if (row.quit) result.quit=row.frame;
    tracker.observe(result,row);
    result.last=row;
    if (!result.hit) objective.observe(result,row);
  }

  const pool=[];
  let reusedFrames = 0, discarded = 0;
  async function branch({worker,checkpoints}, input, frames, splits=[]) {
    // Only skip a prefix if every transition that could affect it is identical.
    while (checkpoints.length>1) {
      const top=checkpoints.at(-1);
      if (top.frame<frames && isDeepStrictEqual(top.input,input.filter(e=>e.frame<=top.frame))) break;
      checkpoints.pop();
      await worker.request({op:'pop'});
    }
    const base=checkpoints.at(-1);
    // Count only the work skipped at entry. Intermediate checkpoints
    // saved during this trial may benefit subsequent trials.
    reusedFrames+=base.frame;
    let prior=base;
    for(const end of [...splits,frames]) {
      if(end<=prior.frame || (end<frames && checkpoints.length>=16)) continue;
      const result={...prior.result,windows:prior.result.windows && branchWindows(prior.result.windows)};
      const events=input.filter(e=>e.frame<=end);
      await worker.request({op:'push',frame:end,input:events.filter(e=>e.frame>prior.frame)},
        ({depth,...row})=>observe(result,row));
      prior={frame:end,input:events,result};
      if (!result.quit && checkpoints.length<16) checkpoints.push(prior);
      else await worker.request({op:'pop'});
      if(result.quit) break;
    }
    return prior.result;
  }
  async function play(input, frames, lane=0, splits) {
    runs++;
    ticks += frames;
    if (pool.length) {
      if (!lane) save('trial.json',input);
      try {
        const result=await branch(pool[lane],input,frames,splits);
        ticks-=frames-result.last.frame;
        return result;
      }
      catch(e) { save(lane?'interrupted-'+lane+'.json':'interrupted.json',{plan,input,frames,error:e.message}); throw e; }
    }
    save('trial.json', input);
    const trace=path('trial.jsonl');
    checkBuild();
    const r=await simulateTrial({...target,input,frames},out,exe,files);
    const diagnostic=simulationError(r.stderr);
    if (diagnostic || r.error || r.status!==0) {
      const error=diagnostic || r.stderr?.slice(-1500) || r.error?.message || 'Simulation failed';
      save('interrupted.json',{plan,input,frames,status:r.status,error});
      check(false,error,diagnostic?'SIMULATION_ERROR':'RUN_FAILED',{frames});
    }
    const result = {};
    for await (const row of snapshots(trace)) observe(result,row);
    if (result.last.frame !== frames && !result.quit) throw Error('Incomplete run');
    ticks-=frames-result.last.frame;
    return result;
  }
  // Observe each trajectory independently. Only the ordered consumer below
  // commits coverage, ranks routes or decides which hit terminates search.
  async function* siblings(route) {
    const width=pool.length || 1;
    const end=Math.min(actions.length,budget-attempts.length);
    for (let base=0;base<end;base+=width) {
      const batch=await Promise.allSettled(Array.from({length:Math.min(width,end-base)},async(_,lane)=>{
        const index=base+lane, next=[...route,index];
        const {input,frames}=script(next);
        // A worker that will see another sibling can reuse the parent.
        const splits=index+width<end?[frames-actions[index].frames]:[];
        return {index,next,input,frames,result:await play(input,frames,lane,splits)};
      }));
      const failed=batch.find(item=>item.status==='rejected');
      if (failed) throw failed.reason;
      discarded+=batch.length;
      for (const {value} of batch) {
        discarded--;
        yield value;
      }
    }
  }
  async function search(compilation) {
    const queue = [{ route: [], score: 0 }];
    let solution, bug, closest, best;
    function considerPartial(result,route) {
      if (result.hit || result.failure || result.quit) return;
      const point=result.nearest;
      if (point && (!best || point.distance<best.distance ||
          (point.distance===best.distance && point.row.frame<best.row.frame)))
        best={...point,route};
      if (further(result.partial,closest))
        closest={...result.partial,route};
    }
    while (queue.length && attempts.length < budget && (!solution || plan.sweep===true)) {
      const { route } = queue.shift();
      const children=[];
      for await (const {index,next,input,frames,result} of siblings(route)) {
        considerPartial(result,next);
        const { last, hit, failure } = result;
        const sample=tracker.sample(next,result,frames-actions[index].frames+1);
        children.push({...sample,quit:result.quit,hit:hit?.frame,failure:failure?.frame});
        const score = Object.entries(rewards).reduce((n,[k,w]) => n + last.state[k]*w, objective.score(last.state));
        // Negative distances mark missing paths. Keep these candidates in
        // the queue because future inputs may open a door or move a platform.
        const stages=result.milestones?.length??0;
        // Continue from the actual branch end. The best earlier frame
        // may have been followed by a reset or an overshoot.
        const goalGap=objective.gap?.(stages,last.state);
        const goalGaps=objective.gaps?.(stages,last.state);
        const distanceField=objective.distanceField?.(stages)??navigation?.distance;
        const distance=distanceField ? last.state[distanceField] : undefined;
        const cost=distance<0 ? Infinity : distance??0;
        attempts.push({ route: next, distanceField, distance, goalGap, goalGaps, frames, quit:result.quit, score, state: last.state,
          failure:failure?.frame, hit:hit?.frame, milestones:result.milestones, streak:result.streak, ...sample });
        if (failure) {
          if (!bug || failure.frame < bug.row.frame) bug = { input, row: failure };
          continue;
        }
        if (hit) {
          if (!solution || hit.frame<solution.row.frame) solution = { input, row: hit, milestones:result.milestones };
          if (plan.sweep!==true) break;
        }
        if (!result.quit && next.length < depth) queue.push({ route: next, cost, score, stages, goalGap, goalGaps, streak:result.streak??0,
          novelty:(sample.newStates??0)+(sample.newTransitions??0) });
      }
      tracker.expanded(route,children);
      orderRoutes(queue);
    }
    const cycles=plan.coverage && actionCycles(attempts,plan.coverage,actions.length);
    let recoveryReport,recoveryWork;
    if (recovery) {
      const prefixes=tracker.report().stalledRoutes.slice();
      const cycleByPrefix=new Map();
      if (recovery.cycles) {
        const known=new Set(prefixes.map(route=>route.join(',')));
        for (const [index,group] of cycles.entries()) for (const {prefix} of group) {
          cycleByPrefix.set(prefix.join(','),index);
          if (!known.has(prefix.join(','))) prefixes.push(prefix);
        }
      }
      const beforeTicks=ticks,beforeReuse=reusedFrames;
      let verificationFrames=0;
      const workers=Math.min(pool.length||1,prefixes.length,recovery.budget);
      async function probe(prefix,suffix,index,lane,retain) {
        const route=[...prefix,...suffix];
        const {input,frames}=script(route);
        // Consecutive continuations often share all but their last action.
        // Keep earlier boundaries too, so a carry can reuse a shorter path.
        const splits=[];
        if(pool.length && retain && actions.length>1) {
          let frame=frames;
          for(let i=suffix.length-1;i>=0;i--) splits.push(frame-=actions[suffix[i]].frames);
          splits.reverse();
        }
        return {input,frames,route,result:await play(input,frames,lane,splits)};
      }
      async function commit({input,frames,route,result},index) {
        tracker.sample(route,result,frames-actions[route.at(-1)].frames+1);
        considerPartial(result,route);
        const {hit,failure}=result;
        if (failure) {
          if (!bug || failure.frame<bug.row.frame) bug={input,row:failure};
          return {frames,quit:result.quit,violation:failure.frame};
        }
        if (!hit) return {frames,quit:result.quit};
        // Keep this exact prefix even if the global minimizer can remove it.
        const name='escape-'+index;
        mkdirSync(path(name));
        const test=parsePlan({...prefixPlan(hit.frame),input:input.filter(e=>e.frame<=hit.frame),
          assertions:objective.assertions(hit,result.milestones)},out);
        const verified=await capture(test,path(name));
        runs++;
        ticks+=hit.frame;
        verificationFrames+=hit.frame;
        if (verified.failure || !isDeepStrictEqual(verified.last,hit))
          throw Error('Recovery replay diverged at '+name);
        if (!solution || hit.frame<solution.row.frame) solution={input,row:hit,milestones:result.milestones};
        return {frames,escape:{frame:hit.frame,milestones:result.milestones,recording:name}};
      }
      recoveryReport=await recover(recovery,prefixes,actions.length,probe,{workers:workers||1,commit});
      const trialFrames=ticks-beforeTicks-verificationFrames,savedFrames=reusedFrames-beforeReuse;
      recoveryWork={workers,trialFrames,savedFrames,
        executedFrames:trialFrames-savedFrames,verificationFrames};
      for (const [i,item] of recoveryReport.routes.entries()) {
        if (recovery.cycles) item.cycle=cycleByPrefix.get(item.prefix.join(','));
        item.plan='stall-'+i+'.json';
        save(item.plan,routePlan(item.prefix));
        if (item.nextSuffix) {
          item.nextPlan='continue-'+i+'.json';
          save(item.nextPlan,routePlan([...item.prefix,...item.nextSuffix]));
        }
      }
    }
    // Preserve the exact first observed signature and frame. Try deleting every
    // transition until no individual deletion works or the reduction budget runs out.
    async function simplify(original,frame,matches) {
      let input=original.filter(e=>e.frame<=frame);
      let trials=0;
      async function preserves(fewer) {
        const run=await play(fewer,frame);
        trials++;
        return matches(run);
      }
      // Search often repeats the same held input for several actions.
      // Try dropping duplicates together, but verify even seemingly
      // redundant events (a wheel delta, for example, can be a pulse).
      const compact=input.filter((event,i)=>i<=setup.length ||
        !isDeepStrictEqual(event,{...input[i-1],frame:event.frame}));
      if (compact.length+1<input.length && await preserves(compact)) input=compact;
      const {reduceInputs}=await import('./control-edits.mjs');
      const reduced=await reduceInputs(input,setup.length,preserves,()=>trials<(context.trials??budget),byControl);
      const controls=byControl?{complete:reduced.complete,removed:reduced.removedControls}:undefined;
      return {input:reduced.input,...(context.minimize?{complete:reduced.complete}:{}),events:reduced.input.length,trials,controls,originalEvents:original.length};
    }
    async function reduce(name,candidate,key) {
      if (!candidate) return;
      const {row}=candidate;
      const {input,...stats}=await simplify(candidate.input,row.frame,run=>
        isDeepStrictEqual(run[key],row) && (key==='failure' ||
          (!run.failure && isDeepStrictEqual(run.milestones,candidate.milestones))));
      // Confirm through the regular replay driver so the saved recording can
      // go straight to diagnose, minimize, branch or verify.
      const dir=path(name);
      mkdirSync(dir);
      const assertions=key==='hit'?objective.assertions(row,candidate.milestones):[];
      const test=parsePlan({...prefixPlan(row.frame),input,assertions},out);
      const confirmed=await capture(test,dir);
      runs++;
      ticks+=row.frame;
      const replay={};
      for await (const frame of snapshots(resolve(dir,'trace.jsonl'))) observe(replay,frame);
      if (key==='failure' ? confirmed.failure?.frame!==row.frame ||
          confirmed.failure.field!==row.violation.field || confirmed.failure.op!==row.violation.reason
        : confirmed.failure) throw Error('Regression plan diverged for '+name);
      if (!isDeepStrictEqual(replay[key], row) || (key === 'hit' && (replay.failure || !isDeepStrictEqual(replay.milestones,candidate.milestones))))
        throw Error('Replay diverged for ' + name);
      // Future deadlines are removed from a short recording. A
      // sequence earlier in the rule list can therefore shift its index.
      let recordedRule;
      if(key==='failure' && Object.hasOwn(temporalOps,row.violation.op)) {
        const {reason,rule,...detail}=row.violation;
        const index=temporalPrefix(target,row.frame).indexOf(target.temporal[rule]);
        if(index<0 || !isDeepStrictEqual(confirmed.failure,{...detail,rule:index}))
          throw Error('Temporal replay diverged for '+name);
        if(index!==rule) recordedRule=index;
      }
      if (test.project) {
        // This copy is meant for tests/playtests/ in the game repository.
        // The recording keeps absolute paths for immediate local diagnosis.
        const {build,exe,...portable}=test;
        save(name+'/suite-plan.json',{...portable,project:'../..'});
      }
      save(name + '.json', input);
      return { ...row, recordedRule, pendingTemporal:key==='hit'?pendingTemporal(target,replay.windows,row.frame):undefined,
        milestones:candidate.milestones, recording:name, ...stats };
    }
    const failure = await reduce('failure', bug, 'failure');
    const success = await reduce('replay', solution, 'hit');
    // Keep the strongest observed prefix even when an action outlasts
    // a streak. It is evidence of progress, never an overall success.
    // A near miss can improve, regress, or quit under a smaller input.
    // Require the entire best observation, including its first frame.
    async function missInputs(key,point,route) {
      const frame=point.row.frame;
      const original=script(route).input.filter(e=>e.frame<=frame);
      if(!byControl && !context.minimize) return {input:original};
      return simplify(original,frame,run=>!run.hit && !run.failure && !run.quit &&
        isDeepStrictEqual(run[key],point));
    }
    let nearest, partial;
    if (!solution && !bug && best) {
      const {row,distance,value,target:threshold,route}=best;
      const {frame}=row;
      const point={row,distance,value,target:threshold};
      const {input,...stats}=await missInputs('nearest',point,route);
      const assertions=[{field:goal.field,equals:value,frame}];
      if(goal.equalsField) assertions.push({field:goal.equalsField,equals:threshold,frame});
      const dir=path('nearest');
      mkdirSync(dir);
      const confirmed=await capture(parsePlan({...prefixPlan(frame),input,assertions},out),dir);
      runs++;
      ticks+=frame;
      const replay={};
      for await (const snapshot of snapshots(resolve(dir,'trace.jsonl'))) observe(replay,snapshot);
      if (confirmed.failure || replay.hit || replay.quit || replay.failure || !isDeepStrictEqual(replay.nearest,point))
        throw Error('Replay diverged for nearest observed value');
      nearest={recording:'nearest',frame,...objective.nearestDetail(point),...stats};
    }
    if (!solution && !bug && closest) {
      const {route,...point}=closest;
      const {row,milestones,streak}=point;
      const progress=objective.describe(point);
      const {input,...stats}=await missInputs('partial',point,route);
      const assertions=objective.assertions(row,milestones);
      const next=goal.sequence[milestones.length];
      if (streak) for (const c of next.all)
        assertions.push({...c,frame:row.frame-streak+1,through:row.frame});
      // Pin the observed values, including a distance reached between
      // action boundaries. Never assert the requested goal on a miss.
      const observed=new Set(streak?[]:next.all.map(c=>c.field));
      for(const c of next.all) if(c.equalsField) {
        observed.add(c.field);
        observed.add(c.equalsField);
      }
      if (progress.distanceField) observed.add(progress.distanceField);
      for (const field of observed) assertions.push({field,equals:row.state[field],frame:row.frame});
      const dir=path('partial');
      mkdirSync(dir);
      const confirmed=await capture(parsePlan({...prefixPlan(row.frame),input,assertions},out),dir);
      runs++;
      ticks+=row.frame;
      const replay={};
      for await (const frame of snapshots(resolve(dir,'trace.jsonl'))) observe(replay,frame);
      if (confirmed.failure || replay.hit || replay.quit || replay.failure || !isDeepStrictEqual(replay.partial,point))
        throw Error('Replay diverged for partial goal');
      partial={recording:'partial',frame:row.frame,milestones,streak,next,progress,...stats};
    }
    checkBuild();
    const mode=module?{mode:'module',compiler:tcc?'tcc':undefined}:{};
    const parallel=pool.length>1 ? {workers:pool.length,discarded} : {};
    const report = { objective:context.objectiveName, plan, discovery, resolvedActions:discovery?actions:undefined, executable:exe, compilation, binary, ...mode, ...parallel,
      success, failure, partial, nearest, runs, ticks, reusedFrames, elapsedMs: performance.now() - time };
    const coverage=tracker.report();
    if (coverage) coverage.cycles=cycles;
    save('report.json', { ...report, attempts, coverage, recoveryWork, recovery:recoveryReport });
    return { objective:context.objectiveName, app, discovery, compilation, ...mode, ...parallel, success, failure, partial, nearest, runs, ticks, reusedFrames, elapsedMs: report.elapsedMs,
      report:path('report.json'), attempts:attempts.length, recoveryWork, recovery:recoveryReport?.summary, coverage:coverage && {
        states:coverage.states.length, transitions:coverage.transitions, cycles:cycles.length, stalledRoutes:coverage.stalledRoutes.length
      } };
  }
  try {
    if (useTimeline) {
      const { timeline } = await import('./timeline.mjs');
      const launched=await Promise.allSettled(Array.from({length:Math.min(context.lanes??1,actions.length)},async(_,i)=>{
        const worker=await timeline({app,exe,fields,seed,build:target.build,commands:plan.commands??'',
          env:plan.env,input:[],assertions:[],frames:maxFrames},{stopAtQuit:true,files});
        pool[i]={worker,checkpoints:[{frame:0,input:[],result:{}}]};
        if (start>1) await branch(pool[i],setup,start-1);
      }));
      const failed=launched.find(item=>item.status==='rejected');
      if (failed) throw failed.reason;
      reusedFrames-=pool.length*(start-1);
    }
    return await search(compilation);
  } finally { await Promise.all(pool.map(({worker})=>worker.close())); }
}

export function searchVerdict(summary) {
  if (summary.count!==undefined) {
    check(summary.generation?.passed!==false,'Generated layouts failed validation','GENERATION_FAILED',summary);
    check(!summary.comparison?.replays?.firstLoss,'A previous winning route failed on the current build','BASELINE_ROUTE_LOST',summary);
    check(!summary.comparison?.replays?.timing?.firstDelay,'A stage exceeded its delay budget','BASELINE_STAGE_DELAYED',summary);
    check(!summary.firstFailure,'One or more seeds failed exploration','SEED_SEARCH_FAILED',summary);
    return summary;
  }
  check(!summary.failure,'Search found a violation','LIMIT_VIOLATION',summary);
  if (summary.recovery?.required) {
    check(!summary.recovery.exhausted,'No safe recovery within the action depth','RECOVERY_EXHAUSTED',summary);
    check(!summary.recovery.incomplete,'Recovery budget ran out','RECOVERY_INCOMPLETE',summary);
  }
  check(summary.success,'Goal not reached','GOAL_NOT_REACHED',summary);
  return summary;
}

// Keep the first result and its evidence intact. Use the top-level plan
// so a diagnosis of one seed still repeats the entire original seed set.
export async function retryCoverage(summary,options,useTimeline) {
  const {source,stall}=summary.review;
  if(!stall.refinements.length) return {skipped:'no-separating-width'};
  const {plan,binary}=JSON.parse(readFileSync(summary.report,'utf8'));
  const original=openRun(source);
  check(original.report.binary===binary,'Stall recording build differs from search','BINARY_CHANGED');
  // Named bindings and scene destinations have already been resolved.
  // Live discovery stays live for every seed.
  delete plan.controls;
  for(const key of ['project','exe','build']) if(plan[key]!==undefined) plan[key]=original.plan[key];
  for(const {field,proposed} of stall.refinements) plan.coverage[field]=proposed;
  const config=resolve(source,'refined.json'),dir=resolve(source,'retry');
  writeFileSync(config,JSON.stringify(plan,null,2)+'\n');
  mkdirSync(dir);
  const result=await explore(config,dir,useTimeline,{...options,objectiveName:undefined,expectedBinary:binary});
  try {
    searchVerdict(result);
    return {ok:true,config,...result};
  } catch(error) {
    return {ok:false,config,code:error.code,message:error.message,...result};
  }
}
