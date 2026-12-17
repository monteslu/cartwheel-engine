import {isDeepStrictEqual} from 'node:util';

export const fields='x y speed hits wall step_us west east width top height'.split(' ').map(k=>'game.'+k);
export const routes={forward:[],reverse:['left'],graze:['right'],backGraze:['left','right']};
export const frames=10;

// The wall pair is strictly between the second and third tick endpoints.
export function reference(name) {
  const buttons=routes[name==='starter'?'forward':name];
  const reverse=buttons.includes('left'),miss=buttons.includes('right');
  const speed=reverse?-96:96;
  return Array.from({length:frames},(_,i)=>{
    const tick=i+1,hit=name!=='starter' && !miss && tick>=3;
    const x=hit?(reverse?343:300):(reverse?576:64)+tick*speed;
    return [tick,x,miss?139:180,speed,Number(hit),hit?(reverse?2:1):0,16667,300,340,3,140,80];
  });
}

export function gradeCollision(traces) {
  const mismatches={};
  let geometry=true;
  for (const name of ['starter',...Object.keys(routes)]) {
    const expected=reference(name);
    for (const key of [name,name+'-repeat']) {
      const rows=traces[key];
      if (!Array.isArray(rows)||rows.length!==frames) {
        mismatches[key]={error:'Expected ten ticks'};
        geometry=false;
        continue;
      }
      for (const [i,row] of rows.entries()) {
        if (!Array.isArray(row)||row.length!==fields.length+1) {
          mismatches[key]??={frame:i+1,error:'Invalid row'};
          geometry=false;
          continue;
        }
        for (const [j,value] of expected[i].entries()) if (!isDeepStrictEqual(row[j],value)) {
          mismatches[key]??={frame:i+1,field:j?fields[j-1]:'tick',expected:value,actual:row[j]};
          if (j===3||j>=6||j===0) geometry=false;
        }
      }
    }
  }
  const pass=name=>!mismatches[name]&&!mismatches[name+'-repeat'];
  const checks=[pass('starter'),pass('forward')&&pass('reverse'),pass('graze')&&pass('backGraze'),geometry];
  return {checks,ok:checks.every(Boolean),mismatches};
}
