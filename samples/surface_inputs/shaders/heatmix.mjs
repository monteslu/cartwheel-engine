// The "heatmix" surface (samples/surface_inputs): reads a geometry attribute of the game's own by name and the
// camera's place in the world. Glows blue (heat 0) to red (heat 1) while the camera is on the +x side of the world,
// green where it is not: the material's emissive (white in the sample) times that, times gain.
//   gain   the glow's strength
export const name = 'heatmix';
export const params = { gain: 'float' };

export function surface({ TSL, p, base }) {
  const { attribute, cameraPosition, mix, select, vec3 } = TSL;
  const heat = attribute('heat', 'float');
  const glow = mix(vec3(0.05, 0.1, 1.0), vec3(1.0, 0.1, 0.05), heat);
  return { emissive: base.emissive.mul(select(cameraPosition.x.greaterThan(0), glow, vec3(0.1, 1.0, 0.1))).mul(p.gain) };
}
