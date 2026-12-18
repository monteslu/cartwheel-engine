// Sample along the straight edges of a plate's shadow. Measure second
// differences parallel to the edge, separate from the gradient across it.
import assert from 'node:assert/strict';
import {capture,gpu,host} from './lib/gi-room.mjs';

function shot(name,extra={}) {
  const img=capture('grain',name,{
    GI_NO_CEILING:'1', GI_SSGI:'0', GI_SSR:'0', GI_AA:'0', GI_SUN_CASCADES:'3',
    GI_BLOCKER_HEIGHT:'1.6', GI_GRID:'0', GI_SUN_RADIUS:'8', GI_SUN_SLOPE:'0.05',
    ...extra
  },10);
  assert.equal(img.state['render.skipped'],0);
  assert.equal(img.w,1920);
  assert.equal(img.h,1080);
  return img;
}
function measure(img) {
  const light=(x,y)=>{
    const i=(y*img.w+x)*4;
    return (img.rgba[i]+img.rgba[i+1]+img.rgba[i+2])/3;
  };
  return [[675,693],[726,747]].map(([lo,hi])=>{
    let sum=0;
    const profile=[];
    for(let y=lo;y<hi;y++) {
      let row=0;
      for(let x=910;x<1010;x++) {
        const v=light(x,y);
        sum+=Math.abs(light(x-1,y)-2*v+light(x+1,y));
        row+=v;
      }
      profile.push(row/100);
    }
    return {grain:sum/((hi-lo)*100),profile};
  });
}
function compare(ref,img,ratio) {
  const stats=measure(img);
  console.log(host,gpu,'edge grain',stats.map(s=>s.grain.toFixed(3)));
  stats.forEach(({grain,profile},edge)=>{
    const base=ref[edge];
    assert.ok(base.grain>1,'control needs a noisy shadow');
    assert.ok(grain<ratio*base.grain,'filter should reduce grain on each edge');
    const drift=Math.max(...profile.map((v,i)=>Math.abs(v-base.profile[i])));
    assert.ok(drift<2,'the average shadow profile should stay in place, drift '+drift);
  });
}
for(const slope of ['0.05','0']) {
  const plate=(name,extra={})=>shot(slope+'-'+name,{GI_SUN_SLOPE:slope,...extra});
  const baseline=plate('default');
  const ref=measure(baseline);
  console.log(host,gpu,'slope',slope,'default grain',ref.map(s=>s.grain.toFixed(3)));
  assert.deepEqual(plate('five',{GI_SUN_SAMPLES:'5'}).rgba,baseline.rgba);
  compare(ref,plate('sixteen',{GI_SUN_SAMPLES:'16'}),0.65);
  compare(ref,plate('max',{GI_SUN_SAMPLES:'32'}),0.5);
  const edited=plate('edited',{GI_FILTER_EDIT:'samples'});
  assert.equal(edited.state['cw.csm.rendered'],0,'a sample-count edit must reuse the cached maps');
  compare(ref,edited,0.6);
  assert.deepEqual(edited.rgba,plate('fresh',{GI_SUN_SAMPLES:'24'}).rgba);
}
const hard=shot('hard',{GI_SUN_RADIUS:'0'});
assert.deepEqual(hard.rgba,shot('hard-max',{GI_SUN_RADIUS:'0',GI_SUN_SAMPLES:'32'}).rgba);
