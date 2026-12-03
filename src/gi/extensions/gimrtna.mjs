// three.c generator extension "gimrtna" (in place of "gimrtn" while SSGI is on: states like basic+xgimrtna): gimrtn.mjs's
// G-buffer entry (the view normal; roughness 0, metalness 0) and SSGI's diffuse colour, as gimrta.mjs writes them for
// the gi materials: the surface's diffuse colour (metalness 0), alpha 1 marking a surface.
import { gbufOutputs } from './gi_mrtenc.mjs';
export const name = 'gimrtna';
export async function apply({ TSL, kind, backend }) {
  if (kind === 'depth') return;
  const { Fn, vec4, diffuseColor } = TSL;
  const alb = Fn(() => vec4(diffuseColor.rgb, 1))();
  return { mrt: { ...gbufOutputs(TSL, backend, true, TSL.float(0), TSL.float(0)), alb } };
}
