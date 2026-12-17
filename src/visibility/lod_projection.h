#pragma once
#include <math.h>
#include "three.h"

static inline float cw__lod_depth(const t3_lod_projection *lens, float dx, float dy, float dz, float radius) {
  return dx * lens->forward.x + dy * lens->forward.y + dz * lens->forward.z - radius;
}

/* A manager shares the camera calculation across every glTF instance. */
int cw__gltf_lod_projected(t3_object *instance, const t3_lod_projection *lens, t3_vec3 eye, float max_error_px,
                           float *peak_px, int *peak_level);

/* The level of this glTF primitive alone, or -1 for untracked geometry. */
int cw__gltf_geometry_lod(const t3_geometry *geometry);
