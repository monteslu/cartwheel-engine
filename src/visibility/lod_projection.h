#pragma once
#include <math.h>
#include "three.h"

/* Pixel scale of a world-space error. Use the projection actually drawn,
 * including lens zoom, and the nearest depth of the bounding sphere along
 * camera -Z. Radial distance would understate the scale near screen edges. */
typedef struct cw__lod_projection {
  float pixels;
  t3_vec3 forward;
  bool ortho;
} cw__lod_projection;

static inline cw__lod_projection cw__lod_lens(const t3_camera *camera, float height) {
  const float *m = camera->base.matrix_world.e;
  return (cw__lod_projection){
    fabsf(camera->projection_matrix.e[5]) * height * 0.5f,
    t3_vec3_normalize((t3_vec3){ -m[8], -m[9], -m[10] }),
    camera->base.type == T3_ORTHOGRAPHIC_CAMERA
  };
}

static inline float cw__lod_depth(const cw__lod_projection *lens, float dx, float dy, float dz, float radius) {
  return dx * lens->forward.x + dy * lens->forward.y + dz * lens->forward.z - radius;
}

static inline float cw__lod_pixels(const cw__lod_projection *lens, float dx, float dy, float dz, float radius, float distance) {
  if (lens->ortho) return lens->pixels;
  /* For perspective (x/z, y/z), an error along Z also moves the
   * silhouette. The largest singular value of the derivative is
   * length(position) / z^2. Bound both terms over the entire sphere. */
  float z = fmaxf(cw__lod_depth(lens, dx, dy, dz, radius), 1e-3f);
  return lens->pixels * fmaxf(distance + radius, z) / (z * z);
}

/* A manager shares the camera calculation across every glTF instance. */
int cw__gltf_lod_projected(t3_object *instance, const cw__lod_projection *lens, t3_vec3 eye, float max_error_px,
                           float *peak_px, int *peak_level);
