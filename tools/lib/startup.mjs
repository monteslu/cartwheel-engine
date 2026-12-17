// Compare gameplay at the same frame or simulation tick, independently of the browser clock.
export function summarizeStartup(pairs,frames,inputFrame,cartBytes,spread=false) {
  if (!Number.isSafeInteger(inputFrame) || inputFrame<1 || inputFrame>frames ||
      !Number.isSafeInteger(cartBytes) || cartBytes<=0 || pairs.length<2)
    throw Error('Expected repeated trials with input within the measured window');
  const baseline={played:new Map(),neutral:new Map()};
  let firstResponse;
  const timings=pairs.map(pair=>{
    const values={};
    for(const key of ['neutral','played']) {
      const {samples,loadMs,downloads,inputMs}=pair[key];
      if (!Number.isFinite(loadMs) || loadMs<0 || samples.length!==frames ||
          !downloads.length || downloads.some(d=>d.bytes!==cartBytes || !Number.isFinite(d.ms) || d.ms<0))
        throw Error('Incomplete cart download or startup measurement');
      if (key==='neutral' && inputMs!==undefined) throw Error('Unexpected input in neutral run');
      if (key==='played' && (!Number.isFinite(inputMs) || inputMs<(samples[inputFrame-2]?.ms??loadMs) ||
          inputMs>samples[inputFrame-1].ms)) throw Error('Input timestamp outside target frame');
      values[key]=new Map();
      samples.forEach(({ms,tick,value,stepMs,loading},i)=>{
        if (!Number.isFinite(ms) || ms<(samples[i-1]?.ms??loadMs) ||
            !Number.isSafeInteger(tick) || tick<(samples[i-1]?.tick??0))
          throw Error('Expected monotonic clock and simulation ticks at frame '+(i+1));
        if (!Number.isFinite(stepMs) || stepMs<0 || stepMs>ms-(samples[i-1]?.ms??loadMs)+1e-6 ||
            !Array.isArray(loading) || loading.length!==3 || !loading.every(Number.isInteger))
          throw Error('Invalid frame timing or loading progress at frame '+(i+1));
        if (spread && !tick) return;
        if (!Number.isFinite(value)) throw Error('Expected a numeric gameplay field at frame '+(i+1));
        const index=spread?tick:i+1;
        if (baseline[key].has(index) && baseline[key].get(index)!==value)
          throw Error('Unstable '+key+' field at '+index);
        baseline[key].set(index,value);
        if (!values[key].has(index)) values[key].set(index,{value,i,tick});
      });
    }
    const response=[...values.played].find(([index,row])=>{
      const control=values.neutral.get(index);
      if(!control) throw Error('No matching neutral sample at '+index);
      if(row.tick!==control.tick) throw Error('Mismatched gameplay ticks');
      return row.value!==control.value;
    });
    if(!response) throw Error('No gameplay response within the measured window');
    const [index,{i,tick,value}]=response;
    if(i<inputFrame-1) throw Error('Gameplay diverged before the input');
    firstResponse??=tick;
    if(tick!==firstResponse) throw Error('Unstable response tick');
    const {loadMs,downloads,inputMs,samples}=pair.played;
    let peak=0;
    for(let j=1;j<=i;j++) if(samples[j].stepMs>samples[peak].stepMs) peak=j;
    const [done,total,stage]=samples[peak].loading;
    const peakStep={frame:peak+1,ms:samples[peak].stepMs,done,total,
      stage:['none','assets','textures','meshes','shaders','scene'][stage]??stage};
    return {peakStep,downloadMs:downloads.reduce((t,d)=>t+d.ms,0),bodyBytes:cartBytes*downloads.length,
      loadMs,firstFrameMs:samples[0].ms,responseMs:samples[i].ms,afterInputMs:samples[i].ms-inputMs,
      responseFrame:i+1,responseTick:tick,neutral:values.neutral.get(index).value,played:value};
  });
  const median={};
  for(const key of ['downloadMs','loadMs','firstFrameMs','responseMs','afterInputMs']) {
    const a=timings.map(t=>t[key]).sort((x,y)=>x-y);
    median[key]=(a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
  }
  return {median,timings};
}
