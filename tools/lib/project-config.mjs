import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync, existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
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
  const sdk=join(ROOT,'lib/cmake/cartwheel');
  const installed=existsSync(join(sdk,'cartwheel-sdk-info.cmake'));
  // A stable source directory lets CMake reconfigure after moving the SDK.
  // Keep this driver under the game's build lock.
  const source=installed?join(bdir,'driver'):ROOT;
  if(installed) {
    const file=join(source,'CMakeLists.txt');
    const driver=['cmake_minimum_required(VERSION 3.20)','project(CartwheelGame LANGUAGES C CXX)',
      'find_package(cartwheel REQUIRED CONFIG)','add_subdirectory("${CW_PROJECT_DIR}" project)',''].join('\n');
    mkdirSync(source,{recursive:true});
    if(!existsSync(file) || readFileSync(file,'utf8')!==driver) writeFileSync(file,driver);
  }
  const args = ['-S', source, '-B', bdir, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', `-DCW_PROJECT_DIR:PATH=${dir}`, ...launcher];
  if(installed) {
    args.push(`-Dcartwheel_DIR:PATH=${sdk}`);
    if(process.platform==='win32') args.push(`-DCMAKE_TOOLCHAIN_FILE=${join(ROOT,'cmake/export/windows-x64.cmake')}`);
  } else args.push('-DCW_ENGINE_ONLY=ON');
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
