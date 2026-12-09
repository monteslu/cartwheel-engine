/* A terrain layer's texels block-compressed ahead of time (tools/cwpack makes them, src/terrain reads them): a
 * ".cwlayer" file beside each layer image a scene names (Terrain3D layer<N>_albedo / layer<N>_normal), holding that
 * image's mip chain in BC7 (three.c T3_RGBA_BPTC_FORMAT), level 0 first, each level its 4 x 4 blocks row by row.
 * The mip levels are made the way the GPU makes the RGBA8 arrays' (layer_bc_mip_down), so a device with BC7 draws
 * what a device without draws but for the compression. A file whose image is not CW_LAYER_BC_TILE square has no
 * levels (levels 0): the terrain then keeps its RGBA8 arrays. Shared by cwpack and the engine: plain C, no engine
 * types. */
#ifndef CW_TERRAIN_LAYER_BC_H
#define CW_TERRAIN_LAYER_BC_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define CW_LAYER_BC_MAGIC 0x594C5743u /* "CWLY" */
#define CW_LAYER_BC_VERSION 1u
#define CW_LAYER_BC_TILE 1024 /* the terrain's layer tile (terrain_internal.h TR_TILE) */
#define CW_LAYER_BC_FORMAT 36492u /* three.c T3_RGBA_BPTC_FORMAT (BC7) */

typedef struct {
  uint32_t magic, version, tile, levels, format;
} cw_layer_bc_header;

/* the levels of a tile, down to 1 x 1, and the bytes of level l (BC7: 16 bytes a 4 x 4 block, a level under 4 texels
 * on a side one block) */
static inline int cw_layer_bc_levels(int tile) {
  int n = 0;
  for (int w = tile; w >= 1; w /= 2) n++;
  return n;
}
static inline size_t cw_layer_bc_level_bytes(int tile, int l) {
  int w = tile >> l;
  if (w < 1) w = 1;
  size_t b = (size_t)((w + 3) / 4);
  return b * b * 16;
}
static inline size_t cw_layer_bc_bytes(int tile) {
  size_t n = 0;
  for (int l = 0; l < cw_layer_bc_levels(tile); l++) n += cw_layer_bc_level_bytes(tile, l);
  return n;
}

/* one mip level from the one above (w x w RGBA8 to w/2 x w/2), as three.c's WebGPU mip pass gives it on the test GPUs
 * (RDNA 3 with RADV: every value the same over six levels of random texels): each texel the 2 x 2 box of the
 * level above, a sum s of four bytes, s / 4 rounded with halves down but for 510 / 4, which goes to 128 (the filter
 * rounds in floating point, where only 127.5 / 255 = 0.5 is exact) */
static inline void cw_layer_bc_mip_down(const uint8_t *src, int w, uint8_t *dst) {
  int nw = w / 2;
  for (int y = 0; y < nw; y++)
    for (int x = 0; x < nw; x++)
      for (int k = 0; k < 4; k++) {
        const uint8_t *p = src + ((size_t)(2 * y) * w + 2 * x) * 4 + k;
        int s = p[0] + p[4] + p[(size_t)w * 4] + p[(size_t)w * 4 + 4];
        dst[((size_t)y * nw + x) * 4 + k] = (uint8_t)(s == 510 ? 128 : (s + 1) >> 2);
      }
}

#endif
