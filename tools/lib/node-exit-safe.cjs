// Preloaded into every Node process a test run starts (NODE_OPTIONS --require, set by tools/lib/node-exit.mjs): turns
// off V8's concurrent Sparkplug compiler, so process.exit() cannot deadlock. See tools/lib/node-exit.mjs.
// (CommonJS: --require runs it before the main module, ESM or not, and it costs no ESM loader start.)
require('node:v8').setFlagsFromString('--no-concurrent-sparkplug');
