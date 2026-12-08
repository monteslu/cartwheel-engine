// Every checked-in program table holds each clustered-light state with its twin: "cluster" (a clustered light of the
// scene casts a shadow) and "clusterns" (none does) are one scene's, and the engine switches every lit material
// between them at run time (src/render/lighting.c), so a table with one and not the other skips the scene's lit draws
// on the switch. tools/programs.mjs adds the twins on every regeneration (even where the variant closure is off) and
// fails one that ends without them; this checks the manifests as they are checked in, with no GPU and no capture.
// A manifest line "# twins: off" exempts a table.
// CONTROL that must fail: a manifest of a clustered state without its twin is reported.
//
//   node tests/programs-twins.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { featureOrder, twins } from '../tools/lib/program-closure.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THREE = process.env.CW_THREE_DIR ? resolve(process.env.CW_THREE_DIR) : join(ROOT, 'deps', 'three.c');
const order = featureOrder(readFileSync(join(THREE, 'src', 'gen', 'programs.h'), 'utf8'));
const statesOf = (text) => text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
const lacking = (text) => (/^#\s*twins:\s*off\b/m.test(text) ? [] : twins(statesOf(text), order));

let failed = 0;
const manifests = execFileSync('git', ['-C', ROOT, 'ls-files', '*programs/*.txt'], { encoding: 'utf8' }).split('\n').filter(Boolean);
let clustered = 0;
for (const m of manifests) {
  const text = readFileSync(join(ROOT, m), 'utf8');
  if (/xcluster/.test(text)) clustered++;
  const lack = lacking(text);
  if (lack.length) {
    failed++;
    console.log(`FAIL ${m}: ${lack.length} clustered state(s) without their twin (regenerate: node tools/programs.mjs --table ${m}):\n  ${lack.slice(0, 8).join('\n  ')}${lack.length > 8 ? '\n  ...' : ''}`);
  }
}
if (!clustered) { failed++; console.log('FAIL no checked-in table has a clustered state: the check saw nothing'); }
// the control: a clustered state alone
const control = lacking('standard+l0001+xcluster_csm\n');
if (control.join() !== 'standard+l0001+xclusterns_csm') { failed++; console.log(`FAIL control: a lone cluster state reported ${JSON.stringify(control)}, not its clusterns twin`); }
console.log(failed ? `programs-twins: ${failed} failure(s)` :
  `ok   programs-twins (${manifests.length} tables, ${clustered} with clustered states, every one with its twins; control: a lone cluster state is reported)`);
process.exit(failed ? 1 : 0);
