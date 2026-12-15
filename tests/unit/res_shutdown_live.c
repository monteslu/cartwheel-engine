/* unit_res_shutdown_live: a game that ends while it still holds things of its resources (tests/res-shutdown-live.mjs).
 *
 * A game has no duty to release what it loaded before it ends, and most do not: the instances of a glTF scene stay
 * in a three.c scene of the game's own that nothing frees, or under a node whose object the game kept a reference
 * to (the tree is freed at shutdown, the object is not), and a material or mesh taken from a scene (a `#material/0`
 * sub-resource) is never given back. cw_res_shutdown frees every resource whatever holds it, so it must let go of
 * those instead of calling them errors: debug builds of such games stopped at shutdown ("a glTF scene freed with N
 * live instances", "sub-resource ... still referenced while its parent is freed").
 *
 * RES_HOLD picks what this app holds when it ends: instances, subs, or both (the default). It runs a few frames
 * (CW_FRAMES) and ends; its exit status is the result. */
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/gpu.h"
#include "cartwheel/platform.h"
#include "cartwheel/resource.h"
#include "cartwheel/scene.h"
#include "three.h"

static cw_tree *tree;
static t3_scene *own_scene; /* never freed, like a game that draws with three.c itself */

static void init(void *u) {
  (void)u;
  const char *hold = getenv("RES_HOLD");
  bool inst = !hold || !strcmp(hold, "both") || !strcmp(hold, "instances");
  bool subs = !hold || !strcmp(hold, "both") || !strcmp(hold, "subs");
  cw_res box = cw_res_load("models/box.glb", 0), man = cw_res_load("models/man.glb", 0);
  int held_inst = 0, held_subs = 0;
  tree = cw_tree_new();
  if (inst) {
    /* in a scene of the game's own: nothing frees it */
    own_scene = t3_scene_new();
    t3_object *a = cw_gltf_instantiate(box), *b = cw_gltf_instantiate(man);
    if (!a || !b) CW_FATAL("res_shutdown_live: the scenes did not instantiate");
    t3_object_add((t3_object *)own_scene, a), t3_object_add((t3_object *)own_scene, b);
    t3_release(a), t3_release(b);
    held_inst += 2;
    /* under a node, the game keeping its own reference: the tree's free at shutdown does not destroy it */
    cw_node n = cw_node_new("Node3D", "Held");
    cw_node_add_child(cw_tree_root(tree), n);
    t3_object *grp = t3_group_new(), *c = cw_gltf_instantiate(man);
    if (!c) CW_FATAL("res_shutdown_live: the scene did not instantiate");
    t3_object_add(grp, c);
    cw_node3d_set_object(n, grp);
    t3_release(grp);
    held_inst++;
    /* and one the game gave back, which must not count */
    t3_object *d = cw_gltf_instantiate(box);
    t3_release(d);
  }
  if (subs) {
    /* a material and a mesh taken from the scenes and never released */
    cw_res m = cw_res_load("models/box.glb#material/0", CW_RES_MATERIAL), g = cw_res_load("models/man.glb#mesh/0/0", 0);
    if (!cw_res_material(m) || !cw_res_mesh(g)) CW_FATAL("res_shutdown_live: the sub-resources did not load");
    held_subs += 2;
  }
  if (!inst) cw_res_release(box), cw_res_release(man); /* (the sub-resources alone hold the scenes) */
  cw_info("res_shutdown_live: holding %d instances (%d of box, %d of man), %d sub-resources", held_inst,
          cw_gltf_instance_count(box), cw_gltf_instance_count(man), held_subs);
}
static void render(void *u, double a) {
  (void)u, (void)a;
  cw_gpu_clear_window(0.1f, 0.3f, 0.5f, 1);
}
static void shutdown(void *u) {
  (void)u;
  cw_tree_free(tree); /* as the scene runner frees its tree */
  cw_info("res_shutdown_live: shutting down");
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  return (cw_app_desc){ .title = "res_shutdown_live", .width = 64, .height = 64, .debug = true, .init = init, .render = render, .shutdown = shutdown };
}
