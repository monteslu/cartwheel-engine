// LayeredSurface3D. The mask stays in mesh UVs even when the coat or detail repeats.
export const name = 'cwlayers';
const map = { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true };
export const params = {
  amount: 'float', tint: 'color', rough: 'float', metal: 'float', scale: 'vec2',
  detailScale: 'vec2', strength: 'float', albedo: { ...map, srgb: true }, mask: map, detail: map,
};

export function surface({ TSL, p, base, caster }) {
  if (caster) return {};
  const { texture, uv, vec4, mix, saturate, positionView, dFdx, dFdy, cross, dot, max, inversesqrt, normalize, step, float } = TSL;
  const coord = uv();
  const coat = texture(p.albedo, coord.mul(p.scale)).rgb.mul(p.tint.rgb);
  const packed = texture(p.mask, coord);
  const weight = saturate(p.amount.mul(packed.r));
  // Cotangent frame around the already mapped view normal. Keep mirrored UVs and
  // collapse to zero slope on a degenerate chart, without an inverse determinant.
  const n = base.normal, q = coord.mul(p.detailScale);
  const a = cross(dFdy(positionView), n), b = cross(n, dFdx(positionView));
  const dx = dFdx(q), dy = dFdy(q);
  const t = a.mul(dx.x).add(b.mul(dy.x)), v = a.mul(dx.y).add(b.mul(dy.y));
  const inv = inversesqrt(max(max(dot(t, t), dot(v, v)), 1e-20));
  const xy = texture(p.detail, q).rg.mul(2).sub(1);
  // Recover positive Z from RG. A missing map binds white, outside the unit disk.
  const rr = dot(xy, xy);
  const gain = step(rr, 1.02).mul(inversesqrt(max(float(1).sub(rr), 0.01)));
  const slope = t.mul(xy.x).add(v.mul(xy.y)).mul(inv).mul(p.strength).mul(weight).mul(gain);
  return {
    color: vec4(mix(base.color.rgb, coat, weight), base.color.a),
    roughness: mix(base.roughness, saturate(p.rough.mul(packed.g)), weight),
    metalness: mix(base.metalness, saturate(p.metal.mul(packed.b)), weight),
    normal: normalize(n.add(slope)),
  };
}
