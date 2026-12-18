// Build the scripted web port and a separate, untouched native baseline.
// This helper belongs to the reviewer. The participant gets only "prepare".
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {buildBevy} from '../../tools/lib/agent-replay.mjs';
import {preparePickups} from '../../tools/lib/agent-pickup-project.mjs';

const [dir,...extra]=process.argv.slice(2);
if(!dir||extra.length) throw Error('Usage: node tests/agent-bevy/web.mjs NEW_DIRECTORY');
const out=resolve(dir),project=join(out,'project'),site=join(out,'site');
const target=resolve(process.env.CARGO_TARGET_DIR||join(project,'target'));
mkdirSync(out);
preparePickups(project,'bevy',true);
const native=buildBevy(project,out,'baseline');
for(const file of ['Cargo.toml','Cargo.lock','lib.rs'])
  copyFileSync(join('tests/agent-bevy/web',file),join(project,file==='lib.rs'?'src/lib.rs':file));
const messages=execFileSync('cargo',['rustc','--offline','--locked','--lib','--release','--target','wasm32-unknown-unknown',
  '--message-format=json','--target-dir',target],{cwd:project,encoding:'utf8',maxBuffer:32<<20});
const artifact=messages.trim().split('\n').map(line=>JSON.parse(line)).find(row=>
  row.reason==='compiler-artifact' && row.target.name==='cw_replay' && row.target.crate_types.includes('cdylib'));
const wasm=artifact?.filenames.find(file=>file.endsWith('.wasm'));
if(!wasm) throw Error('Missing Bevy web library');
execFileSync('wasm-bindgen',['--target','web','--out-dir',site,'--out-name','pickup',wasm]);
copyFileSync('tests/agent-bevy/web/player.mjs',join(site,'player.mjs'));
const html=readFileSync('tests/agent-web/index.html','utf8')
  .replace('body{margin:0}','body{margin:0;background:#102038}canvas{display:block;width:100%;height:auto}')
  .replace('<script src="./game.js">','<script type="module" src="./player.mjs">');
writeFileSync(join(site,'index.html'),html);
console.log(JSON.stringify({site,native}));
