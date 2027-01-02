// Capture both kinds of input used by a lens pass. Running this test
// never draws a frame. The material needs independent colour and depth
// bindings even when a compatibility pipeline is also generated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { surfaceApply } from '../tools/lib/surface-part.mjs';

for (const invalid of [{ texture: false }, { srgb: true }, { mipmaps: true }, { wrap: 'repeat' }, { filter: 'linear' }]) {
  const params = { distance: { texture: true, depth: true, ...invalid } };
  assert.throws(() => surfaceApply({ name: 'lens', params }), /lens: parameter distance.*depth/);
}
const dir = mkdtempSync(join(tmpdir(), 'cw-depth-'));
try {
  const manifest = join(dir, 'lens.txt');
  writeFileSync(manifest, '# extend: ./lens.mjs\nlambert+ds+l0000+xlens\n');
  writeFileSync(join(dir, 'lens.mjs'), `
    export const name = 'lens';
    export const params = {
      film: { texture: true, wrap: 'clamp', mipmaps: false },
      distance: { texture: true, depth: true },
    };
    export function surface({ TSL, p, caster }) {
      if (caster) return {};
      const { texture, uv, vec4 } = TSL;
      const z = texture(p.distance, uv()).level(0).r;
      return { output: vec4(texture(p.film, uv()).rgb.mul(z), 1) };
    }
  `);
  const programs = fileURLToPath(new URL('../tools/programs.mjs', import.meta.url));
  execFileSync(process.execPath, [programs, '--table', manifest, '--no-wgsl-check'], { stdio: 'inherit' });
  const wgpu = readFileSync(join(dir, 'lens_wgpu.c'), 'utf8');
  const gl = readFileSync(join(dir, 'lens_gl.c'), 'utf8');
  // Reject sampler bindings and texture_depth_2d. The latter is only
  // usable for comparisons on a compatibility device.
  assert.match(wgpu, /T3_BK_SAMPLE_UNFILTERABLE_FLOAT, T3_BK_DIM_2D, false, false, false, "ext.lens_distance"/);
  assert.match(wgpu, /T3_BK_SAMPLE_FLOAT, T3_BK_DIM_2D,[^\n]*"ext.lens_film"/);
  assert.match(gl, /"ext.lens_distance"/);
  assert.match(gl, /"ext.lens_film"/);
  console.log('Depth texture bindings passed for GL and WebGPU');
} finally {
  rmSync(dir, { force: true, recursive: true });
}
