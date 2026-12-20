/* Debug command `screen`: where nodes are on the picture, for tools that follow things in a recording (romdev's
 * frame({op:'video'}) sidecar, a tutorial's arrows and highlights).
 *
 *   screen <node> [<node>...] [view=<i>]   one reply, now
 *   screen watch <node>[@<view>] ...      every frame from now, at the frame's end, into debug fields
 *   screen watch off                      stop
 *
 * Nodes are named as `get` names them (#uid, /root/Level/Piece, Level/Piece), or by a bare name, which finds the first
 * node of that name in tree order.
 *
 * A box is {x, y, w, h, cx, cy, visible} in the window's drawable pixels (the picture a host captures), with the same
 * box in canvas pixels under "canvas":
 *   - a Node3D: the world box of every visible mesh under it (an instanced mesh's instances each count), its eight
 *     corners projected through the view's camera as it last drew (three.c's matrices, interpolation included), the
 *     screen rectangle around them; a node with no mesh is the point at its position (w = h = 0). Corners behind
 *     the camera are left out ("clipped": true); every corner behind gives visible false.
 *   - a Control: its global rectangle (UI units times the UI scale).
 *   - any other Node2D: the point at its position through the canvas camera.
 * visible: the node is visible in the tree and its box meets the view's rectangle.
 *
 * Split screen: a view is a camera and its rectangle (cw_canvas_views3d, player order). A one-shot reply gives each
 * node in view 0, or the view named by view=<i>; with more than one view and no view=, each node also lists
 * "views": its box in every view. A watched node is boxed in its @<view> (default 0).
 *
 * Timing: the debug channel answers at the start of a frame, before its tick, so a one-shot reply describes the
 * picture the PREVIOUS frame drew ("drawn_frame"). Watched nodes are boxed at the end of each frame, after it drew,
 * into the debug fields screen.box (8 floats a node: x, y, w, h, cx, cy, visible, view; drawable pixels),
 * screen.n and screen.frame (the frame drawn, as drawn_frame counts it), so a host that reads fields after a frame gets that frame's boxes. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "scene_internal.h"
#include "cartwheel/pick3d.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render2d.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene.h"
#include "cartwheel/scene2d.h"
#include "cartwheel/ui.h"
#include "three.h"
#include "render3d_internal.h"

#define WATCH_MAX 16
#define WATCH_STRIDE 8

cw_vec2 cw__r2d_window_canvas_size(void); /* render2d/batch.c: the last window pass's canvas */
extern void (*cw__debug_frame_end_hook)(void); /* debug/channel.c calls it at every frame's end */

typedef struct box {
  float x, y, w, h; /* canvas pixels */
  bool visible, clipped, point;
  float depth;
} box;

static struct {
  cw_node node[WATCH_MAX];
  int view[WATCH_MAX];
  int n;
  float out[WATCH_MAX * WATCH_STRIDE];
  int32_t count, frame;
  bool fields;
} W;

/* the canvas of the window's last 2D pass, the logical window before the first */
static cw_vec2 canvas_size(void) {
  cw_vec2 s = cw__r2d_window_canvas_size();
  if (s.x > 0 && s.y > 0) return s;
  int w = 0, h = 0;
  cw_window_size(&w, &h);
  return (cw_vec2){ (float)w, (float)h };
}

/* ── finding nodes ──────────────────────────────────────────────────── */

typedef struct find_ctx { const char *name; cw_node hit; } find_ctx;
static bool find_visit(cw_node n, void *u) {
  find_ctx *f = u;
  if (cw_node_valid(f->hit)) return false;
  const char *nm = cw_node_name(n);
  if (nm && !strcmp(nm, f->name)) { f->hit = n; return false; }
  return true;
}

