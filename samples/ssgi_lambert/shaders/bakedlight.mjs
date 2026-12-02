// The "bakedlight" surface (cartwheel/surface.h): light the surface carries of its own, written as emissive (what a
// game's baked light looks like when it comes from its own data rather than a light map).
//   light    linear rgb added to the surface's emissive
export const name = 'bakedlight';
export const params = { light: 'color' };

export function surface({ p, base }) {
  return { emissive: base.emissive.add(p.light.rgb) };
}
