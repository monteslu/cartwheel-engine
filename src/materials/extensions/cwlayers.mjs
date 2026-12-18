// LayeredSurface3D. The mask stays in mesh UVs even when the coat or detail repeats.
export const name = 'cwlayers';
const map = { texture: true, wrap: 'repeat', filter: 'linear', mipmaps: true };
export const params = {
  amount: 'float', tint: 'color', rough: 'float', metal: 'float', scale: 'vec2',
  detailScale: 'vec2', strength: 'float', albedo: { ...map, srgb: true }, mask: map, detail: map,
  depth: 'float', steps: 'float', fadeDistance: 'float', variation: 'float',
};

// Project a metre of travel along the eye ray into the triangle’s UV chart.
// The inverse Jacobian preserves physical depth on mirrored and stretched UVs.
function relief(TSL, p, uv, gx, gy) {
  const { Fn, If, Loop, Break, texture, positionView, positionViewDirection, dFdx, dFdy,
    cross, dot, length, abs, max, float, int, clamp, smoothstep, select } = TSL;
  return Fn(() => {
    const x = dFdx(positionView).toVar(), y = dFdy(positionView).toVar();
    const area = cross(x, y).toVar();
    const size = max(length(area), 1e-16).toVar();
    const n = area.div(size);
    const eye = positionViewDirection;
    const fade = max(p.fadeDistance, 0.001);
    const depth = p.depth.mul(select(p.fadeDistance.greaterThan(0),
      float(1).sub(smoothstep(fade.mul(0.7), fade, length(positionView))), float(1))).toVar();
    // Compute gradients before the per-pixel distance test or divergent ray steps.
    const du = gx.toVar(), dv = gy.toVar();
    const coord = uv.toVar();
    If(depth.greaterThan(0), () => {
      const vx = dot(eye, cross(y, n)), vy = dot(eye, cross(n, x));
      const travel = depth.negate().div(size.mul(max(abs(dot(n, eye)), 0.2)));
      const delta = du.mul(vx).add(dv.mul(vy)).mul(travel).toVar();
      const steps = int(clamp(p.steps, 1, 32)).toVar();
      const previous = float(0).toVar();
      Loop({ start: int(0), end: steps.add(1), type: 'int', condition: '<', name: 'layerStep' }, ({ layerStep: i }) => {
        // i / steps can round below one even when i == steps. The floor must always hit.
        const d = select(i.equal(steps), float(1), float(i).div(float(steps))).toVar();
        const height = texture(p.mask, uv.add(delta.mul(d))).grad(du, dv).a;
        const gap = float(1).sub(height).sub(d).toVar();
        If(gap.lessThanEqual(0), () => {
          // Interpolate the first crossing only. At a top texel there is no earlier sample.
          const k = previous.div(max(previous.sub(gap), 1e-6));
          const hit = max(float(i).sub(1).add(k), 0).div(float(steps));
          coord.assign(uv.add(delta.mul(hit)));
          Break();
        });
        previous.assign(gap);
      });
    });
    return coord;
  })();
}

// Blend three translated copies on a triangular lattice. All triangles
// sharing a vertex use the same offset. The opposite weight vanishes at
// each edge, so the samples agree there, including across negative UVs.
function varied(TSL, p, coord, gx, gy, map, scale) {
  const { If, vec2, vec3, float, uint, int, floor, fract, step, hash, dot, texture } = TSL;
  return TSL.Fn(() => {
    const result = TSL.vec4(0).toVar();
    const read = offset => texture(map, coord.mul(scale).add(offset)).grad(gx.mul(scale), gy.mul(scale));
    If(p.variation.greaterThan(0), () => {
      const point = coord.mul(p.variation);
      const grid = vec2(point.x.sub(point.y.mul(0.577350269)), point.y.mul(1.154700538));
      const cell = floor(grid), f = fract(grid);
      const upper = step(1, f.x.add(f.y));
      const side = float(1).sub(upper.mul(2));
      const b = f.sub(upper).mul(side);
      const w = vec3(float(1).sub(b.x).sub(b.y), b);
      const square = w.mul(w);
      const smooth = square.mul(square);
      const weights = smooth.div(dot(smooth, vec3(1))).toVar();
      const offset = corner => {
        const key = uint(int(corner.x)).mul(73856093).add(uint(int(corner.y)).mul(19349663));
        return vec2(hash(key), hash(key.add(uint(83492791)))).toVar();
      };
      const a = offset(cell.add(upper));
      const x = offset(cell.add(vec2(float(1).sub(upper), upper)));
      const y = offset(cell.add(vec2(upper, float(1).sub(upper))));
      result.assign(read(a).mul(weights.x).add(read(x).mul(weights.y)).add(read(y).mul(weights.z)));
    }).Else(() => {
      result.assign(read(vec2(0)));
    });
    return result;
  })();
}

export function surface({ TSL, p, base, caster }) {
  if (caster) return {};
  const { texture, uv, vec4, mix, saturate, positionView, dFdx, dFdy, cross, dot, max, inversesqrt, normalize, step, float } = TSL;
  const chart = uv(), gx = dFdx(chart), gy = dFdy(chart);
  const coord = relief(TSL, p, chart, gx, gy);
  const coat = varied(TSL, p, coord, gx, gy, p.albedo, p.scale).rgb.mul(p.tint.rgb);
  const packed = texture(p.mask, coord).grad(gx, gy);
  const weight = saturate(p.amount.mul(packed.r));
  // Cotangent frame around the already mapped view normal. Keep mirrored UVs and
  // collapse to zero slope on a degenerate chart, without an inverse determinant.
  const n = base.normal;
  const a = cross(dFdy(positionView), n), b = cross(n, dFdx(positionView));
  const dx = gx.mul(p.detailScale), dy = gy.mul(p.detailScale);
  const t = a.mul(dx.x).add(b.mul(dy.x)), v = a.mul(dx.y).add(b.mul(dy.y));
  const inv = inversesqrt(max(max(dot(t, t), dot(v, v)), 1e-20));
  const xy = varied(TSL, p, coord, gx, gy, p.detail, p.detailScale).rg.mul(2).sub(1);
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