/* #uid, a path from the root, or a bare name (the first node of that name, tree order); null when none */
static cw_node find_node(const char *ref) {
  cw_tree *t = cw_current_tree();
  if (!t || !ref || !*ref) return (cw_node){ 0 };
  if (ref[0] == '#' || !strncmp(ref, "uid:", 4)) {
    const char *num = ref[0] == '#' ? ref + 1 : ref + 4;
    char *end;
    unsigned long long uid = strtoull(num, &end, 10);
    return *num && !*end ? cw_node_by_uid(t, uid) : (cw_node){ 0 };
  }
  cw_node n = cw_node_get(cw_tree_root(t), ref);
  if (cw_node_valid(n) || strchr(ref, '/')) return n;
  find_ctx f = { ref, { 0 } };
  cw_node_walk(cw_tree_root(t), find_visit, &f);
  return f.hit;
}

/* ── boxes ──────────────────────────────────────────────────────────── */

typedef struct acc {
  const t3_mat4 *vp; /* projection * view */
  cw_rect rect;      /* the view, canvas pixels */
  float x0, y0, x1, y1, depth;
  int front, behind;
} acc;

static void add_point(acc *a, t3_vec3 p) {
  const float *m = a->vp->e;
  float cx = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
  float cy = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
  float cw = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  if (!(cw > 1e-6f)) { a->behind++; return; }
  float nx = cx / cw, ny = cy / cw;
  float sx = a->rect.x + (nx * 0.5f + 0.5f) * a->rect.w, sy = a->rect.y + (0.5f - ny * 0.5f) * a->rect.h;
  if (!a->front++) a->x0 = a->x1 = sx, a->y0 = a->y1 = sy, a->depth = cw;
  a->x0 = fminf(a->x0, sx), a->x1 = fmaxf(a->x1, sx), a->y0 = fminf(a->y0, sy), a->y1 = fmaxf(a->y1, sy);
  a->depth = fminf(a->depth, cw);
}

static void add_box(acc *a, const t3_box3 *b, const t3_mat4 *world) {
  for (int k = 0; k < 8; k++) {
    t3_vec3 c = { k & 1 ? b->max.x : b->min.x, k & 2 ? b->max.y : b->min.y, k & 4 ? b->max.z : b->min.z };
    add_point(a, t3_vec3_apply_mat4(c, world));
  }
}

static int add_meshes(acc *a, t3_object *o) {
  if (!o || !o->visible) return 0;
  int n = 0;
  if (o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH) {
    t3_geometry *g = ((t3_mesh *)o)->geometry;
    if (g && g->attributes[T3_ATTR_POSITION]) {
      if (!g->has_bounding_box) t3_geometry_compute_bounding_box(g);
      if (o->type == T3_INSTANCED_MESH) {
        t3_instanced_mesh *im = (t3_instanced_mesh *)o;
        const float *ia = im->instance_matrix ? (const float *)im->instance_matrix->array : NULL;
        for (int i = 0; ia && i < im->count; i++) {
          t3_mat4 inst, w;
          memcpy(inst.e, ia + i * 16, sizeof inst.e);
          t3_mat4_multiply(&w, &o->matrix_world, &inst);
          add_box(a, &g->bounding_box, &w);
        }
      } else add_box(a, &g->bounding_box, &o->matrix_world);
      n++;
    }
  }
  for (int i = 0; i < o->child_count; i++) n += add_meshes(a, o->children[i]);
  return n;
}

static bool meets(const box *b, cw_rect r) {
  return b->x + b->w >= r.x && b->y + b->h >= r.y && b->x <= r.x + r.w && b->y <= r.y + r.h;
}

