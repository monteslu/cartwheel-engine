// Thickness-dependent diffuse scattering, in millimetres. Use an independent
// part so ordinary skin keeps its existing programs and cost.
export const name = 'skinsss';
export const part = name;

export async function apply(ctx, next) {
  const { TSL, THREE, mat, props, sentinel, kind, lights, state } = ctx;
  const lit = !lights || lights.slice(0, 3).some(n => n > 0) ||
    /(?:\+x|_)(?:cluster|clusteries|clusterns|csm)(?:_|$)/.test(state);
  if (!lit || !['standard', 'physical'].includes(kind)) return next?.(ctx);
  const { uniform, normalView, positionViewDirection, diffuseContribution, BRDF_Lambert, max, exp } = TSL;
  const parameter = key => {
    const value = Array.from({ length: 4 }, () => sentinel());
    props['ext.' + key] = { kind: 'vec4', value };
    return uniform(new THREE.Vector4(...value)).setName(key);
  };
  const scatter = parameter('skinScatter'), trans = parameter('skinTranslucency'), profile = parameter('skinProfile');
  const previous = mat.setupLightingModel;
  mat.setupLightingModel = function (builder) {
    const model = (previous ?? Object.getPrototypeOf(this).setupLightingModel).call(this, builder);
    const direct = model.direct.bind(model);
    model.direct = (data, b) => {
      const { lightDirection: l, lightColor, reflectedLight } = data;
      const nl = normalView.dot(l);
      const radius = max(profile.xyz, 0.001);
      // Integrate a narrow and a broad exponential lobe beyond the distance
      // travelled in the medium. Shorter wavelengths can die away sooner.
      const path = profile.w.div(max(nl.abs(), 0.2));
      const optical = path.negate().div(radius);
      const through = exp(optical).mul(0.25).add(exp(optical.div(3)).mul(0.75));
      // Normalize the wrapped cosine over the sphere. Replace Lambert diffuse
      // on the scattered fraction only, leaving the specular lobe intact.
      const w = radius.div(radius.add(profile.w)).mul(scatter.w).clamp();
      const denom = w.add(1);
      const spread = max(nl.add(w), 0).div(denom.mul(denom));
      const shifted = spread.sub(nl.clamp()).mul(scatter.xyz.clamp());
      const bent = l.add(normalView.mul(trans.y));
      const facing = positionViewDirection.dot(bent.negate()).div(max(bent.length(), 0.0001)).clamp();
      const glow = facing.pow(trans.z).add(trans.w).mul(trans.x).mul(nl.negate().clamp());
      const transmitted = through.mul(glow).mul(scatter.xyz);
      const diffuse = BRDF_Lambert({ diffuseColor: diffuseContribution });
      reflectedLight.directDiffuse.addAssign(shifted.add(transmitted).mul(lightColor).mul(diffuse));
      direct(data, b);
    };
    return model;
  };
  return next?.(ctx);
}
