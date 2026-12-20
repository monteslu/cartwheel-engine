// No engine build required. Verify actual source bytes in GCC and Clang diagnostics.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {compilerDiagnostics as parse,diagnosticLimit} from '../tools/lib/compiler.mjs';
import {protocol} from '../tools/lib/cli-protocol.mjs';

const schema=protocol.response.properties.diagnostics;
assert.equal(schema.maxItems,diagnosticLimit);
assert.deepEqual(schema.items.properties.edits.items.required,['file','start','end','replacement']);
const error='main.c:2:3: error: missing expression';
const log=['fix-it:"x":{1:1-1:2}:"orphan"',
  ...Array(40).fill('other.c:4: warning: earlier warning'),
  '\x1b[31m'+error+'\x1b[0m',
  'fix-it:"C:\\\\a b\\\\file.c":{2:3-2:3}:"\\303\\251\\t\\"a\\"\\n"',
  'fix-it:"lib.c":{2:9-4:1}:""',
  'main.c:9: note: use this declaration'].join('\r\n');
const result=parse(log);
assert.equal(result.length,diagnosticLimit);
assert.equal(result[0].severity,'error');
assert.deepEqual(result[0].edits,[
  {file:'C:\\a b\\file.c',start:{line:2,byteColumn:3},end:{line:2,byteColumn:3},replacement:'é\t"a"\n'},
  {file:'lib.c',start:{line:2,byteColumn:9},end:{line:4,byteColumn:1},replacement:''}
]);
assert(result.slice(1).every(item=>!item.edits));
for(const malformed of ['"x":{1:0-1:4}:"a"','"x":{2:5-2:4}:"a"','"x":{1:2-1:4}:"\\337"','incomplete']) {
  const valid='fix-it:"x":{1:4-1:5}:"x"';
  const group=[error,valid,'fix-it:'+malformed,valid,'x:4: note: another suggestion',valid];
  const [a,b]=parse(group.join('\n'));
  assert.equal(a.edits,undefined);
  assert.equal(b.edits.length,1);
}
const [prose]=parse("x.c:2: error: did you mean 'score'?");
assert.match(prose.suggestion,/score/);
assert(!prose.edits);

let tested=0;
for(const cc of ['gcc','clang']) {
  const compile=input=>spawnSync(cc,['-fdiagnostics-parseable-fixits','-fsyntax-only','-x','c','-'],
    {input,env:{...process.env,LC_ALL:'C',GCC_COLORS:''},encoding:'utf8'});
  const source=Buffer.from('int score;\nint read_score(void){\t/* 🌲 */ return scor; }\n');
  const bad=compile(source);
  if(bad.error?.code==='ENOENT') continue;
  assert.equal(bad.status,1,bad.stderr);
  const [edit]=parse(bad.stderr).flatMap(row=>row.edits??[]);
  assert(edit,bad.stderr);
  assert.equal(edit.file,'<stdin>');
  assert.equal(edit.start.line,2);
  assert.equal(edit.end.line,2);
  assert.equal(edit.replacement,'score');
  const line=source.indexOf(10)+1;
  const start=line+edit.start.byteColumn-1,end=line+edit.end.byteColumn-1;
  assert.equal(source.subarray(start,end).toString(),'scor');
  const fixed=Buffer.concat([source.subarray(0,start),Buffer.from(edit.replacement),source.subarray(end)]);
  const good=compile(fixed);
  assert.equal(good.status,0,good.stderr);
  tested++;
  console.log('ok   '+cc+' byte range repaired the source');
}
assert(tested>0,'Install GCC or Clang to verify source edits');
