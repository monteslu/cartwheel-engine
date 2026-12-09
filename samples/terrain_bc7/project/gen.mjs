// Generates terrain_bc7's two layer images (CC0: made here, from code), in Terrain3D's packing: albedo RGB + height A
// (layers/stone_ah.png, a cobble pattern) and normal RGB (+Y up) + roughness A (layers/stone_nr.png, from that height),
// 1024 x 1024, tileable.
//   node samples/terrain_bc7/project/gen.mjs
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePng } from '../../../tools/lib/png.mjs';

const D = dirname(fileURLToPath(import.meta.url));
const N = 1024, CELLS = 12;
const hash = (x, y, s) => { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177); h = Math.imul(h ^ (h >>> 13), 1103515245); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
// cell points on a wrapping grid: each texel's nearest and second nearest give a stone and its edge
const pt = (cx, cy) => { const wx = ((cx % CELLS) + CELLS) % CELLS, wy = ((cy % CELLS) + CELLS) % CELLS; return [cx + 0.15 + 0.7 * hash(wx, wy, 1), cy + 0.15 + 0.7 * hash(wx, wy, 2), wx, wy]; };
const height = new Float32Array(N * N), tint = new Float32Array(N * N * 3);
for (let y = 0; y < N; y++)
  for (let x = 0; x < N; x++) {
    const u = (x / N) * CELLS, v = (y / N) * CELLS, cx = Math.floor(u), cy = Math.floor(v);
    let d1 = 9, d2 = 9, id = null;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const [px, py, wx, wy] = pt(cx + i, cy + j), d = Math.hypot(u - px, v - py);
      if (d < d1) { d2 = d1; d1 = d; id = [wx, wy]; } else if (d < d2) d2 = d;
    }
    const edge = Math.min(1, (d2 - d1) * 4);
    const grain = 0.04 * Math.sin(x * 0.37) * Math.sin(y * 0.29);
    height[y * N + x] = Math.sqrt(edge) * (0.8 + 0.2 * hash(id[0], id[1], 4)) - grain;
    const t = 0.75 + 0.25 * hash(id[0], id[1], 5);
    tint.set([t * (0.62 + 0.1 * hash(id[0], id[1], 6)), t * 0.58, t * 0.52], (y * N + x) * 3);
  }
const ah = new Uint8Array(N * N * 4), nr = new Uint8Array(N * N * 4);
const H = (x, y) => height[(((y % N) + N) % N) * N + (((x % N) + N) % N)];
for (let y = 0; y < N; y++)
  for (let x = 0; x < N; x++) {
    const p = y * N + x, h = H(x, y), shade = 0.55 + 0.45 * h;
    for (let k = 0; k < 3; k++) ah[p * 4 + k] = Math.round(255 * Math.min(1, tint[p * 3 + k] * shade));
    ah[p * 4 + 3] = Math.round(255 * Math.max(0, Math.min(1, h)));
    const dx = (H(x + 1, y) - H(x - 1, y)) * 6, dz = (H(x, y + 1) - H(x, y - 1)) * 6, l = Math.hypot(dx, 1, dz);
    nr[p * 4] = Math.round(127.5 + 127.5 * (-dx / l));
    nr[p * 4 + 1] = Math.round(127.5 + 127.5 * (-dz / l));
    nr[p * 4 + 2] = Math.round(127.5 + 127.5 * (1 / l));
    nr[p * 4 + 3] = Math.round(255 * (0.75 - 0.3 * h));
  }
mkdirSync(join(D, 'layers'), { recursive: true });
writePng(join(D, 'layers/stone_ah.png'), N, N, ah);
writePng(join(D, 'layers/stone_nr.png'), N, N, nr);
console.log('wrote layers/stone_ah.png, layers/stone_nr.png');
