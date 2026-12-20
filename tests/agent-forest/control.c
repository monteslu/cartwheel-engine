// Grader control. Group only identical pairs and preserve every matrix.
#include "forest.h"
void populate(t3_renderer *renderer, t3_scene *scene, t3_geometry **shapes, t3_material **materials) {
  (void)renderer;
  int count[SHAPES][MATERIALS] = {0};
  for (int i=0; i<PIECES; ++i) count[pieces[i].shape][pieces[i].material]++;
  for (int s=0; s<SHAPES; ++s) for (int m=0; m<MATERIALS; ++m) if (count[s][m]) {
    t3_instanced_mesh *mesh = t3_instanced_mesh_new(shapes[s], materials[m], count[s][m]);
    int n=0;
    for (int i=0; i<PIECES; ++i) {
      const piece *p=&pieces[i];
      if (p->shape!=s || p->material!=m) continue;
      t3_mat4 matrix;
      t3_mat4_compose(&matrix,p->position,p->rotation,p->scale);
      t3_instanced_mesh_set_matrix_at(mesh,n++,&matrix);
    }
    t3_object_add((t3_object *)scene,(t3_object *)mesh);
    t3_release(mesh);
  }
}
