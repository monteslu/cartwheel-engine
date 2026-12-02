// three.c generator extension "gimrta" (composed after "gi", in place of "gimrt" while SSGI is on: states like
// standard+shadow+senv+l1101+xcluster_csm_gi_gimrta): the screen-space passes' G-buffer and SSGI's diffuse colour written
// by the scene's own draw, as two MRT outputs beside the colour (r187's mrt(), as its SSGI example sets on its scene
// pass), instead of two draws of the scene of their own (src/gi/ssr.c). "gbuf" is gimrt.mjs's (the view space normal
// octahedral-encoded in r and g, roughness in b, metalness in a); "alb" is what the gibuf program writes in its second
// mode: the diffuse colour times 1 - metalness, alpha 1 marking a surface.
export const name = 'gimrta';
export async function apply({ TSL, kind }) {
  if (kind === 'depth') return;
  const { Fn, vec2, vec4, abs, sign, select, float, normalView, roughness, metalness, diffuseColor } = TSL;
  const gbuf = Fn(() => {
    const n = normalView.normalize().toVar();
    const p = n.xy.div(abs(n.x).add(abs(n.y)).add(abs(n.z))).toVar();
    const q = select(n.z.lessThan(0), vec2(float(1).sub(abs(p.y)), float(1).sub(abs(p.x))).mul(vec2(sign(p.x), sign(p.y))), p);
    return vec4(q, roughness, metalness);
  })();
  const alb = Fn(() => vec4(diffuseColor.rgb.mul(float(1).sub(metalness)), 1))();
  return { mrt: { gbuf, alb } };
}
