#include "forest.h"

// The baseline submits each piece separately. Retain the original materials,
// vertex colors, placements, lighting and camera path when optimizing it.
void populate(t3_renderer *renderer, t3_scene *scene, t3_geometry **shapes, t3_material **materials) {
  t3_renderer_set_auto_instancing(renderer,false);
  for (int i = 0; i < PIECES; ++i) {
    const piece *p = &pieces[i];
    t3_mesh *mesh = t3_mesh_new(shapes[p->shape], materials[p->material]);
    t3_object_set_position(mesh,p->position.x,p->position.y,p->position.z);
    t3_object_set_quaternion(mesh,p->rotation);
    t3_object_set_scale(mesh,p->scale.x,p->scale.y,p->scale.z);
    t3_object_add((t3_object *)scene, (t3_object *)mesh);
    t3_release(mesh);
  }
}
