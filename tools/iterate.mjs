import { iterationLog } from './lib/iteration-log.mjs';
import { compilerDiagnostics } from './lib/compiler.mjs';
// One JSON request per line. Keep engine state alive across C edits and build failures.
// node tools/iterate.mjs build/native samples/hot_demo_hot.so
import { createInterface } from 'node:readline';
import { resolve, join, basename } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch } from './lib/channel.mjs';
import { enterGpuSandbox } from './lib/gpu-sandbox.mjs';

const [dir, name, option, output, ...extra] = process.argv.slice(2);
const replay=name==='--replay', recording=option==='--record' && !replay;
const mode=!replay && option==='--render';
const valid=replay ? option && !output : recording ? output : (!option || mode) && !output;
if (!name || !valid || extra.length)
  throw Error('Expected BUILD MODULE [--render | --record DIR] or BUILD --replay DIR');
if (mode) await enterGpuSandbox();
const build = resolve(dir), host = join(build, 'cwhot');
const module = replay ? undefined : resolve(build, name);
const edit = module?.replace(/_hot\.so$/, '_edit.so');
if (!replay && edit === module) throw Error('Expected an app_hot.so module');
const report = join(build, 'iteration');
mkdirSync(report, { recursive: true });
const env = { CW_HOT_MANUAL: '1', CW_START_PAUSED: '1', CW_FRAMES: '2147483647', CW_WORKERS: '0' };
if (!mode) Object.assign(env, { CW_SIMULATE: '1', SDL_VIDEODRIVER: 'dummy', SDL_AUDIODRIVER: 'dummy' });
if (!replay) {
  const binary = module.slice(0, -'_hot.so'.length);
  for (const [key, suffix] of [['CW_ASSETS','.assets'], ['CW_PAK','.cwpak']])
    if (!process.env[key] && existsSync(binary + suffix)) env[key] = binary + suffix;
}
const send = value => console.log(JSON.stringify(value));
let app, digest, programs, sequence = 0;
async function close() {
  if (!app) return;
  app.child.kill('SIGTERM');
  await app.close();
  app = undefined;
}

let log;
function validate(input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('Expected an iteration request object');
  const {rebuild,restart,commands=[],steps=0,fields=[],expect={}}=input;
  if (!Array.isArray(commands) || !Array.isArray(fields) || !Number.isSafeInteger(steps) || steps<0 || steps>100000)
    throw Error('Expected commands and fields arrays, and steps in 0..100000');
  if (!expect || typeof expect!=='object' || Array.isArray(expect) || (restart!==undefined && typeof restart!=='boolean'))
    throw Error('Expected an object for expect and a boolean for restart');
  if (log && commands.some(c=>typeof c!=='string' || /^(hot_code|hot_reload|pause|resume|step|quit)\b/.test(c.trim())))
    throw Error('Use rebuild, restart and steps for recorded sessions');
  if (rebuild !== undefined && typeof rebuild !== 'boolean' && rebuild !== 'programs')
    throw Error('rebuild must be boolean or "programs"');
}

async function request(entry) {
  const {rebuild,restart,commands=[],steps=0,fields=[],expect={}}=entry.request;
  const result = { ok: true };
  const codeOnly = app && !restart && rebuild === true;
  const path = codeOnly ? edit : module;
  if (rebuild && !replay) {
    const target = basename(path, '.so');
    const t = performance.now();
    const proc = spawnSync('cmake', ['--build', build, '--target', target], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', GCC_COLORS: '' }, maxBuffer: 32*1024*1024
    });
    result.buildMs = performance.now()-t;
    if (proc.status !== 0) {
      const file = join(report, 'build-' + process.pid + '-' + (++sequence) + '.log');
      const output = [proc.stdout, proc.stderr, proc.error?.message].filter(Boolean).join('\n');
      writeFileSync(file, output);
      const diagnostics = compilerDiagnostics(output,resolve(import.meta.dirname,'..'),build);
      return { ...result, ok: false, phase: 'compile', log:file, diagnostics, error: diagnostics.length ? undefined : output.slice(-600) };
    }
  }
  if (restart) await close();
  const staged=log ? log.stage(entry,path,!app) : path;
  if (!app || rebuild) {
    const next = log ? entry.module : createHash('sha256').update(readFileSync(path)).digest('hex');
    if (!app) {
      if (!mode && !readFileSync(host).includes('CW_SIMULATE')) throw Error('Rebuild cwhot with simulation support');
      app = await launch(host, [staged], env);
      // The socket may connect during initialization. Do not race the
      // automatic first tick when the first request is a step.
      if (log) {
        const deadline=performance.now()+30000;
        while (!(await app.call('status')).paused)
          if (performance.now()>deadline) throw Error('Waiting for the startup pause timed out');
      }
    } else if (next !== digest) {
      result.reload = await app.call(log || codeOnly
        ? (codeOnly ? 'hot_code ' : 'hot_reload ') + JSON.stringify(staged) : 'hot_reload');
      if (result.reload.error) return { ...result, ok: false, phase: 'reload' };
    }
    digest = next;
    if (!codeOnly) programs = next;
  }
  if (commands.length) {
    result.replies = [];
    for (const command of commands) {
      const reply = await app.call(command);
      result.replies.push(reply);
      if (reply.error) return { ...result, ok: false, phase: 'command', command };
    }
  }
  if (steps) {
    const step = await app.call('step ' + steps);
    if (step.error) throw Error(step.error);
  }
  const keys = [...new Set([...fields, ...Object.keys(expect), ...(log?['cw.tick']:[])])];
  if (keys.length) {
    result.state = await app.call('fields ' + keys.join(' '));
    result.failed = keys.filter(k => !Object.hasOwn(result.state, k) ||
      (Object.hasOwn(expect, k) && result.state[k] !== expect[k]));
    result.ok = !result.failed.length;
    if (!result.ok) result.expected = expect;
  }
  return result;
}

try {
  if (recording || replay) log=iterationLog({dir:replay?option:output,replay,host,env});
  if (replay) {
    for (const [index,entry] of log.entries.entries()) {
      validate(entry.request);
      const result=await request(entry);
      log.commit(entry,{...result,digest,programs},index);
    }
    send({ok:true,verified:log.entries.length,digest,programs});
  } else {
    for await (const line of createInterface({ input: process.stdin })) {
      const start = performance.now();
      let reply, entry;
      try {
        const input=JSON.parse(line);
        validate(input);
        entry={request:input};
        reply=await request(entry);
        // Failed compilation never touched the game. A failed assertion
        // or scene command did, so it must be reproduced on replay.
        if (log && reply.phase!=='compile') {
          log.commit(entry,{...reply,digest,programs});
          reply.index=log.entries.length-1;
        }
      } catch (err) {
        if (log && entry) throw err;
        reply = { ok: false, error: err.message };
      }
      send({ ...reply, digest, programs, elapsedMs: performance.now() - start });
    }
  }
} catch (error) {
  send({ok:false,code:error.code??'SESSION_ERROR',error:error.message,...error.details});
  process.exitCode=1;
} finally {
  try { await close(); } finally { log?.close(); }
}
