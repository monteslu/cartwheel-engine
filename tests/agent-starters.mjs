// Full source checkout with Three.js r187. No graphics device is used.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inventory} from '../tools/lib/agent-fixtures.mjs';

const root=mkdtempSync(join(tmpdir(),'cw-starters-'));
const blank=join(root,'blank'),bundle=join(root,'bundle'),dest=join(bundle,'starters');
const names=['cartwheel','godot','three','bevy'];
const make=(out,...engines)=>JSON.parse(execFileSync(process.execPath,
  ['tools/agent-starters.mjs',blank,out,...engines],{encoding:'utf8',stdio:'pipe'}));
try {
  mkdirSync(bundle);
  for(const name of names) mkdirSync(join(blank,name),{recursive:true});
  cpSync('editor/templates/empty_3d',join(blank,'cartwheel'),{recursive:true});
  writeFileSync(join(blank,'godot/project.godot'),'config_version=5\n[application]\nconfig/name="Empty"\n');
  writeFileSync(join(blank,'three/package.json'),'{"type":"module","dependencies":{"three":"0.187.0"}}');
  for(const file of ['Cargo.toml','Cargo.lock']) cpSync('tests/agent-bevy/forest/'+file,join(blank,'bevy',file));
  mkdirSync(join(blank,'bevy/src'));
  writeFileSync(join(blank,'bevy/src/main.rs'),'fn main() {}\n');
  assert.throws(()=>make(dest,'godot','godot'),/Usage/);
  assert.throws(()=>make(dest,'../other'),/Usage/);
  assert.throws(()=>make(join(blank,'nested'),'three'),/outside/);
  assert(!existsSync(dest));
  const report=make(dest,...names);
  assert.equal(report.projects,48);
  assert.throws(()=>make(dest,'godot'),/EEXIST/);
  const tasks=['jump','race',...JSON.parse(readFileSync('tests/agent-extended.json')).map(t=>t.task)];
  for(const task of tasks) {
    const path=join(bundle,'evaluator',task);
    mkdirSync(path,{recursive:true});
    writeFileSync(join(path,'private.json'),'{}');
  }
  const tree=await inventory(bundle,names.map(name=>({name})),tasks.map(task=>({task})));
  assert.equal(tree.summary.projects,48);
  for(const engine of names) {
    const home=join(dest,engine);
    assert.deepEqual(readdirSync(home).sort(),[...tasks].sort());
    const files=readdirSync(home,{recursive:true});
    assert(!files.some(file=>/control\.(gd|c)$|private\.json|diagnosis\.json/.test(file)));
    assert.deepEqual(readFileSync(join(home,'optimize/input.json')),readFileSync('benchmarks/forest/input.json'));
    const items=report.fromScratch.map(task=>tree.groups.get('starters/'+engine+'/'+task+'/'));
    for(const entries of items) assert.deepEqual(entries,items[0]);
  }
  assert.deepEqual(readFileSync(join(dest,'godot/optimize/forest.json')),readFileSync(join(dest,'bevy/optimize/forest.json')));
  console.log('ok   four engines, 48 starter projects, matching forest data and separate evaluator inputs');
} finally {rmSync(root,{recursive:true,force:true});}
