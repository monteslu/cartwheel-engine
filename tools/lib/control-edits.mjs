// Break an input record into independent changes against the failing
// recording's state at that frame. A missing record means "keep holding".
// Text and wheel impulses only live for one frame.
import {isDeepStrictEqual as equal} from 'node:util';
import {nativeAxisNames,scancodes,wheelOf} from './input-script.mjs';

// Script entries replace the entire persistent state. Keep each value's
// first uninterrupted frame even when a later entry changes another device.
// These are requests before native quantization, routing and dead zones.
export function heldControls(entry,previous={}) {
  const held=Object.create(null);
  const set=(name,value)=>{
    held[name]=equal(previous[name]?.value,value) ? previous[name] : {value,since:entry.frame};
  };
  for(const code of scancodes(entry.keys)) set('keys.'+code,true);
  for(const name of ['', 'pad2','pad3','pad4']) {
    const pad=name?entry[name]:entry;
    if(!pad) continue;
    const prefix=name?name+'.':'';
    if(name) set(prefix+'connected',true);
    for(const button of pad.buttons??[]) set(prefix+'buttons.'+button,true);
    for(const axis of nativeAxisNames(!!name)) {
      const value=pad.axes?.[axis];
      if(value) set(prefix+'axes.'+axis,value);
    }
  }
  if(entry.mouse) {
    set('mouse.x',entry.mouse.x);
    set('mouse.y',entry.mouse.y);
    for(const button of entry.mouse.buttons??[]) set('mouse.buttons.'+button,true);
  }
  for(const {id,x,y} of entry.touches??[]) {
    set('touches.'+id+'.down',true);
    set('touches.'+id+'.x',x);
    set('touches.'+id+'.y',y);
  }
  return held;
}

function split(edit,held) {
  const {frame,before,after}=edit;
  const start=before??{...held,frame};
  if(!before) { delete start.text; delete start.wheel; }
  const parts=[];
  function change(control,from,to,set) {
    if(!equal(from,to)) parts.push({frame,control,from:from??null,to:to??null,set,start,edit});
  }
  function buttons(name,a,b,device,key='buttons',code=v=>v) {
    const map=list=>new Map((list??[]).map(v=>[code(v),v]));
    const left=map(a),right=map(b);
    for(const id of new Set([...left.keys(),...right.keys()])) {
      change(name+'.'+(right.get(id)??left.get(id)),left.has(id),right.has(id),record=>{
        const target=device(record),values=map(target[key]);
        if(right.has(id)) values.set(id,right.get(id));
        else values.delete(id);
        target[key]=[...values.values()];
      });
    }
  }
  if(after) {
    buttons('keys',start.keys,after.keys,r=>r,'keys',v=>scancodes([v])[0]);
    for(const pad of ['', 'pad2','pad3','pad4']) {
      const device=r=>pad?r[pad]:r;
      const a=device(start), b=device(after), prefix=pad?pad+'.':'';
      // A connection/disconnection has to carry the whole device.
      if(!a || !b) {
        change(pad,a,b,r=>{ if(b) r[pad]=b; else delete r[pad]; });
        continue;
      }
      buttons(prefix+'buttons',a.buttons,b.buttons,device);
      for(const axis of pad?['lx','ly']:['lx','ly','rx','ry','lt','rt']) {
        const value=b.axes?.[axis]??0;
        change(prefix+'axes.'+axis,a.axes?.[axis]??0,value,r=>(device(r).axes??={})[axis]=value);
      }
    }
    if(start.mouse && after.mouse) {
      buttons('mouse.buttons',start.mouse.buttons,after.mouse.buttons,r=>r.mouse);
      for(const k of ['x','y']) change('mouse.'+k,start.mouse[k],after.mouse[k],r=>r.mouse[k]=after.mouse[k]);
    } else change('mouse',start.mouse,after.mouse,r=>{ if(after.mouse) r.mouse=after.mouse; else delete r.mouse; });
    const touches=r=>new Map((r.touches??[]).map(t=>[t.id,t]));
    const a=touches(start), b=touches(after);
    for(const id of new Set([...a.keys(),...b.keys()])) {
      change('touches.'+id,a.get(id),b.get(id),r=>{
        const active=touches(r);
        if(b.has(id)) active.set(id,b.get(id)); else active.delete(id);
        r.touches=[...active.values()];
      });
    }
    for(const k of ['x','y']) {
      const value=wheelOf(after.wheel)?.[k]??0;
      change('wheel.'+k,wheelOf(start.wheel)?.[k]??0,value,r=>r.wheel={...wheelOf(r.wheel),[k]:value});
    }
    change('text',start.text,after.text,r=>{ if(after.text) r.text=after.text; else delete r.text; });
  }
  // A deletion or an explicit restatement may itself matter when earlier
  // edits change what is held. Keep that operation atomic.
  if(!parts.length) parts.push({frame,control:'record',from:before,to:after,edit});
  for(const part of parts) part.count=parts.length;
  return parts;
}

