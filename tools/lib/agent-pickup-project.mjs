import {cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {prepareBevy} from './agent-replay.mjs';
import {root} from './playtest.mjs';

export function preparePickups(dir,engine,web=false) {
  const cw=engine==='cartwheel';
  const base=join(root,'tests/agent-repair');
  mkdirSync(dir);
  if (engine==='bevy') {
    prepareBevy('regression',dir);
    if(web) {
      const file=join(dir,'src/game.rs');
      const source=readFileSync(file,'utf8');
      const fixed=source.replace('p.active[i] = touching;', 'p.active[i] |= touching;');
      if(source===fixed) throw Error('Missing pickup latch');
      writeFileSync(file,fixed);
    }
    return;
  }
  if (engine==='three') {
    const source=readFileSync(join(root,'tests/agent-three/regression.mjs'),'utf8');
    const fixed=source.replace('active = touching;', 'active ||= touching;');
    if (web && source===fixed) throw Error('Missing pickup latch');
    return writeFileSync(join(dir,'game.mjs'),web?fixed:source);
  }
  const files=cw?['CMakeLists.txt','project.cwproj','main.cwscene','roots.txt']:['main.tscn','project.godot'];
  for(const file of files) cpSync(join(base,engine,file),join(dir,file));
  cpSync(join(root,'tests/agent-regression',cw?'main.c':'main.gd'),join(dir,cw?'src/main.c':'main.gd'));
  for(const file of cw?['project.cwproj','main.cwscene']:['project.godot']) {
    const path=join(dir,file);
    const text=readFileSync(path,'utf8').replace(/width ?= ?640/g,match=>match.replace('640','1920'))
      .replace(/height ?= ?360/g,match=>match.replace('360','1080')).replace('vec2(320, 180)','vec2(960, 540)');
    writeFileSync(path,text);
  }
  if(!cw) cpSync(join(base,'replay.gd'),join(dir,'replay.gd'));

  if(web) {
    // The web task starts from a game that scores each light once.
    const path=join(dir,cw?'src/main.c':'main.gd');
    const source=readFileSync(path,'utf8');
    const fixed=cw?source.replace('active[i] = touching;', 'active[i] |= touching;'):
      source.replace('active[target] = touching','active[target] = touching or active.get(target, false)');
    if(source===fixed) throw Error('Missing pickup latch');
    writeFileSync(path,fixed);
  }
}
