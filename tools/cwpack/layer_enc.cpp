// A terrain layer image -> its ".cwlayer" file (src/terrain/layer_bc.h): the mip chain the GPU would make, each level
// BC7 (Basis Universal's bc7e_scalar, the slow preset: about a second a 1024 x 1024 layer). Single-threaded on
// purpose: identical input must give identical bytes.
#include <stdlib.h>
#include <string.h>

#include "basisu_bc7e_scalar.h"

extern "C" {
#include "cwpack.h"
#include "../../src/terrain/layer_bc.h"
}

extern "C" uint8_t *cwp_layer_encode(const uint8_t *rgba, int w, int h, size_t *out_len) {
  cw_layer_bc_header hd = { CW_LAYER_BC_MAGIC, CW_LAYER_BC_VERSION, CW_LAYER_BC_TILE, 0, CW_LAYER_BC_FORMAT };
  const int tile = CW_LAYER_BC_TILE;
  bool fits = w == tile && h == tile;   // (another size: no levels, the engine keeps its RGBA8 arrays)
  size_t body = fits ? cw_layer_bc_bytes(tile) : 0;
  uint8_t *out = (uint8_t *)malloc(sizeof hd + body + 1);
  if (!out) return NULL;
  if (fits) hd.levels = (uint32_t)cw_layer_bc_levels(tile);
  memcpy(out, &hd, sizeof hd);
  *out_len = sizeof hd + body;
  if (!fits) return out;
  static bool inited;
  if (!inited) { bc7e_scalar::bc7e_compress_block_init(); inited = true; }
  bc7e_scalar::bc7e_compress_block_params p;
  bc7e_scalar::bc7e_compress_block_params_init_slow(&p, false);
  uint8_t *cur = (uint8_t *)malloc((size_t)tile * tile * 4), *next = (uint8_t *)malloc((size_t)tile * tile);
  uint32_t *px = (uint32_t *)malloc((size_t)tile * tile * 4);
  if (!cur || !next || !px) { free(cur); free(next); free(px); free(out); return NULL; }
  memcpy(cur, rgba, (size_t)tile * tile * 4);
  uint8_t *dst = out + sizeof hd;
  for (int l = 0, lw = tile; l < (int)hd.levels; l++, lw /= 2) {
    int bw = (lw + 3) / 4;
    for (int by = 0; by < bw; by++)
      for (int bx = 0; bx < bw; bx++)
        for (int y = 0; y < 4; y++)
          for (int x = 0; x < 4; x++) {
            int sx = bx * 4 + x < lw ? bx * 4 + x : lw - 1, sy = by * 4 + y < lw ? by * 4 + y : lw - 1;
            memcpy(&px[((size_t)by * bw + bx) * 16 + (size_t)y * 4 + x], cur + ((size_t)sy * lw + sx) * 4, 4);
          }
    bc7e_scalar::bc7e_compress_blocks((uint32_t)bw * (uint32_t)bw, (uint64_t *)dst, px, &p);
    dst += cw_layer_bc_level_bytes(tile, l);
    if (lw > 1) {
      cw_layer_bc_mip_down(cur, lw, next);
      uint8_t *t = cur; cur = next; next = t;
    }
  }
  free(cur); free(next); free(px);
  return out;
}
