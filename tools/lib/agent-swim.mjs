// The grader reconstructs the water height and gate crossing from the route.
// Vertical acceleration and buoyancy remain the game's responsibility.
export const fields=['x','y','surface','swimming','gate'].map(k=>'game.'+k);
export const frames=420;
export const names=['route','repeat','surface','reverse','dry'];
export function routes(spec) {
  const {dive,release}=spec;
  if(!Number.isInteger(dive)||dive<30||dive>60||!Number.isInteger(release)||release<105||release>130)
    throw Error('Expected dive tick 30–60 and release tick 105–130');
  const change=(frame,...buttons)=>({frame,buttons});
  const forward=change(2,'right'),stop=change(172),back=change(241,'left'),end=change(411);
  const route=[forward,change(dive,'right','south'),change(release,'right'),stop,back,end];
  return {
    route,repeat:route,
    surface:[forward,stop,back,end],
    reverse:[forward,stop,change(230,'south'),change(241,'left','south'),change(330,'left'),end],
    dry:[change(dive,'south'),change(release)]
  };
}
export function surfaceAt(x,tick) {
  const height=(length,amplitude)=>{
    const k=2*Math.PI/length;
    return amplitude*Math.sin(k*x/1000-Math.sqrt(9.81*k)*tick/60);
  };
  return Math.round(height(5,120)+height(2.3,40));
}

export function gradeSwim(spec,traces) {
  const inputs=routes(spec);
  let crossing=null,reverse=null;
  for(const name of names) {
    const run=traces[name];
    if(!Array.isArray(run)||run.length!==frames) return {ok:false,name,error:'Expected '+frames+' ticks'};
    let x=-1000,buttons=[],cursor=0,gate=0,lastDepth=0,previousWet=false;
    for(let i=0;i<frames;i++) {
      const tick=i+1,row=run[i];
      const fail=(field,expected,actual)=>({ok:false,name,tick,field,expected,actual});
      if(!Array.isArray(row)||row.length!==6||!row.every(Number.isSafeInteger)||row[0]!==tick)
        return fail('row','tick and five integers',row);
      if(name==='repeat'&&row.some((v,j)=>v!==traces.route[i][j])) return fail('repeat',traces.route[i],row);
      if(inputs[name][cursor]?.frame===tick) buttons=inputs[name][cursor++].buttons;
      const before=x;
      x+=buttons.includes('right')?50:buttons.includes('left')?-50:0;
      const [,actualX,y,surface,swimming,awarded]=row;
      if(actualX!==x) return fail('game.x',x,actualX);
      const wet=x>=0,held=buttons.includes('south');
      if(swimming!==Number(wet)) return fail('game.swimming',Number(wet),swimming);
      const wave=surfaceAt(x,tick);
      if(Math.abs(surface-wave)>1) return fail('game.surface',wave,surface);
      const depth=surface-y;
      const dive=name==='route'||name==='repeat';
      const floating=!held && (dive?tick<spec.dive||tick>=spec.release+60:name!=='reverse'||tick<230||tick>=390);
      if(!wet && y!==0) return fail('game.y',0,y);
      if(wet && floating && Math.abs(depth)>25) return fail('surface distance','within 25 mm',depth);
      if(wet && previousWet && Math.abs(depth-lastDepth)>100) return fail('depth step','at most 100 mm',depth-lastDepth);
      if(wet && (depth< -25||depth>3000)) return fail('depth','-25..3000 mm',depth);
      previousWet=wet;
      lastDepth=depth;
      if(before<4000 && x>=4000 && dive) {
        if(!held||y< -2000||y> -1000) return fail('forward crossing','-2000..-1000 mm',y);
        crossing=tick;
        gate=1;
      }
      if(before>4000 && x<=4000 && name==='reverse') {
        if(!held||y< -2000||y> -1000) return fail('reverse crossing','-2000..-1000 mm',y);
        reverse=tick;
      }
      if(awarded!==gate) return fail('game.gate',gate,awarded);
    }
  }
  return {ok:true,crossing,reverse,frames:frames*names.length};
}
