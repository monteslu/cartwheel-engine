// The near terrain with its near-ground options (terrain_shading.mjs, fx): what terrain.mjs is, plus uv rotation and
// scale read from the nearest control texel, macro variation and parallax occlusion. Drawn instead of it only while a
// terrain uses one of them (terrain_render.c, near_ext), so a terrain that uses none pays nothing; the rotation blend
// across texels is terrainfxminuv.mjs.
import { applyTerrain } from './terrain_shading.mjs';
export const name = 'terrainfxmin';
export const apply = (ctx) => applyTerrain(ctx, 'min', true);
