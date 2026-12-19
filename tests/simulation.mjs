// Device-free engine and agent checks, using real game code, recorded input and negative controls.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { compare } from '../tools/state-trace.mjs';

const out = resolve('out/simulation');
mkdirSync(out, { recursive: true });
const node = (file, ...args) => execFileSync(process.execPath, [file, ...args], { encoding: 'utf8' });
const read = name => JSON.parse(readFileSync(out + '/' + name));
const env = { ...process.env, CW_SIMULATE: '1', CW_FRAMES: '12', CW_WORKERS: '0',
  SDL_VIDEODRIVER: 'invalid', SDL_AUDIODRIVER: 'invalid', DISPLAY: '', WAYLAND_DISPLAY: '' };
const run = (exe, options) => spawnSync('build/native/samples/' + exe, [], { env: { ...env, ...options }, encoding: 'utf8' });
const commands = ['checkpoint save','get Level/Box color','set Level/Box color color(0.21,0.31,0.41,1)',
  'get Level/Box color','checkpoint restore','get Level/Box color','checkpoint clear','checkpoint restore',
  'screenshot all', 'perf slow 5', 'perf 5'];
const probe = run('hot_demo', { CW_START_PAUSED: '1', CW_DEBUG_CMDS: commands.join(';') });
assert.equal(probe.status, 0, probe.stderr);
const replies = probe.stdout.trim().split('\n').map(l => JSON.parse(l));
assert(replies[0].saved && replies[0].bytes > 0);
assert(replies[3].value && replies[3].value !== replies[1].value);
assert.equal(replies[0].hash, replies[4].hash);
assert.deepEqual(replies[1], replies[5]);
assert.match(replies[7].error, /no checkpoint/);
assert.match(replies[8].error, /no pixels/);
assert.equal(replies[9].frames, 5);
assert(replies[9].phase && replies[9].phase_ms >= 0);
const spike = replies[9].slowest;
assert(spike.phase && spike.frames_ago >= 0 && spike.frames_ago < 5);
assert.equal(replies[10].rendered_frames,0);
assert(!replies[10].target_peak);
assert.equal(spike.frame_ms, replies[10].frame.max);
assert.equal(spike.frame_ms, replies[10].frame.p99);
assert(spike.phase_ms <= spike.frame_ms);
// The live frame is one ahead of completed timing samples. A rollover
// evicts 1..3 without losing the last 2048 or reporting stale work.
const history = run('hot_demo', { CW_FRAMES:'2052', CW_DEBUG_CMDS:[
  'perf render 3','perf render 4','perf render','perf slow 5','perf render 4x','perf peaks',
  'perf reset','perf render','perf slow 1','perf samples 1'].join(';') });
assert.equal(history.status, 0, history.stderr);
const [old,oldestWork,last,slow,invalid,peaks,,resetWork,empty] = history.stdout.trim().split('\n').map(JSON.parse);
assert.match(old.error,/unavailable/);
assert.deepEqual(oldestWork,{frame:4,tick:4,rendered:false});
assert.deepEqual(last,{frame:2052,tick:2052,rendered:false});
assert.equal(slow.slowest.work.frame,2051-slow.slowest.frames_ago);
assert.match(invalid.error,/positive frame/);
assert.equal(peaks.rendered_frames,0);
assert.match(JSON.parse(history.stdout.trim().split('\n').at(-1)).error,/not enough/);
const samples=run('hot_demo',{CW_FRAMES:'2052',CW_DEBUG_CMDS:[
  'perf samples 2048','perf samples 300','perf 300','perf slow 300','perf samples 2049',
  'perf samples -3','perf samples 10x','perf samples','perf samples 0','perf samples 2 3'].join(';')});
