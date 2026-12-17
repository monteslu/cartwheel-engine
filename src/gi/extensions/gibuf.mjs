// three.c generator extension "gibuf" (states like standard+shadow+senv+l1101+xgibuf, lambert+vcol+lmap+l0000+xgibuf):
// the screen-space passes' G-buffer (src/gi/ssr.c). While the gi pass draws the G-buffer it
// swaps each material's extension to this one. The program writes what r187's SSR and SSGI
// examples take from their MRT attachments instead of the lit colour: the view space normal
// (after normal maps) octahedral-encoded in r and g, roughness in b, metalness in a; with
// giMode.x = 2 the diffuse colour times 1 - metalness (SSGI's albedo; alpha 1 marks a
// surface). Nothing in its output reads the lighting, so the driver drops it: the draw costs
// a surface pass, not a lit one. (The lit "gi" program has no G-buffer branch.)
// A Lambert material (in the G-buffer with SSGI on) has no roughness or metalness: it writes
// roughness 1 and metalness 0 (SSR never reflects in it) and its diffuse colour (colour, map,
// vertex colours; a light map or emissive is light, not colour, and stays out).
export const name = 'gibuf';
export async function apply({ TSL, THREE, mat, props, sentinel, kind }) {
  if (kind === 'depth') return;
  const { Fn, If, uniform, vec2, vec4, abs, sign, select, float, normalView, diffuseColor } = TSL;
  const pbr = kind === 'standard' || kind === 'physical';
  const roughness = pbr ? TSL.roughness : float(1);
  const metalness = pbr ? TSL.metalness : float(0);
  const s = [sentinel(), sentinel(), sentinel(), sentinel()];
  const mode = uniform(new THREE.Vector4(...s)).setName('giMode');
  props['ext.giMode'] = { kind: 'vec4', value: s };
  // Unlit meshes can omit normals. Their only use of this program is
  // the ID pass, so do not request normalView in the vertex layout.
  if (kind === "basic") {
    mat.outputNode = vec4(mode.yzw, 1);
    return;
  }
  mat.outputNode = Fn(() => {
    const o = vec4(0).toVar();
    If(mode.x.lessThan(1.5), () => {
      const n = normalView.normalize().toVar();
      const p = n.xy.div(abs(n.x).add(abs(n.y)).add(abs(n.z))).toVar();
      const q = select(n.z.lessThan(0), vec2(float(1).sub(abs(p.y)), float(1).sub(abs(p.x))).mul(vec2(sign(p.x), sign(p.y))), p);
      o.assign(vec4(q, roughness, metalness));
    }).ElseIf(mode.x.greaterThan(2.5), () => {
      o.assign(vec4(mode.yzw, 1)); // diagnostic object id, exact RGB bytes
    }).Else(() => {
      o.assign(pbr ? vec4(diffuseColor.rgb.mul(float(1).sub(metalness)), 1) : vec4(diffuseColor.rgb, 1));
    });
    return o;
  })();
}
