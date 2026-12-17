// FabricSurface3D. An artist can brush the pile with a flow map. The same
// tangent direction drives the colour change and the physical specular lobe.
export const name = 'cwfiber';
export const params = {
  angle: 'float', nap: 'float', fuzz: 'color', softness: 'float', stretch: 'float',
  flow: 'float', fibers: { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true },
};

export function surface({ TSL, p, base, kind, caster, features }) {
  if (caster || kind !== 'physical') return {};
  const { texture, uv, vec2, vec4, cos, sin, mix, dot, max, clamp, saturate, positionViewDirection,
    TBNViewMatrix, materialSheen, materialSheenRoughness, materialAnisotropy } = TSL;
  const texel = texture(p.fibers, uv());
  const flow = saturate(p.flow);
  const dir = mix(vec2(1, 0), texel.rg.mul(2).sub(1), flow);
  const unit = dir.div(max(dir.length(), 0.01));
  const rotate = (a, b) => vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x)));
  const axis = rotate(unit, vec2(cos(p.angle), sin(p.angle)));
  const tangent = TBNViewMatrix[0].mul(axis.x).add(TBNViewMatrix[1].mul(axis.y));
  const view = dot(tangent, positionViewDirection);
  const nap = saturate(p.nap).mul(mix(1, texel.a, flow));
  const face = view.mul(0.5).add(0.5);
  const pile = face.mul(nap);
  const dye = base.color.rgb.mul(pile.mul(-0.65).add(1));
  const sheen = features.includes('sheen') ? materialSheen.mul(p.fuzz.rgb) : p.fuzz.rgb;
  const softness = features.includes('sheen') ? materialSheenRoughness.mul(p.softness) : p.softness;
  const aniso = features.includes('aniso') ? materialAnisotropy.mul(p.stretch) : vec2(p.stretch, 0);
  return {
    color: vec4(dye, base.color.a),
    sheen: saturate(sheen.mul(nap.sub(pile).mul(0.8).add(0.2))),
    sheenRoughness: clamp(softness.mul(pile.mul(-0.4).add(1)), 0.07, 1),
    anisotropy: rotate(axis, aniso).mul(mix(1, texel.b, flow)),
  };
}
