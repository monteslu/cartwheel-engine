/* Distance LOD for procedural meshes: the chunks and their levels (procedural_lod.c). */
#ifndef CW_PROCEDURAL_LOD_H
#define CW_PROCEDURAL_LOD_H
#include "cartwheel/render3d.h"

typedef struct cw__plod_chunk {
  t3_mesh *mesh;           /* drawn: the source's material, the level's geometry */
  t3_geometry *level[8];   /* retained; level 0 = the source's triangles there, exactly */
  float error[8];          /* object-space error of each level (0 for level 0) */
  int tris[8];
  int levels, lod;
  int shadow_lod;          /* the level the shadow maps draw (its geometry the mesh's shadow_geometry), -1: lod's */
} cw__plod_chunk;

typedef struct cw__plod {
  t3_mesh *src;            /* the caller's mesh (retained; not drawn) */
  t3_object *root;         /* the group of chunks that draws in its place (retained) */
  t3_material *mat_seen;   /* the source's material at the last sync */
  cw__plod_chunk *chunks;
  int count;
} cw__plod;

/* NULL: the mesh cannot be cut (not a plain T3_MESH of one material, morph targets, groups, a draw range, an
 * instanced attribute, positions not float xyz) */
cw__plod *cw__plod_build(t3_mesh *src, const cw_procedural_lod_desc *desc);
void cw__plod_free(cw__plod *pl);
void cw__plod_sync(cw__plod *pl);
void cw__plod_set_level(cw__plod *pl, int chunk, int level);
void cw__plod_set_shadow_level(cw__plod *pl, int chunk, int level);
#endif
