import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Warm Linux replays only need to discover executables. Starting ccache
// just to print its version delays every fresh driver before Ninja starts.
export function onPath(name) {
  return process.env.PATH?.split(':').some(dir=>{
    const file=join(dir,name);
    try {
      accessSync(file,constants.X_OK);
      return statSync(file).isFile();
    } catch { return false; }
  });
}
const hasCache = process.platform==='linux' ? onPath('ccache')
  : spawnSync('ccache', ['--version'], { stdio: 'ignore' }).status === 0;
const launcher = hasCache
  ? ['-DCMAKE_C_COMPILER_LAUNCHER=ccache', '-DCMAKE_CXX_COMPILER_LAUNCHER=ccache'] : [];


// Caller owns the project's build lock. Return false on configure failure.
export async function configureProject(ROOT,dir,bdir,target,reuse,run,log) {
  const args = ['-S', ROOT, '-B', bdir, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', `-DCW_PROJECT_DIR=${dir}`, '-DCW_ENGINE_ONLY=ON', ...launcher];
  if (target !== 'native') {
    const cwpack = join(dir, '.cwbuild', 'native', 'tools', 'cwpack', 'cwpack');
    args.push(`-DCMAKE_TOOLCHAIN_FILE=${join(ROOT, 'cmake', 'cart.cmake')}`, `-DCW_CWPACK=${cwpack}`);
    if (target === 'cart') args.push('-DCW_WGPU=ON'); // the dual cart
  }
  // Ninja tracks included CMake files and CONFIGURE_DEPENDS globs. An
  // incremental replay may reuse that graph under the same project lock.
  // Settings and plugin discovery can change outside CMake's dependency list.
  const stamp = join(bdir, '.cw-configured');
  const cache = join(bdir, 'CMakeCache.txt');
  const incremental = target === 'native' && reuse &&
    !existsSync(join(dir, 'plugins'));
  const signature = () => createHash('sha256').update(JSON.stringify(args))
    .update(readFileSync(join(dir, 'project.cwproj'))).update(readFileSync(cache)).digest('hex');
  if (incremental && existsSync(stamp) && existsSync(cache) && existsSync(join(bdir, 'build.ninja')) &&
      readFileSync(stamp, 'utf8') === signature()) {
    log(`== ${target}: reuse configuration ${bdir}`);
  } else {
    rmSync(stamp, { force: true });
    log(`== ${target}: configure ${bdir}`);
    if (await run('cmake', args)) return false;
    if (incremental) writeFileSync(stamp, signature());
  }
  return true;
}
