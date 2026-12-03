// three.c generator extension "gimrta" (composed after "gi", in place of "gimrt" while SSGI is on: states like
// standard+shadow+senv+l1101+xcluster_csm_gi_gimrta): the screen-space passes' G-buffer and SSGI's diffuse colour written
// by the scene's own draw, as three MRT outputs beside the colour (r187's mrt(), as its SSGI example sets on its scene
// pass), instead of two draws of the scene of their own (src/gi/ssr.c). "gbuf" and "gbm" are gimrt.mjs's (the view
// space normal octahedral-encoded; roughness and metalness); "alb" is what the gibuf program writes in its second mode:
// the diffuse colour times 1 - metalness, alpha 1 marking a surface.
import { gbufOutputs } from './gi_mrtenc.mjs';
export const name = 'gimrta';
export async function apply({ TSL, kind, backend }) {
  if (kind === 'depth') return;
  const { Fn, vec4, float, roughness, metalness, diffuseColor } = TSL;
  const alb = Fn(() => vec4(diffuseColor.rgb.mul(float(1).sub(metalness)), 1))();
  return { mrt: { ...gbufOutputs(TSL, backend, false, roughness, metalness), alb } };
}
