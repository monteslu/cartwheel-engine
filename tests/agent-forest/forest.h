#pragma once
#include "three.h"

enum { SHAPES=13, MATERIALS=17, PIECES=10661 };
typedef struct {
  int shape, material;
  t3_vec3 position;
  t3_quat rotation;
  t3_vec3 scale;
} piece;
extern const piece pieces[PIECES];
void populate(t3_renderer *renderer, t3_scene *scene, t3_geometry **shapes, t3_material **materials);
