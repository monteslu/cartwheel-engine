// On a WebGPU host compare static budget estimates with a real upload.
// Run in a fresh output directory. Accept the adapter's chosen target.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [dir,cli='tools/cw.mjs']=process.argv.slice(2);
mkdirSync(dir);
const roots=join(dir,'roots.txt'),model='box.glb';
copyFileSync('deps/three.c/test/assets/BoxTextured.glb',join(dir,model));
for(const mode of ['auto','rgba8','single']) {
  writeFileSync(roots,'set texture.format ktx2\nset texture.mode uastc\nset texture.mips '+(mode!=='single')+'\n'+model+'\n');
  const output=join(dir,mode);
  const r=spawnSync(process.execPath,[cli,'assets',roots,'--turntable',model,'--gpu','webgpu','--out',output],
    {encoding:'utf8',timeout:180000,env:{...process.env,CW_KTX2_TARGET:mode==='rgba8'?'rgba8':''}});
  assert.equal(r.status,0,r.stderr+r.stdout);
  const {totals,textures,turntable:{load,ktx2Target}}=JSON.parse(readFileSync(join(output,'assets.json')));
  assert.equal(textures.length,1);
  assert.equal(textures[0].basis,'uastc');
  assert.equal(totals.unmeasuredUploads,0);
  assert.equal(totals.bc7Fallbacks,mode==='single'?1:0);
  if(mode==='rgba8') assert.equal(ktx2Target,'rgba8');
  if(mode==='single') assert.equal(totals.webgpuBc7Bytes,totals.webgpuRgbaBytes);
  else assert(totals.webgpuBc7Bytes<totals.webgpuRgbaBytes);
  const predicted=ktx2Target==='bc7'?totals.webgpuBc7Bytes:totals.webgpuRgbaBytes;
  assert.equal(load.textureBytes,predicted);
  assert.equal(load.resourceBytes,predicted+load.geometryBytes);
  console.log('ok  ',mode,ktx2Target,'predicted and loaded',predicted,'texture bytes',load.geometryBytes,'geometry bytes');
}
