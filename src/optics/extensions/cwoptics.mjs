// OpticalSurface3D. Keep the renderer's Physical state and framebuffer-copy
// selection. A white texture leaves all four material factors unchanged.
export const name = 'cwoptics';
export const params = {
  mask: { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true },
  amount: 'float',
};

export function surface({ TSL, p, kind, caster, features }) {
  if (caster || kind !== 'physical') return {};
  const { texture, uv, mix, vec4, saturate, materialIridescence, materialIridescenceThickness,
    materialTransmission, materialThickness } = TSL;
  const mask = mix(vec4(1), texture(p.mask, uv()), saturate(p.amount));
  const out = {};
  if (features.includes('irid')) {
    out.iridescence = materialIridescence.mul(mask.r);
    out.iridescenceThickness = materialIridescenceThickness.mul(mask.g);
  }
  if (features.includes('transm')) {
    out.transmission = materialTransmission.mul(mask.b);
    out.thickness = materialThickness.mul(mask.a);
  }
  return out;
}
