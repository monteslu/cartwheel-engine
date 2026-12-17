// Bounded search over input sequences. Use --timeline to reuse a single-threaded Linux simulation.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { build, executable, parsePlan, record } from './playtest.mjs';
import { recover, recoveryOptions } from './recovery.mjs';
import { further, searchGoal } from './search-goal.mjs';
import { coverageTracker } from './search-coverage.mjs';
import { snapshots } from '../state-trace.mjs';

export async function explore(config,directory,useTimeline) {
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const plan = read(config);
  // Resolve named actions once and record the concrete input so saved replays
  // remain usable without a copy of the action catalogue.
  if (plan.controls!==undefined) {
    const controls=read(resolve(dirname(config),plan.controls));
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
  const { app, actions, goal, avoid, rewards = {}, budget = 24, depth = 5, start = 1, seed = 1 } = plan;
  const integer = n => Number.isSafeInteger(n) && n > 0;
  if (!app || ![budget,depth,start].every(integer) || !Array.isArray(actions) || !actions.length ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !actions.every(a => integer(a.frames) && (!('hold' in a) || (integer(a.hold) && a.hold <= a.frames))) ||
      (avoid && (!avoid.field || !Number.isFinite(avoid.atLeast))) ||
      !Object.values(rewards).every(Number.isFinite)) throw Error('Invalid search plan');
  const objective=searchGoal(goal,start);
  const recovery=recoveryOptions(plan);
  const maxFrames=start-1+(depth+(recovery?.depth??0))*Math.max(...actions.map(a=>a.frames));
  if (!Number.isSafeInteger(maxFrames) || maxFrames>=2147483647) throw Error('Search exceeds the replay frame range');
  const limits=plan.limits??[];
  if (!Array.isArray(limits)) throw Error('Invalid limits');
  const guards=avoid?[...limits,{field:avoid.field,below:avoid.atLeast}]:limits;
  const tracker=coverageTracker({...plan,limits:guards});
  const fields = [...new Set([...tracker.fields, ...objective.fields, ...(avoid ? [avoid.field] : []), ...Object.keys(rewards)])];
  if (!fields.every(k => /^[\w.-]+$/.test(k))) throw Error('Invalid debug field');
  const out = resolve(directory);
  const path = name => resolve(out, name);
  const save = (name, value) => writeFileSync(path(name), JSON.stringify(value, null, 2) + '\n');
  const runner = fileURLToPath(new URL('../run-cart.mjs', import.meta.url));
  const target=parsePlan({
    version:1,app,project:plan.project,exe:plan.project?plan.exe:plan.exe && resolve(plan.exe),
    build:plan.project?plan.build:plan.build && resolve(plan.build),
    fields,frames:1,seed,env:plan.env,commands:plan.commands,limits:guards,
    progress:plan.progress?.map(r=>({...r,from:Math.max(start,r.from??1)}))
  },dirname(resolve(config)));
  const compilation=target.project && await build(target,out);
  const exe = executable(target);
  const time = performance.now();
  let runs = 0, ticks = 0;
  const attempts = [];
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('CW_')));
  Object.assign(env,{CW_WORKERS:'0',CW_SEED:String(seed),CW_TRACE_EVENTS:'1',
    CW_SAVE_FILE:path('trial.save'),CW_STATE_TRACE:path('trial.jsonl'),CW_TRACE_FIELDS:fields.join(' ')});
  function script(route) {
    const input = [];
    let frame = start;
    for (const index of route) {
      const { frames, hold = frames, ...event } = actions[index];
      input.push({ ...event, frame });
      if (hold < frames) input.push({ frame: frame + hold });
      frame += frames;
    }
    return { input, frames: Math.max(1, frame - 1) };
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

  let worker, reusedFrames = 0;
  const checkpoints = [{frame:0, input:[], result:{}}];
  async function branch(input, frames) {
    // Only skip a prefix if every transition that could affect it is identical.
    while (checkpoints.length>1) {
      const top=checkpoints.at(-1);
      if (top.frame<frames && isDeepStrictEqual(top.input,input.filter(e=>e.frame<=top.frame))) break;
      checkpoints.pop();
      await worker.request({op:'pop'});
    }
    const base=checkpoints.at(-1);
    reusedFrames+=base.frame;
    const result={...base.result,windows:base.result.windows?.slice()};
    await worker.request({op:'push',frame:frames,input:input.filter(e=>e.frame>base.frame)},
      ({depth,...row})=>observe(result,row));
    if (!result.quit && checkpoints.length<16) checkpoints.push({frame:frames,input:input.filter(e=>e.frame<=frames),result});
    else await worker.request({op:'pop'});
    return result;
  }
  async function play(input, frames) {
    runs++;
    ticks += frames;
    save('trial.json', input);
    if (worker) {
      try {
        const result=await branch(input,frames);
        ticks-=frames-result.last.frame;
        return result;
      }
      catch(e) { save('interrupted.json',{plan,input,frames,error:e.message}); throw e; }
    }
    rmSync(env.CW_SAVE_FILE,{force:true});
    const trace = env.CW_STATE_TRACE;
    writeFileSync(trace, '');
    const r = spawnSync(process.execPath, [runner, '--host', 'native', '--simulate', '--app', app,
      '--exe', exe, '--frames', String(frames), '--input', path('trial.json'), '--env', JSON.stringify(plan.env ?? {}),
      ...(plan.commands ? ['--start-cmds', plan.commands] : [])], { timeout: 60000,
      env });
    if (r.error || r.status !== 0) save('interrupted.json', { plan, input, frames, status: r.status,
      error: r.error?.message || r.stderr.toString().slice(-1500) });
    if (r.error) throw r.error;
    if (r.status !== 0) throw Error(r.stderr.toString().slice(-1500));
    const result = {};
    for await (const row of snapshots(trace)) observe(result,row);
    if (result.last.frame !== frames && !result.quit) throw Error('Incomplete run');
    ticks-=frames-result.last.frame;
    return result;
  }
  async function search() {
    const queue = [{ route: [], score: 0 }];
    let solution, bug, closest;
    function considerPartial(result,route) {
      if (!result.hit && !result.failure && !result.quit && further(result.partial,closest))
        closest={...result.partial,route};
    }
    while (queue.length && attempts.length < budget && (!solution || plan.sweep===true)) {
      const { route } = queue.shift();
      const children=[];
      for (let index = 0; index < actions.length && attempts.length < budget; index++) {
        const next = [...route, index];
        const { input, frames } = script(next);
        const result = await play(input, frames);
        considerPartial(result,next);
        const { last, hit, failure } = result;
        const sample=tracker.sample(next,result,frames-actions[index].frames+1);
        children.push({...sample,quit:result.quit,hit:hit?.frame,failure:failure?.frame});
        const score = Object.entries(rewards).reduce((n,[k,w]) => n + last.state[k]*w, objective.score(last.state));
        attempts.push({ route: next, frames, quit:result.quit, score, state: last.state,
          failure:failure?.frame, hit:hit?.frame, milestones:result.milestones, streak:result.streak, ...sample });
        if (failure) {
          if (!bug || failure.frame < bug.row.frame) bug = { input, row: failure };
          continue;
        }
        if (hit) {
          if (!solution || hit.frame<solution.row.frame) solution = { input, row: hit, milestones:result.milestones };
          if (plan.sweep!==true) break;
        }
        if (!result.quit && next.length < depth) queue.push({ route: next, score, stages:result.milestones?.length??0, streak:result.streak??0,
          novelty:(sample.newStates??0)+(sample.newTransitions??0) });
      }
      tracker.expanded(route,children);
      queue.sort((a,b) => b.stages-a.stages || b.streak-a.streak ||
        b.novelty-a.novelty || b.score-a.score || a.route.length-b.route.length);
    }
    let recoveryReport;
    if (recovery) {
      recoveryReport=await recover(recovery,tracker.report().stalledRoutes,actions.length,async(prefix,suffix,index)=>{
        const route=[...prefix,...suffix];
        const {input,frames}=script(route);
        const result=await play(input,frames);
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
        const test=parsePlan({...target,frames:hit.frame,input:input.filter(e=>e.frame<=hit.frame),
          assertions:objective.assertions(hit,result.milestones)},out);
        const verified=await record(test,path(name));
        runs++;
        ticks+=hit.frame;
        if (verified.failure || !isDeepStrictEqual(verified.last,hit))
          throw Error('Standalone recovery diverged at '+name);
        if (!solution || hit.frame<solution.row.frame) solution={input,row:hit,milestones:result.milestones};
        return {frames,escape:{frame:hit.frame,milestones:result.milestones,recording:name}};
      });
      for (const [i,item] of recoveryReport.routes.entries()) {
        item.plan='stall-'+i+'.json';
        save(item.plan,{...target,...script(item.prefix)});
      }
    }
    // Preserve the exact first observed signature and frame. Try deleting every
    // transition until no individual deletion works or the reduction budget runs out.
    async function reduce(name, candidate, key) {
      if (!candidate) return;
      const { row } = candidate;
      let input = candidate.input.filter(e => e.frame <= row.frame);
      let trials = 0;
      for (let i = 0; i < input.length && trials < budget; ) {
        const fewer = input.filter((_,j) => j !== i);
        const run = await play(fewer, row.frame);
        trials++;
        if (isDeepStrictEqual(run[key], row) && (key === 'failure' || (!run.failure && isDeepStrictEqual(run.milestones,candidate.milestones)))) {
          input = fewer;
          i = 0;
        } else i++;
      }
      // Confirm through the regular replay driver so the saved recording can
      // go straight to diagnose, minimize, branch or verify.
      const dir=path(name);
      mkdirSync(dir);
      const assertions=key==='hit'?objective.assertions(row,candidate.milestones):[];
      const test=parsePlan({...target,frames:row.frame,input,assertions},out);
      const confirmed=await record(test,dir);
      runs++;
      ticks+=row.frame;
      const replay={};
      for await (const frame of snapshots(resolve(dir,'trace.jsonl'))) observe(replay,frame);
      if (key==='failure' ? confirmed.failure?.frame!==row.frame ||
          confirmed.failure.field!==row.violation.field || confirmed.failure.op!==row.violation.reason
        : confirmed.failure) throw Error('Regression plan diverged for '+name);
      if (!isDeepStrictEqual(replay[key], row) || (key === 'hit' && (replay.failure || !isDeepStrictEqual(replay.milestones,candidate.milestones))))
        throw Error('Replay diverged for ' + name);
      if (test.project) {
        // This copy is meant for tests/playtests/ in the game repository.
        // The recording keeps absolute paths for immediate local diagnosis.
        const {build,exe,...portable}=test;
        save(name+'/suite-plan.json',{...portable,project:'../..'});
      }
      save(name + '.json', input);
      return { ...row, milestones:candidate.milestones, recording:name, events: input.length, trials, originalEvents: candidate.input.length };
    }
    const failure = await reduce('failure', bug, 'failure');
    const success = await reduce('replay', solution, 'hit');
    // Keep the strongest observed prefix even when an action outlasts
    // a streak. It is evidence of progress, never an overall success.
    let partial;
    if (!solution && !bug && closest) {
      const {row,milestones,streak,route}=closest;
      const input=script(route).input.filter(e=>e.frame<=row.frame);
      const assertions=objective.assertions(row,milestones);
      const next=goal.sequence[milestones.length];
      if (streak) for (const c of next.all)
        assertions.push({...c,frame:row.frame-streak+1,through:row.frame});
      const dir=path('partial');
      mkdirSync(dir);
      const confirmed=await record(parsePlan({...target,frames:row.frame,input,assertions},out),dir);
      runs++;
      ticks+=row.frame;
      const replay={};
      for await (const frame of snapshots(resolve(dir,'trace.jsonl'))) observe(replay,frame);
      if (confirmed.failure || replay.hit || !isDeepStrictEqual(replay.partial,{row,milestones,streak}))
        throw Error('Replay diverged for partial goal');
      partial={recording:'partial',frame:row.frame,milestones,streak,next};
    }
    const report = { plan, executable:exe, compilation, binary: createHash('sha256').update(readFileSync(exe)).digest('hex'),
      success, failure, partial, runs, ticks, reusedFrames, elapsedMs: performance.now() - time };
    const coverage=tracker.report();
    save('report.json', { ...report, attempts, coverage, recovery:recoveryReport });
    return { app, compilation, success, failure, partial, runs, ticks, reusedFrames, elapsedMs: report.elapsedMs,
      report:path('report.json'), attempts:attempts.length, recovery:recoveryReport?.summary, coverage:coverage && {
        states:coverage.states.length, transitions:coverage.transitions, stalledRoutes:coverage.stalledRoutes.length
      } };
  }
  try {
    if (useTimeline) {
      const { timeline } = await import('./timeline.mjs');
      worker = await timeline({app,exe,fields,seed,build:target.build,commands:plan.commands??'',
        env:plan.env,input:[],assertions:[],frames:maxFrames},{stopAtQuit:true});
      if (start>1) {
        await branch([],start-1);
        reusedFrames-=start-1;
      }
    }
    return await search();
  } finally { await worker?.close(); }
}
