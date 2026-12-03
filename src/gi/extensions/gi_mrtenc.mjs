// a helper of the G-buffer's MRT parts (gimrt.mjs, gimrta.mjs, gimrtn.mjs, gimrtna.mjs; not an extension: the
// underscore): the view normal octahedral-encoded in r and g. guard: where the geometry has no normal (a length of 0)
// the one facing the camera is written instead of a NaN (the parts of surfaces that are not the gi materials').
export function octNormal(TSL, guard) {
  const { Fn, vec2, vec3, vec4, abs, sign, select, float, normalView, length } = TSL;
  return Fn(() => {
    let n;
    if (guard) {
      const v = normalView.toVar();
      const l = length(v);
      n = select(l.greaterThan(1e-6), v.div(l), vec3(0, 0, 1)).toVar();
    } else n = normalView.normalize().toVar();
    const p = n.xy.div(abs(n.x).add(abs(n.y)).add(abs(n.z))).toVar();
    const q = select(n.z.lessThan(0), vec2(float(1).sub(abs(p.y)), float(1).sub(abs(p.x))).mul(vec2(sign(p.x), sign(p.y))), p);
    return vec4(q, 0, 0);
  })();
}
// the G-buffer's MRT outputs: WebGPU "gbuf" (the normal, RG16F) and "gbm" (roughness, metalness, RG8); GL one "gbuf"
// (the normal, roughness, metalness, RGBA16F). (src/gi/gi_mrt.c makes the attachments to match.)
export function gbufOutputs(TSL, backend, guard, roughness, metalness) {
  const { vec4 } = TSL;
  const n = octNormal(TSL, guard);
  if (backend !== 'wgpu') return { gbuf: vec4(n.xy, roughness, metalness) };
  return { gbuf: n, gbm: vec4(roughness, metalness, 0, 0) };
}
