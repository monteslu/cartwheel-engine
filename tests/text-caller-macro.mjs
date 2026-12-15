// A debug build of a game compiles cw_r2d_text with a style written in the call. Without NDEBUG the header wraps
// cw_r2d_text in a macro that notes the caller's file and line (the `text` request); it took four named arguments, and
// the commas of `&(cw_text_style){ .size = 20, .color = c }` are arguments to the preprocessor (braces do not group
// them), so any such call failed to compile in a debug build ("macro cw_r2d_text passed 5 arguments, but takes just
// 4"). The macro is variadic now. This compiles one such call against the public headers without NDEBUG (syntax only,
// no GPU); the control puts the four-argument macro back and must fail to compile.
//   node tests/text-caller-macro.mjs
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = `#include "cartwheel/render2d.h"
#ifdef OLD_MACRO
#undef cw_r2d_text
#define cw_r2d_text(f, s, p, st) (cw__text_caller(__FILE__, __LINE__), cw_r2d_text(f, s, p, st))
#endif
cw_text_metrics draw(cw_font f) {
  return cw_r2d_text(f, "text", (cw_vec2){ 12, 140 }, &(cw_text_style){ .size = 14, .color = cw_hex(0xffffffff), .outline_width = 2 });
}
`;
const cc = (defs) => spawnSync(process.env.CC || 'cc', ['-std=c11', '-fsyntax-only', '-UNDEBUG', ...defs, '-I', join(ROOT, 'include'), '-I', join(ROOT, 'deps', 'three.c', 'include'), '-x', 'c', '-'],
  { input: SRC, encoding: 'utf8' });
let fail = 0;
const a = cc([]);
const ok = a.status === 0;
console.log(`${ok ? 'ok  ' : 'FAIL'} a debug build compiles cw_r2d_text with a style written in the call${ok ? '' : ': ' + a.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
if (!ok) fail++;
const c = cc(['-DOLD_MACRO']);
const caught = c.status !== 0 && /cw_r2d_text.*passed \d+ arguments|too many arguments provided to function-like macro/.test(c.stderr);
console.log(`${caught ? 'ok  ' : 'FAIL'} control, the four-argument macro: the same call does not compile${caught ? '' : ': ' + (c.status === 0 ? 'it compiled' : c.stderr.trim().split('\n').slice(0, 2).join(' | '))}`);
if (!caught) fail++;
console.log(fail ? `text-caller-macro: ${fail} failures` : 'ok   text-caller-macro');
process.exit(fail ? 1 : 0);
