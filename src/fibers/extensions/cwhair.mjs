// Hair cards. The long axis of the strand points up the UV chart by default.
// Two independently shifted tangent lobes model the surface and dyed reflections.
export const name = 'cwhair';
export const params = {
  angle: 'float', stretch: 'float', flow: 'float', strands: { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true },
  glint: 'color', scatter: 'color', shift: 'vec2', width: 'vec2',
};

export function surface({ TSL, p, base, kind, caster, features }) {
  if (caster || kind !== 'physical') return {};
  const { TBNViewMatrix, materialAnisotropy, positionViewDirection, normalView, uv, texture, vec2, cos, sin,
    dot, mix, max, clamp, saturate, exp } = TSL;
  const texel = texture(p.strands, uv());
  const flow = saturate(p.flow);
  const rotate = (a, b) => vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x)));
  const dir = mix(vec2(0, 1), texel.rg.mul(2).sub(1), flow);
  const axis = rotate(dir.div(max(dir.length(), 0.01)), vec2(cos(p.angle), sin(p.angle)));
  const along = TBNViewMatrix[0].mul(axis.x).add(TBNViewMatrix[1].mul(axis.y));
  const amplitude = mix(1, texel.b, flow);
  const aniso = features.includes('aniso') ? materialAnisotropy.mul(p.stretch) : vec2(p.stretch, 0);
  return {
    anisotropy: rotate(axis, aniso).mul(amplitude),
    directSpecular({ lightDirection }) {
      const half = lightDirection.add(positionViewDirection);
      const h = half.div(max(half.length(), 1e-5));
      const jitter = texel.a.sub(0.5).mul(flow).mul(0.4);
      const lobe = (shift, width) => {
        const t = along.add(normalView.mul(shift.add(jitter)));
        const angle = dot(t, h).div(max(t.length(), 1e-5));
        const q = angle.div(clamp(width, 0.01, 1));
        return exp(q.mul(q).mul(-0.5));
      };
      const primary = p.glint.rgb.mul(lobe(p.shift.x, p.width.x));
      const secondary = p.scatter.rgb.mul(base.color.rgb).mul(lobe(p.shift.y, p.width.y));
      return primary.add(secondary).mul(amplitude).mul(saturate(dot(normalView, lightDirection)));
    },
  };
}
