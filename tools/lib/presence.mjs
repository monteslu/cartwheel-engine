// Both the benchmark and cw visual use the same inclusive per-channel test.
export const presenceSpec={
  type:'object',additionalProperties:false,required:['rgb','tolerance','minPixels'],
  properties:{
    rgb:{type:'array',minItems:3,maxItems:3,items:{type:'integer',minimum:0,maximum:255}},
    tolerance:{type:'integer',minimum:0,maximum:254},
    minPixels:{type:'integer',minimum:1}
  }
};

export function validPresence(rule,area) {
  const {rgb,tolerance,minPixels}=rule??{};
  return Array.isArray(rgb) && rgb.length===3 &&
    rgb.every(c=>Number.isInteger(c) && c>=0 && c<=255) &&
    Number.isInteger(tolerance) && tolerance>=0 && tolerance<=254 &&
    Number.isSafeInteger(minPixels) && minPixels>=1 && minPixels<=area &&
    Object.keys(rule).length===3;
}

export function matchesPixel(rgba,i,{rgb,tolerance}) {
  return Math.abs(rgba[i]-rgb[0])<=tolerance && Math.abs(rgba[i+1]-rgb[1])<=tolerance &&
    Math.abs(rgba[i+2]-rgb[2])<=tolerance;
}

// Boxes use full-image coordinates, even when supplied by a per-frame override.
export function measurePresence(image,[x,y,w,h],rule) {
  let matches=0,left=x+w,right=x,top=y+h,bottom=y;
  for(let row=y;row<y+h;row++) for(let col=x;col<x+w;col++) {
    const i=(row*image.w+col)*4;
    if(image.rgba[i+3]!==255) return null;
    if(!matchesPixel(image.rgba,i,rule)) continue;
    matches++;
    left=Math.min(left,col);
    right=Math.max(right,col);
    top=Math.min(top,row);
    bottom=row;
  }
  return {matches,bounds:matches?[left,top,right-left+1,bottom-top+1]:null};
}
