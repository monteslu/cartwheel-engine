// The screen-space reflections' mask (cw_post_settings ssr_max_roughness, ssr_rough_fade, ssr_fade_near, ssr_fade_far:
// a game's mask over SSRNode's output, as a city's main.js puts on its own): samples/gi_room natively, 60 frames, its
// polished floor (roughness 0.12) and chrome reflecting:
//   - a mask that leaves every surface of the room in (a distance fade from 1000 to 2000 m: its code runs, the room is
//     nearer) draws the default's picture byte for byte;
//   - a roughness limit under every surface (0.05) and a distance fade that ends before the room (0.1 to 0.2) each
//     draw the picture with SSR off (GI_SSR=0) byte for byte: nothing traced reflects nothing;
//   - Wider edge fades reduce the reflected light without removing interior hits.
//   - Equal distance endpoints keep surfaces in front of the cutoff.
//   - CONTROL: the default must differ from SSR off (the room reflects at all, else nothing above could fail).
//   node tests/ssr-mask.mjs [--gpu gl|webgpu]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'ssr-mask');
mkdirSync(OUT, { recursive: true });
{
  const { enterGpuSandbox } = await import('../tools/lib/gpu-sandbox.mjs');
  const { testEnv } = await import('../tools/lib/wgpu-pin.mjs');
  await enterGpuSandbox();
  testEnv(process.env);
}
const { readImage, diffImages } = await import('../tools/lib/png.mjs');
const argv = process.argv.slice(2);
const gpu = argv.includes('--gpu') ? argv[argv.indexOf('--gpu') + 1] : 'gl';
const FRAMES = 60;
// Keep Mesa from switching shader variants mid-capture in exact GL comparisons.
if (gpu === "gl") process.env.AMD_DEBUG = [process.env.AMD_DEBUG, "nooptvariant"].filter(Boolean).join(",");

function run(name, env = {}) {
  const png = join(OUT, `${gpu}.${name}.png`), st = join(OUT, `${gpu}.${name}.json`);
  const r = spawnSync('node', [join(ROOT, 'tools', 'run-cart.mjs'), '--host', 'native', '--gpu', gpu, '--app', 'gi_room', '--frames',
    String(FRAMES), '--shot', png, '--state', st], { encoding: 'utf8', env: { ...process.env, GI_SSGI: '0', ...env } });
  if (r.status !== 0) throw new Error(`${name}: ${((r.stderr || '') + (r.stdout || '')).trim().split('\n').slice(-3).join(' | ')}`);
  return readImage(png);
}

let fail = 0;
const bad = (m) => { console.log('  FAIL ' + m); fail++; };
const base = run('default'), base2 = run('default2'), off = run('off', { GI_SSR: '0' });
const keep = run('keep', { GI_SSR_MASK: '1,1,1000,2000' });
const rough = run('rough', { GI_SSR_MASK: '0.05,0.05,0,0' });
const far = run('far', { GI_SSR_MASK: '1,1,0.1,0.2' });
const cutoff = run('cutoff', { GI_SSR_MASK: '1,1,40,40' });
const narrow = run('narrow', { GI_SSR_MASK: '1,1,0,0,0.06' });
const wide = run('wide', { GI_SSR_MASK: '1,1,0,0,0.35' });
const d = (a, b) => diffImages(a, b);
const dn = d(base2, base), dk = d(keep, base), dr = d(rough, off), df = d(far, off), dc = d(base, off);
const pc = (x) => `${(100 * x.any).toFixed(4)}%`;
console.log(`${gpu}: a mask that keeps the room ${pc(dk)} of the pixels from the default; the roughness limit under every surface ${pc(dr)} ` +
  `and the distance fade before the room ${pc(df)} from SSR off; the default ${pc(dc)} from SSR off, and ${pc(dn)} from itself`);
/* (the room run twice: a host that does not draw it the same twice gives the bound) */
if (!dk.comparable || dk.any > dn.any) bad(`a mask that keeps every surface changes ${pc(dk)} of the pixels (the default run twice: ${pc(dn)})`);
if (!dr.comparable || dr.any !== 0) bad(`the roughness limit under every surface leaves ${pc(dr)} of the pixels unlike SSR off`);
if (!df.comparable || df.any !== 0) bad(`the distance fade before the room leaves ${pc(df)} of the pixels unlike SSR off`);
if (!(dc.any > 0.01)) bad(`CONTROL PASSED: the default is ${pc(dc)} of the pixels from SSR off (the room reflects nothing)`);
// Integrate RGB changes against the same room without the reflection pass.
function reflection(image) {
  let energy=0;
  for(let i=0;i<image.rgba.length;i+=4)
    for(let j=i;j<i+3;j++) energy+=Math.abs(image.rgba[j]-off.rgba[j]);
  return energy;
}
const full=reflection(base), thin=reflection(narrow)/full, broad=reflection(wide)/full;
console.log(`${gpu}: fraction of reflected RGB difference left with a 6% edge fade ${thin.toFixed(5)}, with 35% ${broad.toFixed(5)}`);
if(!(thin<0.99999 && broad<thin && broad>0.05)) bad('edge fade must attenuate progressively and keep interior reflections');
if(d(cutoff,base).any>Math.max(dn.any,0.00001)) bad('equal distance endpoints removed reflections inside the cutoff');
// Two views share the HDR target. Turning the right camera must leave
// the left image alone, including reflections of the rightmost texel.
const split=run('split',{GI_SPLIT:'1',GI_AA:'0'});
const turned=run('turned',{GI_SPLIT:'2',GI_AA:'0'});
const plain=run('plain',{GI_SPLIT:'1',GI_AA:'0',GI_SSR:'0'});
function changed(a,b,side) {
  let pixels=0,peak=0;
  for(let y=0;y<a.h;y++) for(let x=side*a.w/2;x<(side+1)*a.w/2;x++) {
    const i=(y*a.w+x)*4;
    let delta=0;
    for(let k=i;k<i+3;k++) delta=Math.max(delta,Math.abs(a.rgba[k]-b.rgba[k]));
    peak=Math.max(peak,delta);
    if(delta>2) pixels++;
  }
  return {pixels,peak};
}
const left=changed(split,turned,0),right=changed(split,turned,1),reflected=changed(split,plain,0);
console.log(gpu,{left,right,reflected});
if(left.pixels || right.pixels<split.w*split.h*0.1 || reflected.pixels<split.w*split.h*0.01)
  bad('second camera should change only the right view while the left reflects the room');
console.log(fail ? `FAIL ssr-mask (${fail})` : 'ok   ssr-mask');
process.exit(fail ? 1 : 0);