export function controlEdits(input,changes) {
  let cursor=0,held={};
  return changes.flatMap(edit=>{
    while(cursor<input.length && input[cursor].frame<edit.frame) held=input[cursor++];
    return split(edit,held);
  });
}

// Keep the original representation for intact edits, including scancode
// aliases and the distinction between deleting and releasing a record.
export function records(parts) {
  const edits=[];
  for(let i=0;i<parts.length;) {
    const first=parts[i];
    let j=i+1;
    while(j<parts.length && parts[j].frame===first.frame) j++;
    if(!first.control) edits.push(first);
    else if(j-i===first.count) edits.push(first.edit);
    else {
      const after=structuredClone(first.start);
      for(let k=i;k<j;k++) parts[k].set(after);
      edits.push({...first.edit,after});
    }
    i=j;
  }
  return edits;
}

// Unlike deleting a frame (keep holding), removing the last active control
// leaves a release. Try disconnecting a device before editing its contents.
export function* simplerInputs(event) {
  const {frame}=event;
  const before={frame};
  for(const device of ['pad2','pad3','pad4','mouse']) if(event[device]) {
    const after={...event};
    delete after[device];
    yield {control:device,after};
    before[device]=device==='mouse'?{x:0,y:0}:{};
  }
  const parts=split({frame,before,after:event},{});
  for(const part of parts) {
    if(part.control==='record') continue;
    const after=structuredClone(before);
    for(const other of parts) if(other!==part) other.set(after);
    yield {control:part.control,after};
  }
}

// Preserve setup events before start. Callers choose what must reproduce
// and count every simulation against their own reduction budget.
export async function reduceInputs(input,start,test,available,byControl) {
  const removed=[];
  let complete=false;
  sweep: for (;;) {
    let changed=false;
    for(let i=start;i<input.length;) {
      if(!available()) break sweep;
      const smaller=input.slice();
      const [event]=smaller.splice(i,1);
      if(await test(smaller)) {
        input=smaller;
        if(!byControl) { i=start; continue; }
        changed=true;
        continue;
      }
      if(byControl) for(const {control,after} of simplerInputs(event)) {
        if(!available()) break sweep;
        const candidate=input.slice();
        candidate[i]=after;
        if(await test(candidate)) {
          input=candidate;
          removed.push({frame:event.frame,control});
          changed=true;
          break;
        }
      }
      i++;
    }
    if(!changed || input.length===start) { complete=true; break; }
  }
  return {input,complete,removedControls:byControl?removed:undefined};
}

// Walk event boundaries only. Text and wheel expire after one frame even
// when the next persistent control change is millions of ticks away.
export function previewBranch(input,prefix,tail,frames) {
  let i=0,j=0,held={},changedFrames=0,first=null,lastFrame=null;
  while(i<input.length && input[i].frame<=prefix) held=heldControls(input[i++],held);
  const retained=i;
  let entry=held,reference=held;
  const impulse=e=>{
    const w=wheelOf(e?.wheel);
    return {text:e?.text||null,wheel:w?.x||w?.y?w:null};
  };
  for(;;) {
    const frame=Math.min(input[i]?.frame??Infinity,tail[j]?.frame??Infinity);
    if(frame>frames) break;
    const a=tail[j]?.frame===frame?tail[j++]:null;
    const b=input[i]?.frame===frame?input[i++]:null;
    if(a) entry=heldControls(a,entry);
    if(b) reference=heldControls(b,reference);
    const keys=new Set([...Object.keys(entry),...Object.keys(reference)]);
    const controls=[...keys].filter(k=>!equal(entry[k]?.value,reference[k]?.value));
    const x=impulse(a),y=impulse(b);
    if(!controls.length && equal(x,y)) continue;
    first??={frame,controls:controls.map(key=>({key,entry:entry[key]??null,reference:reference[key]??null})),
      ...(equal(x,y)?{}:{impulses:{entry:x,reference:y}})};
    lastFrame=controls.length?Math.min(input[i]?.frame??Infinity,tail[j]?.frame??Infinity,frames+1)-1:frame;
    changedFrames+=lastFrame-frame+1;
  }
  return {prefix,frames,held,retained,replaced:i-retained,inserted:j,changedFrames,first,lastFrame};
}
