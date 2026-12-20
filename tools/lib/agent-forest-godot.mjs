import assert from 'node:assert/strict';
import {cpSync,copyFileSync,mkdirSync,readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {forestData} from './agent-forest-data.mjs';
import {root} from './playtest.mjs';
import {glPin,wgpuPin,testGpu} from './wgpu-pin.mjs';

const template=join(root,'tests/agent-forest/godot');
export const starter=readFileSync(join(template,'game.gd'));
export async function prepareGodot(dir,pkg,input) {
  const data=await forestData(pkg);
  mkdirSync(dir);
  for(const file of ['project.godot','main.tscn','main.gd','game.gd'])
    copyFileSync(join(template,file),join(dir,file));
  writeFileSync(join(dir,'input.json'),JSON.stringify(input)+'\n');
  writeFileSync(join(dir,'forest.json'),JSON.stringify(data)+'\n');
}

export async function godotTrials(pkg,input,builds,collect) {
  const tmp=mkdtempSync(join(tmpdir(),'cw-forest-godot-'));
  const original=join(tmp,'starter');
  try {
    await prepareGodot(original,pkg,input);
    const pin=glPin(),match=pin?testGpu().match:'';
    const vk=pin && process.env.GALLIUM_DRIVER==='zink'?wgpuPin().env:{};
    await collect((variant,capture)=>{
      const project=mkdtempSync(join(tmp,'run-'));
      cpSync(original,project,{recursive:true});
      writeFileSync(join(project,'game.gd'),builds[variant]);
      const env={...process.env,...pin?.env,...vk,FOREST_GPU:match,GODOT_SILENCE_ROOT_WARNING:'1'};
      delete env.FOREST_CAPTURE;
      if(capture) env.FOREST_CAPTURE='1';
      const result=spawnSync(process.env.GODOT_BIN||'godot',['--path',project,'--disable-render-loop',
        '--rendering-method','gl_compatibility','--rendering-driver','opengl3_es','--audio-driver','Dummy','--single-threaded-scene','--quit-after','3'],
        {env,encoding:'utf8',timeout:120000,maxBuffer:4<<20});
      const log=result.stdout+'\n'+result.stderr;
      const line=result.stdout?.split('\n').find(s=>s.startsWith('FOREST '));
      assert(result.status===0 && line && !/ERROR:|llvmpipe|softpipe|swiftshader|lavapipe/i.test(log),
        result.error?.message||[result.status,result.stderr.slice(-1200),result.stdout.slice(0,320)].join('\n'));
      const data=JSON.parse(line.slice(7));
      assert(data.device && log.includes('OpenGL ES') && log.includes(data.device),'Expected hardware OpenGL ES');
      data.device='Godot GLES '+data.device;
      assert(data.device.toLowerCase().includes(match),data.device);
      assert.deepEqual(data.states,[{tick:1,distance:1,lateral:0},{tick:150,distance:150,lateral:-60},{tick:300,distance:300,lateral:0}]);
      assert(data.calls.length===3 && data.calls.every(n=>n>0),JSON.stringify(data.calls));
      if(capture) data.images=[1,150,300].map(tick=>{
        return readFileSync(join(project,tick+'.png'));
      });
      return data;
    });
  } finally {rmSync(tmp,{recursive:true,force:true});}
}