assert.equal(samples.status,0,samples.stderr);
const [allTimes,windowTimes,windowStats,bottleneck,...badCounts]=samples.stdout.trim().split('\n').map(JSON.parse);
assert.deepEqual([allTimes.first,allTimes.last,allTimes.ms.length],[4,2051,2048]);
assert.deepEqual([windowTimes.first,windowTimes.last],[1752,2051]);
assert.deepEqual([windowStats.first,windowStats.last,windowStats.rendered_frames],[1752,2051,0]);
assert.deepEqual(windowTimes.ms,allTimes.ms.slice(-300));
assert(windowTimes.ms.every(ms=>Number.isFinite(ms)&&ms>=0));
assert(Math.abs(windowTimes.ms[299-bottleneck.slowest.frames_ago]-bottleneck.slowest.frame_ms)<.000051);
{
const detailRun=run('hot_demo',{CW_FRAMES:'2052',CW_DEBUG_CMDS:[
  'perf samples 2048','perf 2048 detail worst','perf 2048 detail 0','perf frame 4','perf frame',
  'perf frame 3','perf frame 2052','perf frame 4x','perf 300 detail 300','perf 300 detail -1',
  'perf 2049 detail worst','perf reset','perf frame 4'].join(';')});
assert.equal(detailRun.status,0,detailRun.stderr);
const [times,max,first,absolute,recent,...errors]=detailRun.stdout.trim().split('\n').map(JSON.parse);
assert.deepEqual(first.detail,absolute);
assert.equal(absolute.frame_ms,times.ms[0]);
assert.equal(recent.frame_ms,times.ms.at(-1));
assert.equal(recent.work.frame,2051);
assert.equal(max.detail.frame_ms,Math.max(...times.ms));
assert.equal(max.detail.work.frame,4+times.ms.indexOf(max.detail.frame_ms));
assert.deepEqual(Object.keys(max.detail.phases),['input','sim','update','render','present','audio']);
for(const phase of Object.values(max.detail.phases)) assert(phase.ms>=0);
assert.equal(errors.length,8);
assert(errors.every((e,i)=>i===6?e.reset:e.error));
}
assert.equal(badCounts.length,6);
for(const bad of badCounts) assert.match(bad.error,/expected perf samples/);
assert.match(resetWork.error,/unavailable/);
assert.match(empty.error,/no completed/);
for (const options of [{ CW_FRAMES: '0' }, { CW_SCREENSHOT: 'unused.png' }, { CW_PLAYER_TIMING: '1' }]) {
  const bad = run('hello', options);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /CW_SIMULATE needs/);
}
node('tools/bench-gates.mjs', '--simulate','--trace','--control','--out',out,'platformer3d','hex-board-replay',
  'shell-start-answer','shell-start-title');
// No device or wall clock. The first frame always uses one fixed tick,
// then the mixer carries fractional samples between successive frames.
for (const [enabled, hz, count] of [['0', 60, 12], ['1', 60, 12], ['1', 59, 60], ['1', 144, 145]]) {
  const mixed = run('shell_join', { CW_SIM_AUDIO: enabled, CW_FRAME_HZ: String(hz),
    CW_FRAMES: String(count), CW_DEBUG_DUMP: out + '/mix.json' });
  assert.equal(mixed.status, 0, mixed.stderr);
  const state = read('mix.json');
  assert.equal(state['cw.frame'], count);
  assert.equal(state['audio.mixed_frames'], enabled === '1' ? 800 + (count - 1) * 48000 / hz : 0);
  assert.equal(state['audio.dropped_commands'], 0);
}
const prefix = out + '/platformer3d-0';
const first = await compare(prefix + '.jsonl', prefix + '-control.jsonl');
assert.deepEqual(first.fields['player.jumps'], [1,0]);
assert.equal(first.frame, 168);
assert.equal((await compare(prefix + '.jsonl', prefix + '.jsonl')).frames, 2150);
assert.equal(read('hex-board-replay-0.json')['game.replay_hash_match'], 1);
assert.equal(read('hex-board-replay-0-control.json')['game.replay_match'], 0);
node('tools/reduce-replay.mjs','platformer3d','tests/platformer3d-input.json','400','{"player.jumps":1}',out);
const reduced = read('repro.json'), notes = read('events.json').events;
assert.equal(reduced.failure.frame, first.frame);
assert.equal(reduced.retained, 2);
assert(notes.some(e => e.kind === 'decision' && e.detail === 'ground jump'));
assert(notes.some(e => e.kind === 'binding' && e.subject === 'jump' && e.detail === 'pad:south'));
assert(notes.some(e => e.kind === "device" && e.seat === 0 && e.detail === "pad:south"));
assert(notes.some(e => e.kind === 'physics' && e.detail === 'landed'));
node('tools/run-cart.mjs','--host','native','--app','ui_interact','--frames','10','--simulate',
  '--input','tests/ui-mouse.json','--start-cmds','why on','--end-cmds','why recent 8 ui','--end-out',out+'/ui.json');
