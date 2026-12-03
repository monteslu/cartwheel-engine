// Every program the engine's shading parts compose fits WebGPU's four bind groups (maxBindGroups 4). Each of the
// parts' frame-level uniform groups is a bind group of its own beside three.js's render and object groups; the
// smooth alpha part (folalpha, a foliage layer's smooth_alpha) once had one, so alpha-tested foliage under the sun's
// cascades (and clustered lights) was five: Tint rejected the program and a table holding the state could not be made
// (eight foliage_field states under FOL_CSM).
//
//   node tests/programs-bind-groups.mjs
//
// 1. a table of the fullest compositions an alpha-tested, smooth-alpha foliage layer draws with (cascades, clustered
//    lights and cascades, probe light, instance colours, the environment) is captured and every WebGPU program
//    compiles with Tint (tools/programs.mjs --table: it runs tools/lib/wgsl-check.mjs), each 4 groups or fewer;
// 2. CONTROL: the same state with the smooth alpha part as it was (tests/fixtures/bind-groups/folalphagrp.mjs: its
//    value in a group of its own) must be refused by Tint, past maxBindGroups.
// Node and lavapipe (software Vulkan) only: no GPU.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'programs-bind-groups');
let fail = 0;
const say = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} programs-bind-groups: ${msg}`); if (!ok) fail++; };

function table(name, lines) {
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, `${name}.txt`);
  writeFileSync(manifest, `# r187 program states (tests/programs-bind-groups.mjs)\n${lines.join('\n')}\n`);
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'programs.mjs'), '--table', manifest],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 1800000 });
  const log = (r.stdout || '') + (r.stderr || '');
  // each WebGPU program's bind groups, from the generated table (a capture served from the cache logs nothing)
  const c = join(dir, `${name}_wgpu.c`);
  const groups = existsSync(c) ? [...readFileSync(c, 'utf8').matchAll(/t3_bk_group_layout \*const groups_(\w+)\[\] = \{([^}]*)\}/g)]
    .map((m) => ({ state: m[1], groups: (m[2].match(/&/g) || []).length })) : [];
  return { ok: r.status === 0, log, groups };
}

const FULL = [
  'standard+map+instbig+senv+atest+ds+icol+l1001+xcsm_folalpha_foliage',
  'standard+map+instbig+atest+ds+l0001+xcsm_folalpha_foliage',
  'standard+map+instbig+senv+atest+ds+icol+l0001+xcluster_csm_folalpha_foliage',
  'standard+map+instbig+senv+atest+ds+icol+l0001+xcluster_csm_folalpha_foliage_gi',
];
const t = table('full', FULL);
say(t.ok, `${FULL.length} states of smooth-alpha foliage under cascades and clustered lights: Tint accepts every WebGPU program${t.ok ? '' : `\n${t.log.split('\n').filter((l) => /rejected|exceeds|Error/.test(l)).slice(0, 6).join('\n')}`}`);
const over = t.groups.filter((g) => g.groups > 4);
say(t.groups.length >= FULL.length && !over.length,
  `${t.groups.length} WebGPU programs, the most groups ${Math.max(0, ...t.groups.map((g) => g.groups))} (at most 4)${over.length ? `: ${over.map((g) => `${g.state} ${g.groups}`).join(', ')}` : ''}`);

const fixture = relative(join(OUT, 'control'), join(ROOT, 'tests', 'fixtures', 'bind-groups', 'folalphagrp.mjs'));
const c = table('control', [`# extend: ${fixture}`, 'standard+map+instbig+senv+atest+ds+icol+l1001+xcsm_folalphagrp_foliage']);
say(!c.ok && /exceeds maxBindGroups/.test(c.log), `CONTROL: the smooth alpha part with a group of its own is refused by Tint past maxBindGroups${c.ok ? ' (it was accepted)' : ''}`);
console.log(fail ? `programs-bind-groups: ${fail} failures` : 'ok   programs-bind-groups');
process.exit(fail ? 1 : 0);
