import {createHash} from 'node:crypto';
import {realpathSync,readFileSync,statSync} from 'node:fs';
import {isAbsolute,relative,sep} from 'node:path';
import {isUtf8} from 'node:buffer';

function inside(root,file) {
  const path=relative(root,file);
  return path && !isAbsolute(path) && path!=='..' && !path.startsWith('..'+sep);
}

// A failed build may refer to generated files, #line aliases or dependencies.
// Never infer a working directory for a relative path. Preview entire groups
// or none, without turning a missing source file into a second build failure.
function previewEdits(edits,project,build) {
  if(edits.length>128) return;
  const root=realpathSync(project),generated=realpathSync(build),files=new Map();
  for(const [edit,e] of edits.entries()) {
    if(!isAbsolute(e.file)) return;
    const file=realpathSync(e.file);
    if(!inside(root,file) || inside(generated,file) || !/\.(?:c|h|inc|cc|cpp|hpp)$/i.test(file)) return;
    if(!files.has(file)) files.set(file,[]);
    files.get(file).push(edit);
  }
  const result=[];
  let budget=4<<20;
  for(const [file,indices] of files) {
    const stat=statSync(file);
    if(!stat.isFile() || stat.size>budget) return;
    const data=readFileSync(file);
    budget-=data.length;
    if(budget<0 || !isUtf8(data) || data.includes(0)) return;
    // Resolve positions in source order, including CRLF and UTF-8. A column
    // immediately after the last character is valid for an insertion.
    const ranges=indices.map(edit=>({edit}));
    const points=ranges.flatMap(range=>['start','end'].map(key=>({range,key,...edits[range.edit][key]})));
    let line=1,base=0,next=data.indexOf(10);
    for(const point of points.sort((a,b)=>a.line-b.line)) {
      while(line<point.line) {
        if(next<0) return;
        base=next+1;
        next=data.indexOf(10,base);
        line++;
      }
      let limit=next<0?data.length:next;
      if(limit>base && data[limit-1]===13) limit--;
      const offset=base+point.byteColumn-1;
      if(offset>limit || (data[offset]&0xc0)===0x80) return;
      point.range[point.key+'Byte']=offset;
    }
    const after=createHash('sha256');
    let cursor=0,previous=-1;
    for(const {edit,startByte,endByte} of ranges.sort((a,b)=>a.startByte-b.startByte)) {
      if(startByte<cursor || startByte===previous) return;
      after.update(data.subarray(cursor,startByte)).update(edits[edit].replacement);
      cursor=endByte;
      previous=startByte;
    }
    result.push({file,ranges,beforeSha256:createHash('sha256').update(data).digest('hex'),
      afterSha256:after.update(data.subarray(cursor)).digest('hex')});
  }
  return result;
}

// GCC and Clang emit C-escaped strings, including octal UTF-8 bytes.
// Never guess an edit from the spelling suggestion in a diagnostic.
const quoted=/\\([0-7]{3}|[\\tnr"])/g;
const escapes={'\\':'\\',n:'\n',r:'\r',t:'\t','"':'"'};
function unquote(value) {
  const bytes=[];
  let offset=0;
  for(const m of value.matchAll(quoted)) {
    bytes.push(Buffer.from(value.slice(offset,m.index)));
    if(m[1].length===3) {
      const byte=parseInt(m[1],8);
      if(byte>255) return;
      bytes.push(Buffer.from([byte]));
    } else bytes.push(Buffer.from(escapes[m[1]]));
    offset=m.index+m[0].length;
  }
  bytes.push(Buffer.from(value.slice(offset)));
  const data=Buffer.concat(bytes),text=data.toString('utf8');
  if(Buffer.from(text).equals(data)) return text;
}

function parseFix(line) {
  const m=/^fix-it:"((?:[^"\\]|\\(?:[0-7]{3}|[\\tnr"]))+)":\{(\d+):(\d+)-(\d+):(\d+)\}:"((?:[^"\\]|\\(?:[0-7]{3}|[\\tnr"]))*)"$/.exec(line);
  if(!m) return;
  const file=unquote(m[1]),replacement=unquote(m[6]);
  const coordinates=m.slice(2,6).map(Number);
  if(!file || replacement===undefined || !coordinates.every(n=>Number.isSafeInteger(n)&&n>0)) return;
  const [a,b,c,d]=coordinates;
  if(c<a || (c===a && d<b)) return;
  return {file,start:{line:a,byteColumn:b},end:{line:c,byteColumn:d},replacement};
}

export const diagnosticLimit=24;
export function compilerDiagnostics(output,project,build) {
  const errors=[],others=[];
  let current,invalid;
  for(const raw of output.split(/\r?\n/)) {
    const row=raw.replace(/\x1b\[[0-9;]*m/g,'');
    if(row.startsWith('fix-it:')) {
      if(!current || invalid) continue;
      const edit=parseFix(row);
      if(!edit) {
        // A multi-edit correction is useful only as a complete group.
        delete current.edits;
        invalid=true;
      } else (current.edits??=[]).push(edit);
      continue;
    }
    const m=/^(.+?):(\d+):(?:(\d+):)? (fatal error|error|warning|note): (.+)$/.exec(row);
    if(!m) continue;
    const [,file,line,column,severity,message]=m;
    const replacement=/did you mean ['‘\x60"]([^'’\x60"]+)['’\x60"]/.exec(message)?.[1];
    const suggestion=replacement?'Check the spelling against '+replacement
      : /No such file or directory|file not found/.test(message)?'Check the include path and fetched dependencies'
      : /implicit declaration/.test(message)?'Look up the declaration with cw docs and include its header'
      : undefined;
    current={file,line:+line,column:column?+column:undefined,severity,message,suggestion};
    invalid=false;
    const target=severity.endsWith('error')?errors:others;
    if(target.length<diagnosticLimit) target.push(current);
  }
  const rows=[...errors,...others].slice(0,diagnosticLimit);
  if(project && build) for(const row of rows) if(row.edits) {
    try {
      const preview=previewEdits(row.edits,project,build);
      if(preview) row.preview=preview;
    } catch { /* source changed or became unavailable */ }
  }
  return rows;
}
