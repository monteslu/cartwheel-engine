/* Engine-made copies of a game's material: a MeshInstance3D's opacity under 1 draws its meshes with transparent
 * copies (src/scene/render3d.c), an impostor crossfade fades the mesh with copies (src/visibility/visibility.c), a
 * Surface node draws its meshes with copies carrying its surface (src/render/surface.c). Each frame the copy takes
 * every value its source holds now (colour, emissive, roughness, maps, ...) but its shading parts (its own: the
 * lighting walk's and a surface's), then its own overrides, so a game that
 * writes its material (a colour every frame, a map swapped) sees the write drawn while a copy stands in for it. */
#ifndef CW_MATERIAL_FOLLOW_H
#define CW_MATERIAL_FOLLOW_H

#include <stdbool.h>

#include "three.h"

typedef struct cw__material_override {
  float opacity;        /* the source's opacity times this */
  bool transparent;     /* drawn transparent whatever the source says */
  bool shadow_dither;   /* enable fractional shadow coverage on the copy */
  bool no_depth_write;  /* writes no depth */
} cw__material_override;

/* copy takes src's values, then o's overrides (NULL: none); its version moves when anything changed. True when it did. */
bool cw__material_follow(t3_material *copy, const t3_material *src, const cw__material_override *o);

#endif
