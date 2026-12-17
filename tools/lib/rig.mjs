// Keep the native fitter and game on the same glTF decoder and pose math.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { check, read, root, sdk } from './playtest.mjs';
import { collisionPreview } from './collision-preview.mjs';

function preview(path,parts) {
  const vertices=[],indices=[];
  const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
  const unit=v=>v.map(x=>x/Math.hypot(...v));
  const sides=14;
  for(const {origin,tipOffset,radius} of parts) {
    const axis=unit(tipOffset),len=Math.hypot(...tipOffset);
    const u=unit(cross(axis,Math.abs(axis[0])<0.8?[1,0,0]:[0,1,0])),v=cross(axis,u);
    // cw_ragdoll_create insets both cap centers to reduce joint overlap.
    const inset=Math.min(radius/2,len/4);
    for(let ring=0;ring<10;ring++) {
      const lat=(ring<5?ring-4:ring-5)*Math.PI/8;
      const h=(ring<5?inset:len-inset)+radius*Math.sin(lat);
      const base=vertices.length/3;
      for(let j=0;j<sides;j++) {
        const angle=j*2*Math.PI/sides;
        for(let k=0;k<3;k++) vertices.push(origin[k]+h*axis[k]+
          radius*Math.cos(lat)*(Math.cos(angle)*u[k]+Math.sin(angle)*v[k]));
        if(!ring) continue;
        const a=base+j,b=base+(j+1)%sides;
        indices.push(a-sides,b-sides,a,a,b-sides,b);
      }
    }
  }
  collisionPreview(path,vertices,indices);
}

// Three octal digits delimit each escaped UTF-8 byte, even before digits.
function literal(name) {
  return '"'+Array.from(Buffer.from(name),x=>x>=32 && x<127 && ![34,63,92].includes(x)
    ? String.fromCharCode(x) : '\\'+x.toString(8).padStart(3,'0')).join('')+'"';
}
function number(value) {
  check(Number.isFinite(value),'Non-finite ragdoll measurement','RIG_INVALID');
  return value.toExponential(8)+'f';
}
export function fitRig(dir,build,model,capacity) {
  const tool=join(sdk?join(root,'bin'):build,process.platform==='win32'?'cwfit.exe':'cwfit');
  check(existsSync(tool),sdk?'Install a desktop SDK that includes cwfit':'Build cwfit with ninja -C build/native cwfit','MISSING_TOOL');
  const env={...process.env};
  if(sdk && ['win32','darwin'].includes(process.platform)) {
    const dirs=new Set(read(join(root,'manifest.json')).runtime.map(path=>join(root,dirname(path))));
    const key=process.platform==='darwin'?'DYLD_LIBRARY_PATH':
      Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';
    env[key]=[...dirs,env[key]].filter(Boolean).join(delimiter);
  }
  const run=spawnSync(tool,[join(dir,'assets',model),String(capacity)],{env,encoding:'utf8',timeout:60000});
  check(run.status===0,run.error?.message || run.stderr.trim().slice(-500) ||
    'Expected a skinned model with named bones and valid weights','RIG_INVALID');
  const parts=JSON.parse(run.stdout);
  const lines=['#pragma once','#include "cartwheel/ragdoll.h"','',
    'static const cw_ragdoll_part fitted_parts[] = {'];
  for(const p of parts) {
    lines.push('  { .bone = '+literal(p.bone)+', .tip_offset = { '+p.tipOffset.map(number).join(', ')+' },',
      '    .radius = '+number(p.radius)+', .swing = '+number(p.swing)+', .lower = '+number(p.lower)+
      ', .upper = '+number(p.upper)+' },');
  }
  lines.push('};','');
  writeFileSync(join(dir,'ragdoll.h'),lines.join('\n'));
  preview(join(dir,'ragdoll.png'),parts);
  const roots=parts.filter(p=>p.parent===null).map(p=>p.bone);
  return {model,capacity,count:parts.length,roots,header:'ragdoll.h',preview:'ragdoll.png',parts};
}