/* the node's box in view v (canvas pixels) */
static box box_of(cw_node n, const cw_view3d *v) {
  box b = { 0 };
  bool shown = cw_node_visible_in_tree(n);
  if (cw_node_is(n, "Node3D")) {
    t3_camera *cam = v ? cw_camera3d_t3(v->camera) : NULL;
    if (!cam) return b;
    t3_mat4 vp;
    t3_mat4_multiply(&vp, &cam->projection_matrix, &cam->matrix_world_inverse);
    acc a = { &vp, v->rect, 0, 0, 0, 0, 0, 0, 0 };
    t3_object *o = cw_node3d_object(n);
    if (!add_meshes(&a, o) && o) {
      b.point = true;
      add_point(&a, t3_mat4_get_position(&o->matrix_world));
    }
    if (!a.front) return b; /* behind the camera: not visible */
    b.x = a.x0, b.y = a.y0, b.w = a.x1 - a.x0, b.h = a.y1 - a.y0;
    b.clipped = a.behind > 0;
    b.depth = a.depth;
    b.visible = shown && meets(&b, v->rect);
    return b;
  }
  if (cw_node_is(n, "Control")) {
    cw_rect r = cw_control_global_rect(n);
    float s = cw_ui_scale();
    b.x = r.x * s, b.y = r.y * s, b.w = r.w * s, b.h = r.h * s;
  } else if (cw_node_is(n, "Node2D")) {
    cw_vec2 p = cw_canvas_world_to_screen(cw_current_tree(), cw_node2d_global_position(n));
    b.x = p.x, b.y = p.y, b.point = true;
  } else return b;
  cw_vec2 cs = canvas_size();
  b.visible = shown && meets(&b, (cw_rect){ 0, 0, cs.x, cs.y });
  return b;
}

/* canvas pixels -> the window's drawable pixels (virtual canvas, letterbox and display density undone) */
static cw_rect to_drawable(float x, float y, float w, float h) {
  int lw = 0, lh = 0, dw = 0, dh = 0;
  cw_window_size(&lw, &lh);
  cw_drawable_size(&dw, &dh);
  float kx = lw > 0 && dw > 0 ? (float)dw / (float)lw : 1, ky = lh > 0 && dh > 0 ? (float)dh / (float)lh : 1;
  cw_vec2 a = cw_r2d_canvas_to_window((cw_vec2){ x, y }), c = cw_r2d_canvas_to_window((cw_vec2){ x + w, y + h });
  return (cw_rect){ a.x * kx, a.y * ky, (c.x - a.x) * kx, (c.y - a.y) * ky };
}

static void put_box(cw_reply *r, const box *b) {
  cw_rect d = to_drawable(b->x, b->y, b->w, b->h);
  cw_reply_printf(r, "\"x\":%.1f,\"y\":%.1f,\"w\":%.1f,\"h\":%.1f,\"cx\":%.1f,\"cy\":%.1f,\"visible\":%s", (double)d.x, (double)d.y,
                  (double)d.w, (double)d.h, (double)(d.x + d.w * 0.5f), (double)(d.y + d.h * 0.5f), b->visible ? "true" : "false");
  if (b->clipped) cw_reply_raw(r, ",\"clipped\":true");
  if (b->point) cw_reply_raw(r, ",\"point\":true");
  if (b->depth > 0) cw_reply_printf(r, ",\"depth\":%.3f", (double)b->depth);
  cw_reply_printf(r, ",\"canvas\":{\"x\":%.1f,\"y\":%.1f,\"w\":%.1f,\"h\":%.1f}", (double)b->x, (double)b->y, (double)b->w, (double)b->h);
}

/* ── watching ───────────────────────────────────────────────────────── */

static void watch_frame_end(void) {
  if (!W.n) return;
  cw_tree *t = cw_current_tree();
  cw_view3d v[CW_MAX_VIEWS];
  int nv = t ? cw_canvas_views3d(t, v, CW_MAX_VIEWS) : 0;
  for (int i = 0; i < W.n; i++) {
    float *o = W.out + i * WATCH_STRIDE;
    box b = { 0 };
    if (cw_node_valid(W.node[i])) b = box_of(W.node[i], W.view[i] < nv ? &v[W.view[i]] : NULL);
    cw_rect d = to_drawable(b.x, b.y, b.w, b.h);
    o[0] = d.x, o[1] = d.y, o[2] = d.w, o[3] = d.h, o[4] = d.x + d.w * 0.5f, o[5] = d.y + d.h * 0.5f;
    o[6] = b.visible ? 1.0f : 0.0f, o[7] = (float)W.view[i];
  }
  W.count = W.n;
  W.frame = (int32_t)cw_frame_index() - 1; /* the frame index has already moved on at a frame's end */
}

