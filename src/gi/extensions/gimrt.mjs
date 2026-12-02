// three.c generator extension "gimrt" (composed after "gi": states like standard+shadow+senv+l1101+xcluster_csm_gi_gimrt):
// the screen-space passes' G-buffer written by the scene's own draw, as an MRT output beside the colour (r187's
// mrt(), as its SSR and SSGI examples set on their scene pass), instead of a second draw of the scene (src/gi/ssr.c).
// "gbuf" is what the gibuf program writes in its first mode: the view space normal (after normal maps)
// octahedral-encoded in r and g, roughness in b, metalness in a. The gi pass puts the part on the materials that carry
// "gi" when the scene pass can take the attachment (t3_renderer_mrt_supported; src/gi/reflection_probe.c).
export const name = 'gimrt';
export async function apply({ TSL, kind }) {
  if (kind === 'depth') return;
  const { Fn, vec2, vec4, abs, sign, select, float, normalView, roughness, metalness } = TSL;
  const gbuf = Fn(() => {
    const n = normalView.normalize().toVar();
    const p = n.xy.div(abs(n.x).add(abs(n.y)).add(abs(n.z))).toVar();
    const q = select(n.z.lessThan(0), vec2(float(1).sub(abs(p.y)), float(1).sub(abs(p.x))).mul(vec2(sign(p.x), sign(p.y))), p);
    return vec4(q, roughness, metalness);
  })();
  return { mrt: { gbuf } };
}
