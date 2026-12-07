// The near terrain with its near-ground options and the uv rotation blend (terrain_shading.mjs, fx, uvBlend): what
// terrainfx.mjs is, plus control texels of different uv rotation or scale read and blended across the texel. Drawn
// instead of it only while a terrain with uv_blend has neighbouring texels that differ (terrain_render.c, near_ext).
import { applyTerrain } from './terrain_shading.mjs';
export const name = 'terrainfxuv';
export const apply = (ctx) => applyTerrain(ctx, 'high', true, true);
