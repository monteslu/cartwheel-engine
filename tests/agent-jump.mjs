// Headless physics fixtures only. Review the playable 3D build separately.
import { passingReport } from '../tools/lib/agent-evidence.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'cw-agent-jump-'));
const trial=join(dir,'trial.json');
const input=[1,5,6,12,13,18,19].map(frame=>({frame,buttons:[5,12,18].includes(frame)?['right','south']:['right']}));
writeFileSync(trial,JSON.stringify({input,frames:35,takeoff:5,second:12,blocked:18,landing:25,edge:7,far:21,finish:30}));
const hashes=[];
for (const engine of ['cartwheel','godot',...(process.env.CW_AGENT_THREE==='1'?['three']:[])]) {
  const project=join(dir,engine);
  const three=engine==='three';
  if (three) {
    mkdirSync(project);
    cpSync('tests/agent-three/jump.mjs',join(project,'game.mjs'));
  } else cpSync(join('tests/agent-repair',engine),project,{recursive:true});
  const cw=engine==='cartwheel';
  const path=join(project,three?'game.mjs':cw?'src/main.c':'main.gd');
  let game;
  if (three) game=readFileSync(path,'utf8');
  else if (cw) {
    const config=join(project,'project.cwproj');
    writeFileSync(config,readFileSync(config,'utf8').replace('relay_pickups','relay_jump')+'\ninput.jump = key:space, pad:south\n');
    const source=readFileSync(path,'utf8');
    game=source.slice(0,source.indexOf('static int32_t'))+`
static int32_t x, y, grounded=1, goal, v, jumps;
static cw_action jump, right;
static void init(void *user) {
  (void)user;
  cw_project_load_input();
  jump = cw_action_find("jump");
  right = cw_action_find("move_right");
  cw_debug_i32("game.x", &x);
  cw_debug_i32("game.y", &y);
  cw_debug_i32("game.grounded", &grounded);
  cw_debug_i32("game.goal", &goal);
}
static void fixed_update(void *user, double dt) {
  (void)user, (void)dt;
  x += cw_action_pressed(0,right);
  if (cw_action_pressed(0,jump) && jumps < 2) { jumps++; v=6; }
  y += --v;
  grounded = y <= 0 && (x <= 7 || x >= 21);
  if (grounded) { y=v=0; jumps=0; }
  goal = grounded && x >= 30;
}
static void render(void *user, double alpha) { (void)user; (void)alpha; }
`+source.slice(source.indexOf('cw_app_desc cw_main'));
  } else {
    game=`extends Node2D
var x := 0
var y := 0
var grounded := 1
var goal := 0
var speed := 0
var jumps := 0
func _physics_process(_delta):
    x += int(Input.is_action_pressed("ui_right"))
    if Input.is_action_pressed("ui_accept") and jumps < 2:
        jumps += 1
        speed = 6
    speed -= 1
    y += speed
    grounded = int(y <= 0 and (x <= 7 or x >= 21))
    if grounded:
        y = 0
        speed = 0
        jumps = 0
    goal = int(grounded and x >= 30)
`;
  }
  function grade(name,code,ok) {
    writeFileSync(path,code);
    const out=join(dir,engine+'-'+name);
    const r=spawnSync(process.execPath,['tools/agent-jump.mjs',engine,project,trial,out],{encoding:'utf8',timeout:660000});
    assert.equal(r.status,ok?0:1,r.stderr+r.stdout);
    assert(r.stdout.trim(),r.stderr || 'Grader exited without a report');
    const report=JSON.parse(r.stdout);
    assert.equal(report.ok,ok);
    assert.equal(passingReport(report),ok);
    const audit=spawnSync(process.execPath,['tools/agent-suite.mjs','audit',out],{encoding:'utf8'});
    assert.equal(audit.status,ok?0:1,audit.stderr);
    if (ok) assert.equal(JSON.parse(audit.stdout).controls,report.results.length);
    return report;
  }
  const valid=grade('valid',game,true);
  assert.equal(valid.results[0].goal,30);
  hashes.push(valid.results.map(r=>r.sha256));
  const extra=grade('extra',game.replace('jumps < 2','jumps < 3'),false);
  assert.ok(extra.errors.some(e=>e.label==='third changed outcome' && e.frame===18));
  const missing=grade('missing',game.replace('jumps < 2','jumps < 1'),false);
  assert.ok(missing.errors.includes('midair jump'));
  const stale=grade('stale',game.replace(cw||three?'jumps=0;':'        jumps = 0',''),false);
  assert.ok(stale.errors.includes('jump failed after landing'));
}
for (const row of hashes.slice(1)) assert.deepEqual(hashes[0],row);
rmSync(dir,{recursive:true,force:true});
console.log('ok   matched jump traces, missing jump, extra jump and landing reset');
