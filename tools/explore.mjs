// Backwards-compatible positional entry point. The same search powers cw explore.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { explore } from './lib/explore.mjs';

const [config, directory, mode] = process.argv.slice(2);
if (mode && mode !== '--timeline') throw Error('Expected --timeline');
if (!directory) throw Error('Expected PLAN.json NEW_DIRECTORY');
mkdirSync(resolve(directory, '..'), { recursive: true });
mkdirSync(directory);
const summary=await explore(config,directory,!!mode);
console.log(JSON.stringify(summary));
if (summary.count!==undefined ? summary.firstFailure || summary.generation?.passed===false : !summary.success || summary.failure ||
    (summary.recovery?.required && (summary.recovery.exhausted || summary.recovery.incomplete))) process.exitCode=1;
