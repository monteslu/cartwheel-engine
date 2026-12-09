/* terrain_bc7: a terrain's layer arrays block-compressed (src/terrain/layer_bc.h). One layer of cobbles (gen.mjs) over
 * gently rolling ground, seen from 6 m up, near and far: cwpack writes the layer images' BC7 mip chains beside them,
 * and a device that samples BC7 draws the terrain from those (debug field host.terrain.bc7 1), one that does not from the
 * images as before. Gate terrain-bc7.
 *
 * Switches (engine): CW_TEST_TERRAIN_BC=0 the RGBA8 arrays wherever BC7 is sampled (the gate's reference);
 * CW_TEST_TERRAIN_BC_SWAP=1 the albedo and normal BC7 arrays swapped (the gate's control: far from the reference). */
#include "cartwheel/scene_file.h"

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
  static cw_app_desc base = { .title = "terrain_bc7", .width = 960, .height = 540, .debug = true };
  return cw_scene_app("main.cwscene", &base);
}
