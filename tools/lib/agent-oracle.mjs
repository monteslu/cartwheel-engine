import { createHash } from 'node:crypto';

export const repairRoutes={
  overlap:[[1,'right'],[33],[140,'right'],[204],[222,'right'],[300],[600,'left']],
  reverse:[[1,'right'],[97],[220,'left'],[304],[440,'left'],[510]],
  timeout:[[1,'left'],[40], [60,'left','right'], [560,'right'],[601,'left']]
};

// Geometry is a 32 px player, 8 px radius pickups and a 4 px step.
// Compute contacts from the route, independent of either game's reported x.
export function expected(input,centers,starter=false) {
  const changes=new Map(input.map(e=>[e.frame,e.buttons]));
  let x=64, buttons=[],score=0;
  const collected=new Set();
  return Array.from({length:620},(_,index)=>{
    const frame=index+1;
    buttons=changes.get(frame)??buttons;
    if (frame<=600) {
      x=Math.min(624,Math.max(16,x+4*(buttons.includes('right')-buttons.includes('left'))));
      for (const center of centers) if (Math.abs(x-center)<=24) {
        if (starter || !collected.has(center)) score++;
        collected.add(center);
      }
    }
    return [frame,x,Math.max(0,600-frame),score];
  });
}

// Expected final state and exact bytes hashed by the two pickup graders.
// Recompute every row offline, including the two timeout controls per seed.
export function pickupResults(report) {
  const seeded=report.task==='pickups';
  function result(name,input,seed,pickup) {
    const rows=expected(input,seeded?[pickup]:[192,448],report.mode==='starter');
    if(seeded) for(const row of rows) row.push(pickup);
    const sha256=createHash('sha256').update(JSON.stringify(rows)+'\n').digest('hex');
    return {name,sha256,mismatches:{},final:rows.at(-1),
      ...(seeded?{seed,pickup,collected:rows.find(r=>r[3]>0)?.[0]??null}:{})};
  }
  if(!seeded) return Object.entries(repairRoutes).map(([name,events])=>
    result(name,events.map(([frame,...buttons])=>({frame,buttons}))));
  const routes=report.seeds.map((seed,i)=>result('route-'+i,report.input,seed,report.results[i].pickup));
  const controls=routes.flatMap(({name,seed,pickup})=>{
    const steps=Math.ceil((Math.abs(pickup-64)-24)/4);
    return [600,601].map(tick=>result(name+'-contact-'+tick,[
      {frame:1,buttons:['left','right']},{frame:tick-steps+1,buttons:[pickup<64?'left':'right']}
    ],seed,pickup));
  });
  return [...routes,...controls];
}
