/* screen_track: things that move on a table, for the `screen` debug command (src/scene/screen_cmd.c): where a node
 * is on the picture, so a tool can follow it (romdev's video sidecar, a tutorial's arrows).
 *
 * A dark board; "Runner", a magenta piece (a body and a head under one Node3D) that circles the board; "Card", a
 * flat green card that slides back and forth; "Decoy", a still blue piece (the wrong node a control names). Every
 * colour is emissive and saturated, so a test finds each thing's pixels by colour. The motion follows the frame
 * index, so frame N is the same picture on every run.
 *
 * Test switches (cw_test_env, read at frame 2): ST_MODE=split (two views, the second camera across the table).
 *
 * Debug state: st.frame, st.mode. */
#include <math.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/pick3d.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"

static struct {
  cw_node world, cam, cam2, runner, card, decoy;
  int32_t frame, mode;
  bool ready;
} S;

static cw_node mesh(cw_node parent, const char *name, const char *prim, t3_vec3 at, t3_vec3 size, float r, float g, float b, float glow) {
  cw_node m = cw_node_new("MeshInstance3D", name);
  cw_node_add_child(parent, m);
  cw_node_set(m, "primitive", cw_val_enum(prim));
  cw_node_set(m, "size", cw_val_vec3(size.x, size.y, size.z));
  cw_node_set(m, "color", cw_val_color(r, g, b, 1));
  cw_node_set(m, "roughness", cw_val_float(0.8f));
  if (glow > 0) cw_node_set(m, "emissive", cw_val_color(r * glow, g * glow, b * glow, 1));
  cw_node3d_set_position(m, at);
  return m;
}

static cw_node piece(const char *name, float r, float g, float b) {
  cw_node p = cw_node_new("Node3D", name);
  cw_node_add_child(S.world, p);
  mesh(p, "Body", "CYLINDER", (t3_vec3){ 0, 0.25f, 0 }, (t3_vec3){ 0.7f, 0.5f, 0 }, r, g, b, 1.5f);
  mesh(p, "Head", "SPHERE", (t3_vec3){ 0, 0.65f, 0 }, (t3_vec3){ 0.4f, 0.4f, 0.4f }, r, g, b, 1.5f);
  return p;
}

static void init(void *u) {
  (void)u;
  cw_tree *t = cw_scene_app_tree();
  S.world = cw_node_get(cw_tree_root(t), "World");
  S.cam = cw_node_get(S.world, "Camera");
  S.cam2 = cw_node_get(S.world, "Camera2");
  cw_node3d_look_at(S.cam, (t3_vec3){ 0, 0, 0.4f }, (t3_vec3){ 0, 1, 0 });
  cw_node3d_look_at(S.cam2, (t3_vec3){ 0, 0, -0.4f }, (t3_vec3){ 0, 1, 0 });
  mesh(S.world, "Board", "BOX", (t3_vec3){ 0, -0.1f, 0 }, (t3_vec3){ 9, 0.2f, 9 }, 0.08f, 0.08f, 0.09f, 0);
  S.runner = piece("Runner", 1, 0.05f, 1);
  S.decoy = piece("Decoy", 0.1f, 0.25f, 1);
  cw_node3d_set_position(S.decoy, (t3_vec3){ -3, 0, -3 });
  S.card = mesh(S.world, "Card", "BOX", (t3_vec3){ 0, 0.02f, 2.5f }, (t3_vec3){ 0.9f, 0.04f, 1.3f }, 0.1f, 1, 0.15f, 1.5f);
  cw_debug_i32("st.frame", &S.frame);
  cw_debug_i32("st.mode", &S.mode);
}

static void place(void) {
  float a = (float)S.frame * 0.03f;
  cw_node3d_set_position(S.runner, (t3_vec3){ 2.6f * cosf(a), 0, 2.2f * sinf(a) });
  cw_node3d_set_position(S.card, (t3_vec3){ 3.0f * sinf((float)S.frame * 0.02f), 0.02f, 2.5f });
}

static void update(void *u, double dt) {
  (void)u, (void)dt;
  S.frame = (int32_t)cw_frame_index();
  if (!S.ready && S.frame >= 2) {
    const char *m = cw_test_env("ST_MODE");
    S.mode = m && !strcmp(m, "split") ? 1 : 0;
    if (S.mode) {
      cw_node cams[2] = { S.cam, S.cam2 };
      cw_pipeline_split(cw_pipeline_of(cw_scene_app_tree()), cams, 2);
    }
    S.ready = true;
  }
  place();
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc, (void)argv;
  static cw_app_desc base = { .title = "screen_track", .width = 1280, .height = 720, .debug = true, .init = init, .update = update };
  return cw_scene_app("main.cwscene", &base);
}
