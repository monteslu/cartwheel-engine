// An exclusive lock on a build tree, the same one scripts/lib/build-lock.sh
// takes (scripts/build.sh, build-sdk.sh, build-sdl2-cart.sh, sanitize.sh).
import { watch, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';

// Watch the parent so removal of the lock directory works across platforms.
// Notifications only wake contenders. mkdir still decides who owns the tree.
// Poll too, for missed events, unsupported filesystems and dead owners.
function waitForRelease(lock) {
  const name=basename(lock);
  return new Promise(resolve=>{
    let watcher;
    const timer=setTimeout(wake,250);
    function wake() {
      clearTimeout(timer);
      watcher?.close();
      resolve();
    }
    try {
      watcher=watch(dirname(lock),(_event,file)=>{ if(file===name) wake(); });
      watcher.on('error',()=>watcher.close());
    } catch { /* use the timer */ }
    // The owner could have finished between mkdir and installing the watch.
    if(!existsSync(lock)) wake();
  });
}

/**
 * Run fn holding an exclusive lock on a build tree. Two builds of one project
 * at once (an editor's Build while a test or a script builds, or a cart build
 * that builds the native tree for its cwpack while a native build runs) would
 * otherwise run two ninjas in one tree: they race on the same outputs and a
 * link fails now and then. The lock is a directory (mkdir is atomic) holding
 * the owner's pid; a lock whose owner is gone is taken over.
 * @template T @param {string} bdir @param {() => Promise<T>} fn @returns {Promise<T>}
 */
export async function withBuildLock(bdir, fn, log = console.log) {
  const lock = `${bdir}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  let said = false;
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), String(process.pid));
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = +readFileSync(join(lock, 'pid'), 'utf8'); } catch { /* being written */ }
      let alive = true;
      if (pid) try { process.kill(pid, 0); } catch (k) { alive = k.code === 'EPERM'; }
      if (pid && !alive) { rmSync(lock, { recursive: true, force: true }); continue; }
      if (!said) { log(`== waiting for another build of ${bdir} (pid ${pid || '?'})`); said = true; }
      await waitForRelease(lock);
    }
  }
  try { return await fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}
