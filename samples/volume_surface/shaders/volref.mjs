// The "volref" surface: the test's reference for "volume". The sample's volume holds a ramp on each axis (red along
// u, green along v, blue along w, each texel its centre's coordinate), which linear filtering reads back exactly
// between the first and the last texel's centres: this computes that colour without a texture.
//   edge   half a texel (the first texel's centre): the ramp is clamped there, as a clamped volume is
export const name = 'volref';
export const params = { edge: 'float' };

export function surface({ TSL, p, base, caster }) {
  if (caster) return {};
  const { vec4, float, positionGeometry } = TSL;
  const uvw = positionGeometry.mul(0.5).add(0.5).clamp(p.edge, float(1).sub(p.edge));
  return { color: vec4(base.color.rgb.mul(uvw), 1) }; // (the box is white: the material colour keeps its place in the program)
}
