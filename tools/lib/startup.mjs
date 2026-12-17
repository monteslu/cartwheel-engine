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
    if (samples[peak].calls) peakStep.calls=samples[peak].calls;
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

// Installed in a fresh Chromium page. Measure synchronous CPU time only.
// Keep totals per entry point so thousands of calls still fit in one report.
export function installStartupProbe(backend, realm=globalThis) {
  let totals;
  realm.__cwStartupCalls = {
    begin() { totals=new Map(); },
    end() {
      const calls=[...totals.values()].sort((a,b)=>b.ms-a.ms);
      totals=null;
      return calls;
    }
  };
  // Associate a slow status query with the GLSL the cart submitted. Avoid
  // extra driver queries and keep full shader sources out of the report.
  const shaders=new WeakMap(), programs=new WeakMap();
  const gl=backend==='gl' && realm.WebGL2RenderingContext?.prototype;
  if(gl?.shaderSource && gl.attachShader) {
    const source=gl.shaderSource, attach=gl.attachShader;
    gl.shaderSource=function(shader,text) {
      const result=source.apply(this,arguments);
      shaders.set(shader,{text});
      return result;
    };
    gl.attachShader=function(program,shader) {
      const result=attach.apply(this,arguments);
      if(!programs.has(program)) programs.set(program,new Set());
      programs.get(program).add(shader);
      return result;
    };
    const detach=gl.detachShader;
    if(detach) gl.detachShader=function(program,shader) {
      const result=detach.apply(this,arguments);
      programs.get(program)?.delete(shader);
      return result;
    };
  }
  function describe(shader) {
    const entry=shaders.get(shader);
    if(!entry) return;
    if(!entry.info) {
      const text=entry.text;
      const uniforms=[];
      for(const m of text.matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+(\w+)/g)) {
        uniforms.push(m[1].slice(0,64));
        if(uniforms.length===8) break;
      }
      const blocks=[];
      for(const m of text.matchAll(/\buniform\s+(\w+)\s*\{/g)) {
        blocks.push(m[1].slice(0,64));
        if(blocks.length===8) break;
      }
      entry.info={chars:text.length,blocks,uniforms};
    }
    return entry.info;
  }
  const methods=backend==='gl' ? {
    WebGL2RenderingContext:['compileShader','linkProgram','getProgramParameter','getShaderParameter',
      'getUniformLocation','getActiveUniform','checkFramebufferStatus','getError','getParameter',
      'clientWaitSync','getBufferSubData','readPixels','finish','texImage2D','texSubImage2D','bufferData']
  } : {
    GPUDevice:['createShaderModule','createComputePipeline','createRenderPipeline',
      'createComputePipelineAsync','createRenderPipelineAsync','createTexture','createBuffer','createBindGroup'],
    GPUQueue:['submit','writeTexture','writeBuffer','copyExternalImageToTexture'],
    GPUCanvasContext:['getCurrentTexture']
  };
  for(const [type,names] of Object.entries(methods)) {
    const proto=realm[type]?.prototype;
    for(const method of names) {
      const original=proto?.[method];
      if(typeof original!=='function') continue;
      proto[method]=function(...args) {
        if(!totals) return original.apply(this,args);
        const start=realm.performance.now();
        try { return original.apply(this,args); }
        finally {
          const ms=realm.performance.now()-start;
          let row=totals.get(method);
          if(!row) totals.set(method,row={method,count:0,ms:0,maxMs:0});
          row.count++;
          row.ms+=ms;
          if(method==='compileShader') {
            const info=describe(args[0]);
            if(info?.blocks.length) {
              row.blocks??=[];
              for(const name of info.blocks)
                if(row.blocks.length<32 && !row.blocks.includes(name)) row.blocks.push(name);
            }
          }
          if(ms>row.maxMs) {
            row.maxMs=ms;
            if(method==='getProgramParameter' || method==='getShaderParameter') {
              const [object,pname]=args;
              const stages=method==='getProgramParameter'?[...(programs.get(object)??[])]:[object];
              row.slowest={pname,shaders:stages.map(describe).filter(Boolean)};
            }
          }
        }
      };
    }
  }
}
