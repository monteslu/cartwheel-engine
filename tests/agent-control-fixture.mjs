// Synthetic observations for both scoring protocols. No real trial data.
import {writePng} from '../tools/lib/png.mjs';
import {gradeJump,gradeRace,raceCapture} from '../tools/lib/agent-controls.mjs';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

export function controlFixture(dir,task,engine,hashes={}) {
  const report={version:1,task,engine,ok:true,errors:[]};
  function save(name,value) {
    const bytes=typeof value==='string'?value:JSON.stringify(value);
    writeFileSync(resolve(dir,name),bytes);
    hashes[name]=createHash('sha256').update(bytes).digest('hex');
  }
  function trace(name,rows) {
    const file=name+'.trace.json';
    save(file,JSON.stringify(rows)+'\n');
    return {name,sha256:hashes[file]};
  }
  if(task==='jump') {
    Object.assign(report,{takeoff:2,second:4,blocked:6,landing:9});
    report.spec={frames:11,takeoff:2,second:4,blocked:6,landing:9,edge:2,far:8,finish:11,
      input:Array.from({length:7},(_,i)=>({frame:i+1,buttons:i%2?['right','south']:['right']}))};
    report.results=['route','repeat','without-third','without-first','without-second','retry-6','retry-7','reset']
      .map((name,i)=>{
        const rows=Array.from({length:[11,11,11,2,4,9,9,10][i]},(_,t)=>{
          const tick=t+1;
          const air=i!==3 && tick>=2 && (tick<9 || (i===7 && tick===10));
          return [tick,tick,air?(tick===4 && i!==4?2:1):0,Number(!air),Number(tick===11)];
        });
        return {...trace(name,rows),goal:i<3?11:null};
      });
  } else if(task==='race') {
    const ids=Array.from({length:8},(_,i)=>i);
    report.spec={frames:13,countdown:4,lap:4,finish:ids.map(i=>6+i)};
    report.results=['headless','rendered','grid','racing',...ids.map(i=>'hold-'+i)].map((name,index)=>{
      const frames=index===2?2:index===3?5:13;
      const rows=Array.from({length:frames},(_,i)=>{
        const tick=i+1;
        const done=ids.map(id=>id===index-4 || tick<6+id?0:6+id);
        const progress=ids.map(id=>tick<=4 || id===index-4?0:done[id]?4:1);
        return [tick,Math.max(0,4-tick),...progress,...done];
      });
      if (frames===13) save(name+'.check.json',{status:Number(index>=4),stdout:index<4?'[]':'['+(index-4)+']'});
      if (index>=1 && index<=3) {
        const file=name+'.png',path=resolve(dir,file);
        writePng(path,2,1,new Uint8Array([0,0,0,255,index,50,60,255]));
        hashes[file]=createHash('sha256').update(readFileSync(path)).digest('hex');
      }
      const ticks=rows.at(-1).slice(10);
      return {...trace(name,rows),ticks,order:ids.filter(i=>ticks[i])};
    });
  }
  if (report.spec) {
    const grade=task==='jump'?gradeJump:gradeRace;
    const load=file=>JSON.parse(readFileSync(resolve(dir,file)));
    grade(report.spec,{
      replay(name,plan) {
        save(name+'.json',{...plan,project:'/offline/fixture'});
        return load(name+'.trace.json');
      },
      checkDriver:name=>load(name+'.check.json'),
      capture:name=>raceCapture(readFileSync(resolve(dir,name+'.png')),name+'.png')
    });
  }
  return report;
}
