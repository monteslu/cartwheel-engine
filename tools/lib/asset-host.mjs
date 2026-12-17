import { delimiter, dirname, join } from 'node:path';
import { read, root, sdk } from './playtest.mjs';

// Resolve libraries bundled with the desktop SDK for this subprocess only.
export function assetHostEnv() {
  const env={...process.env};
  if(sdk && ['win32','darwin'].includes(process.platform)) {
    const dirs=new Set(read(join(root,'manifest.json')).runtime.map(path=>join(root,dirname(path))));
    const key=process.platform==='darwin'?'DYLD_LIBRARY_PATH':
      Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';
    env[key]=[...dirs,env[key]].filter(Boolean).join(delimiter);
  }
  return env;
}
