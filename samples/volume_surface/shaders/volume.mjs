// The "volume" surface (cartwheel/surface.h): the colour read from a 3D texture (r187's Data3DTexture, a
// CW_SURFACE_TEXTURE3D parameter) at the mesh's own position, so a 2 m box shows the whole volume on its faces.
//   noise    the volume (linear, clamped on all three axes)
//   amount   0 = the material's own colour, 1 = the volume's
export const name = 'volume';
export const params = {
  noise: { texture3d: true, wrap: 'clamp', filter: 'linear' },
  amount: 'float',
};

export function surface({ TSL, p, base, caster }) {
  if (caster) return {};
  const { texture3D, vec4, mix, positionGeometry } = TSL;
  const uvw = positionGeometry.mul(0.5).add(0.5); // the box's corners at 0 and 1
  return { color: vec4(mix(base.color.rgb, texture3D(p.noise, uvw).rgb, p.amount), 1) };
}