/* ── the command ────────────────────────────────────────────────────── */

/* The object ID pass labels drawables, while a MeshInstance3D usually
 * owns a group one level above the drawable. Stop at nested node roots
 * so every imported submesh maps to its nearest owning scene node. */
typedef struct mesh_index {
  cw_map roots;
  cw_reply *reply;
  bool comma, materials;
} mesh_index;

static bool mark_root(cw_node n, void *user) {
  t3_object *o = cw_node3d_object(n);
  if (o) cw_map_set(&((mesh_index *)user)->roots, o->id, 1);
  return true;
}

/* Measure the edges of the transformed local box. A world-axis box
 * grows when a rigid object turns, even at constant scale. */
static void emit_world_size(cw_reply *r, const t3_object *o, t3_geometry *g) {
  if (o->type != T3_MESH || !g || g->morph_count) return;
  const t3_attribute *p = g->attributes[T3_ATTR_POSITION];
  if (!p || !p->array || p->type != T3_FLOAT32 || p->item_size != 3 || p->count <= 0) return;
  if (!g->has_bounding_box) t3_geometry_compute_bounding_box(g);
  const t3_box3 *b = &g->bounding_box;
  double size[] = { b->max.x - b->min.x, b->max.y - b->min.y, b->max.z - b->min.z };
  for (int k = 0; k < 3; k++) {
    const float *v = o->matrix_world.e + 4 * k;
    const double x = v[0], y = v[1], z = v[2];
    size[k] *= sqrt(x * x + y * y + z * z);
    if (!isfinite(size[k]) || size[k] < 0) return;
  }
  cw_reply_printf(r, ",\"worldSize\":[%.9g,%.9g,%.9g]", size[0], size[1], size[2]);
}

static void emit_mesh(mesh_index *index, cw_node owner, const t3_object *o) {
  if (o->type == T3_MESH || o->type == T3_SKINNED_MESH || o->type == T3_INSTANCED_MESH || o->type == T3_BATCHED_MESH) {
    char path[1024];
    int len = cw_node_path(owner, (cw_node){ 0 }, path, sizeof path);
    cw_reply_printf(index->reply, "%s{\"id\":%u,\"uid\":\"%llu\",\"path\":", index->comma ? "," : "",
                    (unsigned)o->id, (unsigned long long)cw_node_uid(owner));
    if (len > 0 && len < (int)sizeof path) cw_reply_str(index->reply, path);
    else cw_reply_raw(index->reply, "null");
    const t3_mesh *mesh = (const t3_mesh *)o;
    if (!index->materials) {
      emit_world_size(index->reply, o, mesh->geometry);
      /* Sample the live three.c flags, including submeshes below an
       * imported node. A cached scene property can disagree with them. */
      for (const t3_object *p = o; p; p = p->parent) {
        if (p->visible) continue;
        cw_reply_printf(index->reply, ",\"hiddenBy\":%u", (unsigned)p->id);
        if (p->name && *p->name && strlen(p->name) <= 80) {
          cw_reply_raw(index->reply, ",\"hiddenName\":");
          cw_reply_str(index->reply, p->name);
        }
        break;
      }
    }
    int lod = cw__mesh3d_draw_lod(owner, mesh);
    if (lod >= 0) cw_reply_printf(index->reply, ",\"lod\":%d", lod);
    if (index->materials) {
      cw_reply_raw(index->reply, ",\"materials\":[");
      for (int i = 0; i < mesh->material_count; i++) {
        const t3_material *m = mesh->materials[i];
        if (i) cw_reply_raw(index->reply, ",");
        if (!m) { cw_reply_raw(index->reply, "null"); continue; }
        cw_reply_printf(index->reply, "{\"id\":%u,\"name\":", (unsigned)m->id);
        if (m->name) cw_reply_str(index->reply, m->name);
        else cw_reply_raw(index->reply, "null");
        cw_reply_printf(index->reply, ",\"color\":[%.8g,%.8g,%.8g],\"roughness\":%.8g,\"metalness\":%.8g,"
                        "\"map\":%s,\"normalMap\":%s}", m->color.r, m->color.g, m->color.b, m->roughness, m->metalness,
                        m->map ? "true" : "false", m->normal_map ? "true" : "false");
      }
      cw_reply_raw(index->reply, "]");
    }
    cw_reply_raw(index->reply, "}");
    index->comma = true;
  }
  for (int i = 0; i < o->child_count; i++)
    if (!cw_map_get(&index->roots, o->children[i]->id, NULL)) emit_mesh(index, owner, o->children[i]);
}

