// A seat can share a physical button with another action. Keep the alternatives
// and identify shared bindings so a planner can choose the most specific one.
import { scancodes } from './input-script.mjs';

function inputs(binding,{pads,devices}) {
  const [type,key]=binding.split(':');
  if (type==='key' && (devices & 1)) {
    try { scancodes([key]); } catch { return []; }
    return [{keys:[key]}];
  }
  const choices=[];
  for (let i=0;i<4;i++) {
    if (!(pads & (1<<i))) continue;
    let input;
    if (type==='pad') {
      const aliases={lstick:'l3',rstick:'r3',lshoulder:'l',rshoulder:'r'};
      input={buttons:[aliases[key]??key]};
    } else if (type==='axis') {
      const match=/^(lx|ly|rx|ry|lt|rt)([+-])(?:@.*)?$/.exec(key);
      if (!match || (i && !['lx','ly'].includes(match[1]))) continue;
      input={axes:{[match[1]]:match[2]==='+'?1:-1}};
    } else continue;
    choices.push(i?{['pad'+(i+1)]:input}:input);
  }
  return choices;
}

export function actionInputs(controls) {
  const shared=new Map();
  for (const action of controls.actions) {
    action.choices=action.bindings.flatMap(binding=>inputs(binding,controls).map(input=>{
      const key=JSON.stringify(input);
      if (!shared.has(key)) shared.set(key,new Set());
      shared.get(key).add(action.name);
      return {binding,input};
    }));
  }
  for (const action of controls.actions) {
    for (const choice of action.choices)
      choice.alsoBound=[...shared.get(JSON.stringify(choice.input))].filter(name=>name!==action.name);
    action.choices.sort((a,b)=>a.alsoBound.length-b.alsoBound.length);
  }
  return controls;
}

// Catalogue choices each describe one key, button or axis on a single device.
// Keep secondary pad fields nested. Two values on the same axis cannot coexist.
function pair(a,b) {
  const result={...a,...b};
  for (const field of Object.keys(a)) {
    if (!Object.hasOwn(b,field)) continue;
    if (field==='keys' || field==='buttons') {
      const values=[...a[field],...b[field]];
      if (field==='buttons' && [['up','down'],['left','right']].some(d=>d.every(k=>values.includes(k)))) return;
      result[field]=values;
    } else if (field==='axes') {
      if (Object.keys(a.axes).some(k=>Object.hasOwn(b.axes,k))) return;
      result.axes={...a.axes,...b.axes};
    } else if (/^pad[234]$/.test(field)) {
      result[field]=pair(a[field],b[field]);
      if (!result[field]) return;
    } else return;
  }
  return result;
}

export const maxPairInputs=64;
export function discoveredInputs(catalogue,pairs) {
  const seen=new Set(),inputs=[];
  for (const entry of catalogue) {
    const input=entry?.choices?.[0]?.input;
    if (!input) continue;
    const key=JSON.stringify(input.keys?{keys:scancodes(input.keys)}:input);
    if (seen.has(key)) continue;
    seen.add(key);
    inputs.push(input);
  }
  if (pairs) {
    const count=inputs.length;
    if (count>maxPairInputs) throw Error('Pair discovery supports up to '+maxPairInputs+' distinct inputs');
    for (let i=0;i<count;i++) for (let j=i+1;j<count;j++) {
      const combined=pair(inputs[i],inputs[j]);
      if (combined) inputs.push(combined);
    }
  }
  return inputs;
}
