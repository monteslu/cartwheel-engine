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
