// three.c generator extension "gimrt" (composed after "gi": states like standard+shadow+senv+l1101+xcluster_csm_gi_gimrt):
// the screen-space passes' G-buffer written by the scene's own draw, as MRT outputs beside the colour (r187's mrt(),
// as its SSR and SSGI examples set on their scene pass), instead of a second draw of the scene (src/gi/ssr.c).
// Two outputs, as the original port's scene pass writes its normal and its reflection terms to attachments of their
// own: "gbuf" the view space normal (after normal maps) octahedral-encoded in r and g (an RG16F attachment), "gbm"
// roughness in r and metalness in g (RG8). On GL the two stay one output (an RGBA16F attachment: the normal in r and
// g, roughness, metalness), as before: radeonsi's GL drew the colour of a scene pass with the two attachments a few
// levels apart from one without them (gate ssr-mask), which WebGPU does not. The gi pass puts the part on the materials that carry "gi" when the scene
// pass can take the attachments (t3_renderer_mrt_supported; src/gi/reflection_probe.c); gi_mrt.c gathers them into the
// half-size G-buffer the screen-space passes read (the gibuf program's first mode: normal, roughness, metalness).
import { gbufOutputs } from './gi_mrtenc.mjs';
export const name = 'gimrt';
export async function apply({ TSL, kind, backend }) {
  if (kind === 'depth') return;
  return { mrt: gbufOutputs(TSL, backend, false, TSL.roughness, TSL.metalness) };
}
