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
export function compilerDiagnostics(output) {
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
  return [...errors,...others].slice(0,diagnosticLimit);
}
