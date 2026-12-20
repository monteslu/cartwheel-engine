// No engine build required. Verify actual source bytes in GCC and Clang diagnostics.
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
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

const dir=mkdtempSync(join(tmpdir(),'cw-edits-'));
try {
  const project=join(dir,'project'),build=join(project,'build'),src=join(project,'main.c');
  mkdirSync(build,{recursive:true});
  const text='🌲 alpha\r\nbeta\r\nend';
  const hash=data=>createHash('sha256').update(data).digest('hex');
  writeFileSync(src,text);
  const fix=(path,span,replacement='')=>'fix-it:'+JSON.stringify(path)+':{'+span+'}:'+JSON.stringify(replacement);
  const preview=(...lines)=>parse([error,...lines].join('\n'),project,build)[0].preview;
  const a=fix(src,'2:1-3:1'),b=fix(src,'1:6-1:11','omega'),c=fix(src,'3:4-3:4','!');
  const [group]=preview(a,b,c);
  assert.equal(group.beforeSha256,hash(text));
  assert.equal(group.afterSha256,hash('🌲 omega\r\nend!'));
  assert.deepEqual(group.ranges,[{edit:1,startByte:5,endByte:10},{edit:0,startByte:12,endByte:18},{edit:2,startByte:21,endByte:21}]);
  assert.equal(readFileSync(src,'utf8'),text);
  const header=join(project,'game.h');
  writeFileSync(header,'int x;');
  const multi=preview(b,fix(header,'1:5-1:6','y'));
  assert.equal(multi.length,2);
  assert.equal(multi[1].afterSha256,hash('int y;'));
  for(const span of ['1:2-1:3','1:12-1:12','4:1-4:1','1:6-1:6','1:7-1:8','1:1-2:1'])
    assert.equal(preview(b,fix(src,span)),undefined,span);
  const outside=join(dir,'outside.h'),generated=join(build,'generated.c');
  for(const path of [outside,generated]) writeFileSync(path,text);
  const bad=[outside,generated,join(project,'missing.h'),'main.c'];
  if(process.platform!=='win32') {
    const link=join(project,'linked.c');
    symlinkSync(outside,link);
    bad.push(link);
  }
  for(const path of bad) assert.equal(preview(b,fix(path,'1:1-1:1')),undefined,path);
  writeFileSync(src,text+'!');
  assert.notEqual(preview(a,b,c)[0].beforeSha256,group.beforeSha256);
  console.log('ok   complete edit groups, offsets, hashes, CRLF, UTF-8, overlaps and project scope');
} finally { rmSync(dir,{recursive:true,force:true}); }
