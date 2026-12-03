// three.c generator extension "gimrtn" (composed last: states like basic+xgimrtn, lambert+l0001+xcsm_gimrtn,
// standard+xterrain_gimrtn): the screen-space passes' G-buffer entry of an opaque surface that takes no reflection,
// written by the scene's own draw to gimrt.mjs's MRT outputs: the view normal octahedral-encoded ("gbuf"), roughness 0
// and metalness 0 ("gbm").
// (Roughness 0: r187 leaves the roughness of a material with no lighting model unset, 0; a roughness of 1 made the
// SSR composite blur the reflections of the surfaces around such a surface over it.) r187 sets mrt() on the whole
// scene pass, so every material of it writes the attachments;
// here the gi pass puts this part on the opaque materials that do not carry gi (Basic, Lambert, Phong, Toon, and
// Standard ones whose extension keeps gi out) while the scene pass writes the G-buffer (src/gi/reflection_probe.c).
// Without it such a surface left the attachments as the draws before it left them, so what SSR read under it depended
// on the draw order. (A normal that is not there, a geometry without normals, writes the one facing the camera.)
import { gbufOutputs } from './gi_mrtenc.mjs';
export const name = 'gimrtn';
export async function apply({ TSL, kind, backend }) {
  if (kind === 'depth') return;
  return { mrt: gbufOutputs(TSL, backend, true, TSL.float(0), TSL.float(0)) };
}
