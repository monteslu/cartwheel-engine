// Node 24 can hang forever inside process.exit(). Seen on CI's runners (Node 24.22) in world-static, csm-key and
// ssr-mask, every time with the same stacks (tools/lib/gate-watchdog.mjs's dumps):
//   - the main thread is in node::Environment::Exit -> NodePlatform::Shutdown -> WorkerThreadsTaskRunner::Shutdown,
//     joining V8's worker threads (uv_thread_join);
//   - one worker is in a concurrent Sparkplug (baseline) compile job, ConcurrentBaselineCompiler::JobDispatcher::Run ->
//     BaselineCompiler::Build -> HeapAllocator::AllocateRawWithRetryOrFailSlowPath ->
//     CollectionBarrier::AwaitCollectionBackground: its allocation needs a garbage collection, which only the main
//     thread runs, and the main thread is waiting for it to end. Neither ever does.
// A script's last moments (decoding and comparing its pictures) make many functions hot at once, so a Sparkplug batch
// is often in flight when it calls process.exit; with the heap near its limit the batch's allocation waits for a GC.
// Hundreds of test scripts end with process.exit.
//
// The fix: no concurrent Sparkplug in test processes (--no-concurrent-sparkplug: Sparkplug still compiles, on the
// main thread, in batches, so no worker ever waits on it). The flag is not allowed in NODE_OPTIONS, so exitSafe()
// turns it off in this process and adds a preload to NODE_OPTIONS (tools/lib/node-exit-safe.cjs) that turns it off in
// every Node process started from it, however it is started ('node', process.execPath, by any tool in between).
// tests/ci.mjs and tests/gate.mjs call it first thing. Gate node-exit-safe checks it with gdb.
// CW_TEST_EXIT_SAFE=0: left as Node has it (the gate's control).
import { setFlagsFromString } from 'node:v8';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT_SAFE_PRELOAD = join(dirname(fileURLToPath(import.meta.url)), 'node-exit-safe.cjs');
const preloadOption = `--require="${EXIT_SAFE_PRELOAD}"`;

/** concurrent Sparkplug off here and in every Node process started with `env` (default this process's own) */
export function exitSafe(env = process.env) {
  if (process.env.CW_TEST_EXIT_SAFE === '0') return env;
  setFlagsFromString('--no-concurrent-sparkplug');
  if (!(env.NODE_OPTIONS || '').includes(EXIT_SAFE_PRELOAD)) env.NODE_OPTIONS = [env.NODE_OPTIONS, preloadOption].filter(Boolean).join(' ');
  return env;
}
