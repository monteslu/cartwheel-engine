// Compare a circular marker's core with the rim in each of eight directions.
// Coordinates and thresholds apply to the final, composited screenshot.
import {check} from './playtest.mjs';

export const markerSpec={
  type:'object',additionalProperties:false,required:['radius'],
  properties:{
    radius:{type:'integer',minimum:2,maximum:128},
    coreRadius:{type:'integer',minimum:0,maximum:127,default:0},
    polarity:{enum:['dark','light','either'],default:'either'},
    minContrast:{type:'number',exclusiveMinimum:1,maximum:21,default:3},
    minSectors:{type:'integer',minimum:1,maximum:8,default:6},
    rgb:{type:'array',minItems:3,maxItems:3,items:{type:'integer',minimum:0,maximum:255}},
    tolerance:{type:'integer',minimum:0,maximum:255,default:32}
  },
  dependentRequired:{tolerance:['rgb']}
};
const integer=(x,min,max)=>Number.isInteger(x) && x>=min && x<=max;
const median=points=>points.sort((a,b)=>a.luma-b.luma)[Math.floor(points.length/2)];

export function measureMarker(image,linear,marker,rule,frame,name,issues){
  const {radius,coreRadius=0,polarity='either',minContrast=3,minSectors=6,rgb,tolerance=32}=rule??{};
  check(marker && rule && typeof rule==='object' && !Array.isArray(rule) &&
    Object.keys(rule).every(k=>Object.hasOwn(markerSpec.properties,k)) &&
    integer(radius,2,128) && integer(coreRadius,0,radius-1) &&
    markerSpec.properties.polarity.enum.includes(polarity) &&
    Number.isFinite(minContrast) && minContrast>1 && minContrast<=21 && integer(minSectors,1,8) &&
    (rgb===undefined?rule.tolerance===undefined:Array.isArray(rgb) && rgb.length===3 &&
      rgb.every(n=>integer(n,0,255)) && integer(tolerance,0,255)),
    'Expected marker coordinates and a valid markerCheck with coreRadius smaller than radius',
    'INVALID_REGION',{frame,name});
  const [x,y]=marker;
  if(x<0 || x>=image.w || y<0 || y>=image.h){
    issues.push({frame,name,issue:'offscreen marker',marker});
    return;
  }
  if(x<radius || y<radius || x+radius>=image.w || y+radius>=image.h){
    issues.push({frame,name,issue:'cropped marker',hotspot:marker,radius});
    return;
  }
  const pixels=image.rgba;
  const core=[],sectors=Array.from({length:8},()=>[]);
  const inner=(radius-.5)**2,outer=(radius+.5)**2;
  for(let dy=-radius;dy<=radius;dy++) for(let dx=-radius;dx<=radius;dx++){
    const distance=dx*dx+dy*dy;
    if(distance>coreRadius*coreRadius && (distance<inner || distance>outer)) continue;
    const i=4*((y+dy)*image.w+x+dx);
    check(pixels[i+3]===255,'Composite the marker over its background before checking contrast',
      'INVALID_REGION',{frame,name,hotspot:[x+dx,y+dy]});
    const luma=.2126*linear[pixels[i]]+.7152*linear[pixels[i+1]]+.0722*linear[pixels[i+2]];
    const point={luma,xy:[x+dx,y+dy]};
    if(distance<inner) core.push(point);
    else sectors[Math.floor(Math.atan2(dy,dx)*4/Math.PI+8.5)%8].push(point);
  }
  const center=median(core),rim=sectors.map(median);
  const ratios=rim.map(p=>(p.luma+.05)/(center.luma+.05));
  const dark=ratios.filter(r=>r>=minContrast).length;
  const light=ratios.filter(r=>1/r>=minContrast).length;
  const direction=polarity==='either'?(dark>=light?'dark':'light'):polarity;
  const contrast=ratios.map(r=>direction==='dark'?r:1/r);
  const visible=direction==='dark'?dark:light;
  const index=contrast.indexOf(Math.min(...contrast));
  if(visible<minSectors) issues.push({frame,name,issue:'low marker contrast',observed:visible,
    limit:minSectors,minContrast,polarity:direction,hotspot:center.xy,neighbor:rim[index].xy});
  const i=4*(y*image.w+x);
  const color=Array.from(pixels.subarray(i,i+3));
  if(rgb){
    const difference=Math.max(...color.map((v,j)=>Math.abs(v-rgb[j])));
    if(difference>tolerance) issues.push({frame,name,issue:'wrong marker color',observed:difference,
      limit:tolerance,expected:rgb,actual:color,hotspot:marker});
  }
  return {radius,coreRadius,polarity:direction,visibleSectors:visible,contrast,rgb:color};
}

export const markersSpec={type:'array',minItems:1,items:{
  ...markerSpec,required:['name','center','radius'],
  properties:{...markerSpec.properties,name:{type:'string',minLength:1},
    center:{type:'array',minItems:2,maxItems:2,items:{type:'integer'}}}
}};

export function auditMarkers(image,linear,markers,frame,issues){
  check(Array.isArray(markers) && markers.length,'Expected a nonempty marker list','INVALID_REGION',{frame});
  const names=new Set();
  return markers.map(item=>{
    const {name,center,...rule}=item??{};
    check(typeof name==='string' && name.length && !names.has(name) &&
      Array.isArray(center) && center.length===2 && center.every(Number.isSafeInteger),
      'Invalid marker name or center','INVALID_REGION',{frame,name});
    names.add(name);
    const metrics=measureMarker(image,linear,center,rule,frame,name,issues);
    return {name,center,...metrics};
  });
}
