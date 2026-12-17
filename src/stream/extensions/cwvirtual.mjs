// The page table stores physical tile coordinates and the resident mip.
// Mapping the chart into the gutter lets bilinear filtering cross a tile edge.
export const name='cwvirtual';
export const params={
  atlas:{texture:true,filter:'linear',srgb:true,mipmaps:false},
  pages:{texture:true,filter:'nearest',mipmaps:false},
  layout:'vec3'
};
export function surface({TSL,p,base,caster}) {
  if (caster) return {};
  const {texture,uv,vec4,floor,fract,exp2,clamp}=TSL;
  const chart=clamp(uv(),0,0.99999994);
  const page=floor(texture(p.pages,chart).rgb.mul(255).add(0.5));
  const local=fract(chart.mul(p.layout.x.div(exp2(page.z))));
  const xy=page.xy.mul(p.layout.y.add(2)).add(local.mul(p.layout.y)).add(1).mul(p.layout.z);
  return {color:vec4(base.color.rgb.mul(texture(p.atlas,xy).rgb),base.color.a)};
}