const ui = read('ui.json').events;
assert(ui.every(e => e.kind === 'ui'));
assert(ui.some(e => e.subject.endsWith('/Click') && e.detail.endsWith('handled')));
const series = ['build/native/samples/hex_board','--frames','200','--count','4','--seed-key','HEX_BOARD_SEED','--fields','game.state_hash,game.turn',
  '--env','{"HEX_BOARD_SEATS":"0,1,2"}'];
node('tools/simulate.mjs', ...series, '--jobs','1','--repeat','--out',out+'/ref.json');
assert.equal(new Set(read('ref.json').rows.map(row => row.digest)).size,4);
node('tools/simulate.mjs', ...series, '--against',out+'/ref.json');
const attempt = { engine: 'fixture', revision: '0', model: 'test', task: 'goal', trial: '1', evidence: 'test',
  accepted: true, inputTokens: 12, cachedInputTokens: 4, outputTokens: 6, elapsedMs: 100, limitMs: 500, tools: 1, interventions: 0, costUSD: 0.01 };
writeFileSync(out+'/usage.jsonl', [attempt, { ...attempt, trial: '2', accepted: false }].map(x => JSON.stringify(x)).join('\n'));
assert.deepEqual(JSON.parse(node('tools/agent-score.mjs', out+'/usage.jsonl')).perAccepted, { tokens: 36, costUSD: 0.02, chargedMs: 600 });
const seek = JSON.parse(node('tools/seek.mjs',out+'/report.json','0','168'));
assert.equal(seek.result.frames, 168);
assert.equal(seek.decision.detail, 'ground jump');
assert.equal(seek.decision.tick, seek.events.find(e => e.kind === 'action' && e.subject === 'jump').tick);
node('tools/run-cart.mjs','--host','native','--app','platformer3d','--frames','170','--simulate',
  '--input','tests/platformer3d-input.json','--start-cmds','history start 8',
  '--end-cmds','history freeze;history fetch;history clear','--end-out',out+'/history.jsonl');
const [clip, chunk, cleared] = readFileSync(out+'/history.jsonl','utf8').trim().split('\n').map(JSON.parse);
assert(clip.total > 8 && clip.frozen === 8);
assert.equal(Buffer.from(chunk.base64,'base64').toString('ascii',0,4),'CWIR');
assert.equal(cleared.capacity, 0);
const scripted = JSON.parse(node('tools/simulate.mjs','build/native/games/platformer3d','--input','tests/platformer3d-input.json',
  '--frames','168','--fields','player.jumps','--repeat'));
assert.equal(scripted.rows[0].state['player.jumps'],1);
const hitTest = run('ui_interact',{CW_DEBUG_CMDS:'ui_hit 80 37 Root/Click;ui_hit 300 70 Root/Click;ui_hit 80 37 Root/Absent'});
assert.equal(hitTest.status,0,hitTest.stderr);
const [hit, miss, absent] = hitTest.stdout.trim().split('\n').map(JSON.parse);
assert.equal(hit.hit, hit.control);
assert(hit.inside && hit.visible && !hit.disabled);
assert(!miss.inside && miss.hit !== miss.control);
assert.equal(absent.control, null);
console.log('ok   CPU simulation, checkpoint restore, first divergence, reduced reproduction, UI and decision trace, seed replay');