static bool list_meshes(cw_node n, void *user) {
  t3_object *o = cw_node3d_object(n);
  if (o) emit_mesh(user, n, o);
  return true;
}

static void cmd_mesh_ids(int argc, const char **argv, cw_reply *r) {
  cw_tree *t = cw_current_tree();
  bool materials = argc == 2 && !strcmp(argv[1], "materials");
  if (!t || (argc != 1 && !materials)) { cw_reply_error(r, "mesh_ids [materials] requires a scene tree"); return; }
  mesh_index index = { .reply = r, .materials = materials };
  cw_map_init(&index.roots, CW_MEM_SCENE);
  cw_node_walk(cw_tree_root(t), mark_root, &index);
  cw_reply_raw(r, materials ? "{\"meshes\":[" : "{\"visibility\":1,\"meshes\":[");
  cw_node_walk(cw_tree_root(t), list_meshes, &index);
  cw_reply_raw(r, "]}");
  cw_map_free(&index.roots);
}

static void cmd_screen(int argc, const char **argv, cw_reply *r) {
  cw_tree *t = cw_current_tree();
  if (!t) { cw_reply_error(r, "no scene tree (this app does not run one: cw_scene_app or cw_set_current_tree)"); return; }
  if (argc < 2) { cw_reply_error(r, "usage: screen <node> [<node>...] [view=<i>] | screen watch <node>[@<view>] ... | screen watch off"); return; }
  if (!strcmp(argv[1], "watch")) {
    if (argc < 3) { cw_reply_error(r, "usage: screen watch <node>[@<view>] ... | screen watch off"); return; }
    if (!strcmp(argv[2], "off")) {
      W.n = W.count = 0;
      memset(W.out, 0, sizeof W.out);
      cw_reply_raw(r, "{\"watching\":0}");
      return;
    }
    if (argc - 2 > WATCH_MAX) { cw_reply_error(r, "screen watch: at most %d nodes", WATCH_MAX); return; }
    cw_node nodes[WATCH_MAX];
    int views[WATCH_MAX];
    for (int i = 2; i < argc; i++) {
      char ref[256];
      snprintf(ref, sizeof ref, "%s", argv[i]);
      char *at = strrchr(ref, '@');
      views[i - 2] = 0;
      if (at) { views[i - 2] = atoi(at + 1); *at = 0; }
      nodes[i - 2] = find_node(ref);
      if (!cw_node_valid(nodes[i - 2])) { cw_reply_error(r, "screen watch: no node '%s' (#uid, a path, or a node's name; `tree` lists them)", ref); return; }
      if (views[i - 2] < 0 || views[i - 2] >= CW_MAX_VIEWS) { cw_reply_error(r, "screen watch: view %d of '%s' is out of range", views[i - 2], ref); return; }
    }
    W.n = argc - 2;
    memcpy(W.node, nodes, sizeof(cw_node) * (size_t)W.n);
    memcpy(W.view, views, sizeof(int) * (size_t)W.n);
    cw_reply_printf(r, "{\"watching\":%d,\"field\":\"screen.box\",\"stride\":%d,\"layout\":[\"x\",\"y\",\"w\",\"h\",\"cx\",\"cy\",\"visible\",\"view\"],\"nodes\":[", W.n, WATCH_STRIDE);
    for (int i = 0; i < W.n; i++) {
      char path[512];
      cw_node_path(W.node[i], (cw_node){ 0 }, path, sizeof path);
      cw_reply_printf(r, "%s{\"index\":%d,\"offset\":%d,\"view\":%d,\"path\":", i ? "," : "", i, i * WATCH_STRIDE, W.view[i]);
      cw_reply_str(r, path);
      cw_reply_raw(r, "}");
    }
    cw_reply_raw(r, "]}");
    return;
  }
  int want = -1, nref = 0;
  const char *refs[32];
  for (int i = 1; i < argc; i++) {
    if (!strncmp(argv[i], "view=", 5)) want = atoi(argv[i] + 5);
    else if (nref < 32) refs[nref++] = argv[i];
  }
  cw_view3d v[CW_MAX_VIEWS];
  int nv = cw_canvas_views3d(t, v, CW_MAX_VIEWS);
  if (want >= 0 && want >= nv) { cw_reply_error(r, "screen: view %d, and the canvas shows %d view(s)", want, nv); return; }
  int dw = 0, dh = 0;
  cw_drawable_size(&dw, &dh);
  cw_vec2 cs = canvas_size();
  cw_reply_printf(r, "{\"drawn_frame\":%lld,\"drawable\":[%d,%d],\"canvas\":[%.0f,%.0f],\"views\":%d,\"view\":%d,\"nodes\":[",
                  (long long)cw_frame_index() - 1, dw, dh, (double)cs.x, (double)cs.y, nv, want < 0 ? 0 : want);
  for (int i = 0; i < nref; i++) {
    cw_node n = find_node(refs[i]);
    if (!cw_node_valid(n)) {
      cw_reply_raw(r, i ? "," : "");
      cw_reply_raw(r, "{\"node\":");
      cw_reply_str(r, refs[i]);
      cw_reply_raw(r, ",\"error\":\"no such node (#uid, a path, or a node's name; `tree` lists them)\",\"visible\":false}");
      continue;
    }
    char path[512];
    cw_node_path(n, (cw_node){ 0 }, path, sizeof path);
    cw_reply_printf(r, "%s{\"node\":", i ? "," : "");
    cw_reply_str(r, refs[i]);
    cw_reply_raw(r, ",\"path\":");
    cw_reply_str(r, path);
    cw_reply_printf(r, ",\"uid\":%llu,\"type\":\"%s\",", (unsigned long long)cw_node_uid(n), cw_node_get_type(n)->name);
    box b = box_of(n, nv ? &v[want < 0 ? 0 : want] : NULL);
    put_box(r, &b);
    if (want < 0 && nv > 1 && cw_node_is(n, "Node3D")) {
      cw_reply_raw(r, ",\"views\":[");
      for (int k = 0; k < nv; k++) {
        box bk = box_of(n, &v[k]);
        cw_reply_printf(r, "%s{\"view\":%d,", k ? "," : "", k);
        put_box(r, &bk);
        cw_reply_raw(r, "}");
      }
      cw_reply_raw(r, "]");
    }
    cw_reply_raw(r, "}");
  }
  cw_reply_raw(r, "]}");
}

void cw__screen_register_debug_command(void) {
  cw__tree_command("mesh_ids", "mesh_ids [materials]: map object ids to node paths, uids and optional material slots", cmd_mesh_ids);
  cw__tree_command("screen", "screen <node> [<node>...] [view=<i>]: where nodes are on the picture the last frame drew: "
                             "{x,y,w,h,cx,cy,visible} in drawable pixels (a Node3D's mesh box through its view's camera, a "
                             "Control's rectangle, a Node2D's point), per view in split screen; screen watch <node>[@<view>] "
                             "... boxes them at every frame's end into the debug field screen.box (8 floats each: x,y,w,h,cx,"
                             "cy,visible,view); screen watch off stops", cmd_screen);
  if (!W.fields) {
    W.fields = true;
    cw_debug_field("screen.box", W.out, CW_DBG_F32, WATCH_MAX * WATCH_STRIDE);
    cw_debug_i32("screen.n", &W.count);
    cw_debug_i32("screen.frame", &W.frame);
  }
  cw__debug_frame_end_hook = watch_frame_end;
}
