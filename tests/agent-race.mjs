// Optional integration check. Requires a graphics host, Godot 4 and native build tools.
import { passingReport } from '../tools/lib/agent-evidence.mjs';
import {cpuEngines,prepareProject} from './agent-project.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const dir=mkdtempSync(join(tmpdir(),'cw-race-'));
console.log('Fixtures in '+dir);
const evidence=resolve(process.argv[2]??join(dir,'results'));
mkdirSync(evidence,{recursive:true});
const ids=Array.from({length:8},(_,i)=>i);
const finish=ids.map(i=>60+Math.ceil(600/(i+5)));
const trial=join(dir,'trial.json');
writeFileSync(trial,JSON.stringify({frames:190,countdown:60,lap:600,finish}));
const hashes=[];
for (const engine of cpuEngines) {
  const project=join(dir,engine);
  const bevy=engine==='bevy';
  const three=engine==='three';
  prepareProject(engine,'race',project);
  const cw=engine==='cartwheel';
  const path=join(project,bevy?'src/main.rs':three?'game.mjs':cw?'src/main.c':'main.gd');
  const source=readFileSync(path,'utf8');
  const config=join(project,'project.cwproj');
  if (cw) writeFileSync(config,readFileSync(config,'utf8').replace('relay_pickups','relay_race'));
  const game=bevy||three?source:cw?source.slice(0,source.indexOf('static int32_t'))+`
#include <math.h>
static int32_t countdown=60, progress[8], finish[8], tick, hold;
static void init(void *user) {
  (void)user;
  hold=getenv("RACE_HOLD") ? atoi(getenv("RACE_HOLD")) : -1;
  cw_debug_i32("game.countdown",&countdown);
  ${ids.map(i=>'cw_debug_i32("game.progress'+i+'",&progress['+i+']); cw_debug_i32("game.finish'+i+'",&finish['+i+']);').join('\n  ')}
}
static void fixed_update(void *user, double dt) {
  (void)user, (void)dt;
  tick++;
  if (countdown) { countdown--; return; }
  for (int i=0;i<8;i++) if (i!=hold && !finish[i]) {
    progress[i]+=5+i;
    if (progress[i]>=600) { progress[i]=600; finish[i]=tick; }
  }
}
static void render(void *user, double alpha) {
  (void)user, (void)alpha;
  cw_r2d_begin(NULL);
  cw_r2d_rect(cw_rect_make(0,0,640,360),cw_hex(0x102038ff));
  cw_text_style style={.size=20};
  for (int i=0;i<8;i++) {
    float a=progress[i]*6.2831853f/600, r=76+i*12;
    cw_r2d_circle(cw_v2(215+r*cosf(a),180+r*sinf(a)),5,24,cw_hex(0xf7b534ff));
    char text[64];
    snprintf(text,sizeof text,"%d   %d",i,finish[i]);
    cw_r2d_text(cw_ui_font_sans(),text,cw_v2(450,42+i*34),&style);
  }
  char label[32];
  snprintf(label,sizeof label,"Start %d",countdown);
  cw_r2d_text(cw_ui_font_sans(),label,cw_v2(165,165),&style);
  cw_r2d_end();
}
`+source.slice(source.indexOf('cw_app_desc cw_main')):`extends Node2D
var countdown := 60
var tick := 0
var hold := int(OS.get_environment("RACE_HOLD")) if OS.has_environment("RACE_HOLD") else -1
${ids.map(i=>'var progress'+i+' := 0\nvar finish'+i+' := 0').join('\n')}
func _physics_process(_delta):
    queue_redraw()
    tick += 1
    if countdown:
        countdown -= 1
        return
    for i in 8:
        if i != hold and not get("finish%d" % i):
            var p = get("progress%d" % i) + 5 + i
            set("progress%d" % i, mini(600, p))
            if p >= 600:
                set("finish%d" % i, tick)
func _draw():
    if DisplayServer.get_name() == "headless":
        return
    draw_rect(Rect2(0,0,640,360), Color("102038"))
    for i in 8:
        var a = get("progress%d" % i)*TAU/600
        draw_circle(Vector2(215,180)+Vector2.from_angle(a)*(76+i*12),5,Color("f7b534"))
        draw_string(ThemeDB.fallback_font,Vector2(450,60+i*34),"%d   %d" % [i,get("finish%d" % i)])
    draw_string(ThemeDB.fallback_font,Vector2(165,182),"Start %d" % countdown)
`;
  const checker=`import {readFileSync} from 'node:fs';
const {rows}=JSON.parse(readFileSync(0));
const stuck=rows.at(-1).slice(2,10).flatMap((p,i)=>p===0?[i]:[]);
console.log(JSON.stringify(stuck));
if (stuck.length) process.exitCode=1;
`;
  function grade(name,code,check,ok) {
    writeFileSync(path,code);
    writeFileSync(join(project,'check.mjs'),check);
    const out=join(dir,engine+'-'+name);
    const r=spawnSync(process.execPath,['tools/agent-race.mjs',engine,project,trial,out],{encoding:'utf8',timeout:900000});
    for (const file of ['report.json','grid.png','racing.png','rendered.png'])
      if (existsSync(join(out,file))) cpSync(join(out,file),join(evidence,engine+'-'+name+'-'+file));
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
  const valid=grade('valid',game,checker,true);
  assert.deepEqual(valid.results[0].order,[7,6,5,4,3,2,1,0]);
  hashes.push(valid.results.map(r=>r.sha256));
  const broken=bevy?game.replace('5 + i as i64','5 + (if env::args_os().nth(2).is_some() { 7-i } else { i }) as i64'):three?game.replace('5+i','5+(typeof window==="undefined"?i:7-i)'):game.replace(cw?'5+i':'5 + i',cw?'5+(getenv("CW_SIMULATE")?i:7-i)':'5 + (i if DisplayServer.get_name()=="headless" else 7-i)');
  const bad=grade('broken',broken,'console.log("[]")',false);
  assert.ok(bad.errors.includes('finish order changed'));
  assert.equal(bad.errors.filter(e=>e.failures?.check).length,8);
}
for (const row of hashes.slice(1)) assert.deepEqual(hashes[0],row);
if (process.argv[2]) rmSync(dir,{recursive:true,force:true});
console.log('ok   race parity, eight stuck-driver controls and renderer-dependent reversal');
