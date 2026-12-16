#pragma once
#include "cartwheel/physics.h"

/* Process-local image, valid only for the world that made it. */
typedef struct cw__world3_image cw__world3_image;
cw__world3_image *cw__world3_save(cw_world3d world, size_t *bytes, uint64_t *hash);
bool cw__world3_restore(cw_world3d world, const cw__world3_image *image);
void cw__world3_image_free(cw__world3_image *image);
