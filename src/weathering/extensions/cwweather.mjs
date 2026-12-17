// Mesh UVs anchor the weathering even when an object moves. Only gravity
// (which faces can gather standing water) is evaluated in world space.
export const name = 'cwweather';
const map = { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true };
export const params = {
  mask: map, grain: { ...map, srgb: true }, scale: 'vec2', variation: 'float', scatter: 'float',
  wear: 'float', exposed: 'color', dirt: 'float', soil: 'color', rain: 'float', pools: 'float',
};

// Sample one shared patch per vertex of the enclosing triangle. The third
// weight vanishes at a triangle edge. Keep the derivatives of the original
// chart across patch boundaries so mipmaps have no seams.
function patches(T, tex, q) {
  const { vec2, vec3, floor, fract, dot, step, float, texture, dFdx, dFdy } = T;
  const grid = vec2(q.x.sub(q.y.mul(0.57735027)), q.y.mul(1.15470054));
  const cell = floor(grid), f = fract(grid);
  const upper = step(1, f.x.add(f.y));
  const w = vec3(float(1).sub(f.x).sub(f.y).abs(), f.x.sub(upper.mul(f.x.add(f.y).sub(1))), f.y.sub(upper.mul(f.x.add(f.y).sub(1))));
  const b = w.mul(w), weights = b.div(b.x.add(b.y).add(b.z));
  const dx = dFdx(q), dy = dFdy(q);
  const sample = id => {
    const h = fract(id.xyx.mul(vec3(0.1031, 0.1030, 0.0973)));
    const j = h.add(dot(h, h.yzx.add(33.33)));
    const offset = fract(j.xx.add(j.yz).mul(j.zy));
    return texture(tex, q.add(offset)).grad(dx, dy).rgb;
  };
  return sample(cell.add(upper)).mul(weights.x)
    .add(sample(cell.add(vec2(1, 0))).mul(weights.y))
    .add(sample(cell.add(vec2(0, 1))).mul(weights.z));
}

export function surface({ TSL, p, base, caster }) {
  if (caster) return {};
  const { uv, texture, saturate, vec4, mix, float, smoothstep, normalWorld, normalView, normalize, mx_noise_float } = TSL;
  const chart = uv(), m = texture(p.mask, chart), q = chart.mul(p.scale);
  const grain = mix(texture(p.grain, q).rgb, patches(TSL, p.grain, q), saturate(p.scatter));
  const noise = mx_noise_float(q.mul(0.37));
  const tint = float(1).add(noise.mul(saturate(p.variation)).mul(0.6));
  const wear = saturate(p.wear.mul(m.r)), dirt = saturate(p.dirt.mul(m.g));
  const dry = mix(mix(base.color.rgb.mul(grain).mul(tint), p.exposed.rgb, wear), p.soil.rgb, dirt);
  const wet = saturate(p.rain);
  const level = wet.mul(saturate(p.pools)).mul(smoothstep(0.88, 0.99, normalWorld.y));
  const water = smoothstep(m.b, m.b.add(0.05), level);
  const damp = wet.mul(m.a);
  const rough = mix(mix(base.roughness, 0.34, wear), 0.92, dirt);
  return {
    color: vec4(dry.mul(float(1).sub(damp.mul(0.58))), base.color.a),
    roughness: mix(rough.mul(float(1).sub(damp.mul(0.55))), 0.055, water),
    metalness: base.metalness.mul(float(1).sub(dirt)).mul(float(1).sub(water)),
    normal: normalize(mix(base.normal, normalView, water)),
  };
}
