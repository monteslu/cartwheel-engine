/* glTF importer: any glTF 2.0 (.gltf + .bin, or .glb) in, one GLB out that
 * three.c's GLTFLoader (behind the engine's loader) reads.
 *
 *   mesh.optimize   true: per primitive vertex-cache and overdraw order,
 *                   then vertex-fetch order (unused vertices dropped) over
 *                   the vertex buffer the primitives share
 *   animation.rotation_error_degrees: local rotation tolerance for linear quaternion tracks
 *   animation.translation_error, animation.scale_error: linear key reduction per axis (off by default)
 *   mesh.expand_instances false: convert EXT_mesh_gpu_instancing transforms to child nodes
 *   mesh.prune_unused false: remove unreachable materials, textures, images and samplers
 *   mesh.compact_skin false: drop unweighted palette slots without deleting nodes
 *   mesh.reduce_skin false: merge duplicate joints and normalize the four strongest influences
 *   mesh.orthogonalize_tangents false: project float tangents onto their normal plane during optimization
 *   mesh.deduplicate  false: weld only byte-identical attribute and morph streams
 *   mesh.lods       "0.5 0.25": simplified index buffers at those triangle
 *                   ratios (meshopt_simplify), listed in the primitive's
 *                   extras.cw_lods; "" for none
 *   mesh.lod_error  0.02: the simplifier's error bound (relative to extent)
 *   mesh.lod_uv_weight 0: optional TEXCOORD_0 weight in the simplification metric
 *   mesh.compress   false: EXT_meshopt_compression on vertex and index data
 *                   (the engine decodes it at load)
 *   texture.*       embedded images (see import_texture.c)
 *
 * Everything else in the file passes through untouched (materials,
 * animations, skins, extensions), external images stay external (cwpack
 * imports them as their own resources, shared with anything else using
 * them) and external buffers are folded into the GLB. */
#include <math.h>
#include <pthread.h>
#include <stdlib.h>
#include <unistd.h>
#include <string.h>
#include "three.h" /* before windows.h defines near and far */
#ifdef _WIN32
#include <windows.h> /* GetSystemInfo */
#endif

#include "cwpack.h"
#include "gltf_doc.h"
#include "meshoptimizer.h"
#include "xatlas_c.h"

#define CW_MESH_MAX_LODS_IMPORT 7 /* cartwheel/resource.h CW_MESH_MAX_LODS - 1 */

typedef struct {
  cwj *acc;
  const uint8_t *data;
  size_t stride, es;
  int count;
} acc_view;

static bool acc_resolve(cw_gltf_doc *d, cwj *accessors, int ai, acc_view *o) {
  memset(o, 0, sizeof *o);
  cwj *a = cwj_at(accessors, ai);
  if (!a || cwj_get(a, "sparse")) return false;
  int bv = (int)cwj_int(a, "bufferView", -1);
  if (bv < 0 || bv >= d->view_count || !d->views[bv].data) return false;
  o->acc = a;
  o->es = (size_t)cw_gltf_accessor_elem_size(a);
  if (!o->es) return false;
  cwj *view = cwj_at(cwj_get(d->root, "bufferViews"), bv);
  size_t stride = (size_t)cwj_int(view, "byteStride", 0);
  o->stride = stride ? stride : o->es;
  o->count = (int)cwj_int(a, "count", 0);
  size_t off = (size_t)cwj_int(a, "byteOffset", 0);
  size_t len = d->views[bv].len;
  if (o->count <= 0 || o->stride < o->es || off > len || o->es > len - off ||
      (size_t)(o->count - 1) > (len - off - o->es) / o->stride) return false;
  o->data = d->views[bv].data + off;
  return true;
}

static double comp_value(const uint8_t *p, int ct) {
  switch (ct) {
  case 5120: return *(const int8_t *)p;
  case 5121: return *p;
  case 5122: { int16_t v; memcpy(&v, p, 2); return v; }
  case 5123: { uint16_t v; memcpy(&v, p, 2); return v; }
  case 5125: { uint32_t v; memcpy(&v, p, 4); return v; }
  default: { float v; memcpy(&v, p, 4); return v; }
  }
}

/* The parent keeps its original index, transform, animations and children.
 * Append one placement per row so the renderer, bounds and collision baker
 * all consume the same hierarchy. Never copy the mesh data. */
static bool expand_node(cw_gltf_doc *d, cwj *nodes, cwj *node, cwj *attrs, const char *name, int id) {
  static const char *const keys[] = {"TRANSLATION", "ROTATION", "SCALE"};
  static const char *const props[] = {"translation", "rotation", "scale"};
  cwj *accessors = cwj_get(d->root, "accessors"), *meshes = cwj_get(d->root, "meshes");
  cwj *children = cwj_get(node, "children");
  double mesh = cwj_num_or(cwj_get(node, "mesh"), -1);
  if (!meshes || !(mesh >= 0 && mesh < meshes->count && floor(mesh) == mesh) ||
      cwj_get(node, "skin") || cwj_get(node, "weights") || (children && children->type != CWJ_ARR)) {
    cwp_report("%s: mesh.expand_instances needs an unskinned mesh without node weights at node %d", name, id);
    return false;
  }
  if (!attrs || attrs->type != CWJ_OBJ || !attrs->count || !accessors) {
    cwp_report("%s: mesh.expand_instances needs transform attributes at node %d", name, id);
    return false;
  }
  acc_view streams[3] = {0};
  int types[3] = {0}, count = 0;
  for (int j = 0; j < attrs->count; j++) {
    int k = 0;
    while (k < 3 && strcmp(keys[k], attrs->keys[j])) k++;
    double ai = cwj_num_or(attrs->items[j], -1);
    if (k == 3 || types[k]) {
      cwp_report("%s: mesh.expand_instances unsupported or duplicate attribute %s at node %d", name, attrs->keys[j], id);
      return false;
    }
    if (!(ai >= 0 && ai < accessors->count && floor(ai) == ai) ||
        !acc_resolve(d, accessors, (int)ai, &streams[k])) {
      cwp_report("%s: mesh.expand_instances needs a dense accessor for %s at node %d", name, keys[k], id);
      return false;
    }
    cwj *acc = streams[k].acc, *norm = cwj_get(acc, "normalized");
    const char *shape = cwj_string(acc, "type");
    int ct = (int)cwj_int(acc, "componentType", 0);
    bool plain = ct == 5126 && (!norm || (norm->type == CWJ_BOOL && !norm->b));
    bool packed = k == 1 && (ct == 5120 || ct == 5122) && norm && norm->type == CWJ_BOOL && norm->b;
    if (!shape || strcmp(shape, k == 1 ? "VEC4" : "VEC3") || (!plain && !packed)) {
      cwp_report("%s: mesh.expand_instances needs %s for %s at node %d", name,
                 k == 1 ? "float or normalized signed byte/short VEC4" : "float VEC3", keys[k], id);
      return false;
    }
    if (count && count != streams[k].count) {
      cwp_report("%s: mesh.expand_instances %s at node %d has %d rows, expected %d", name, keys[k], id, streams[k].count, count);
      return false;
    }
    types[k] = ct;
    count = streams[k].count;
  }
  if (!children) {
    children = cwj_arr();
    cwj_set(node, "children", children);
  }
  for (int i = 0; i < count; i++) {
    cwj *copy = cwj_obj();
    cwj_set(copy, "mesh", cwj_num(mesh));
    cwj_push(children, cwj_num(nodes->count));
    cwj_push(nodes, copy);
    for (int k = 0; k < 3; k++) {
      if (!types[k]) continue;
      const acc_view *v = &streams[k];
      const int lanes = k == 1 ? 4 : 3;
      double x[4], length2 = 0;
      for (int c = 0; c < lanes; c++) {
        double value = comp_value(v->data + i*v->stride + c*(v->es/lanes), types[k]);
        if (!isfinite(value)) {
          cwp_report("%s: mesh.expand_instances nonfinite %s at node %d row %d", name, keys[k], id, i);
          return false;
        }
        if (types[k] != 5126) value = fmax(-1, value / (types[k] == 5120 ? 127 : 32767));
        x[c] = value;
        length2 += value * value;
      }
      /* Signed byte quantization has up to 1/254 error per lane.
       * Restore unit length before collision and height fitting. */
      if (k == 1 && fabs(length2 - 1) > (types[k] == 5120 ? 0.02 : 0.001)) {
        cwp_report("%s: mesh.expand_instances invalid ROTATION quaternion at node %d row %d", name, id, i);
        return false;
      }
      double factor = k == 1 ? 1 / sqrt(length2) : 1;
      cwj *vector = cwj_arr();
      for (int c = 0; c < lanes; c++) cwj_push(vector, cwj_numf((float)(x[c] * factor)));
      cwj_set(copy, props[k], vector);
    }
  }
  cwj_remove(node, "mesh");
  return true;
}

static bool expand_instances(cw_gltf_doc *d, const char *name) {
  const char *ext = "EXT_mesh_gpu_instancing";
  cwj *nodes = cwj_get(d->root, "nodes"), *clips = cwj_get(d->root, "animations");
  int original = nodes ? nodes->count : 0;
  for (int i = 0; clips && i < clips->count; i++) {
    cwj *channels = cwj_get(clips->items[i], "channels");
    for (int j = 0; channels && j < channels->count; j++) {
      cwj *target = cwj_get(channels->items[j], "target");
      const char *path = cwj_string(target, "path");
      int id = (int)cwj_int(target, "node", -1);
      if (path && !strcmp(path, "weights") && cwj_get(cwj_get(cwj_at(nodes, id), "extensions"), ext)) {
        cwp_report("%s: mesh.expand_instances cannot move animated morph weights at node %d", name, id);
        return false;
      }
    }
  }
  for (int i = 0; i < original; i++) {
    cwj *node = nodes->items[i], *extensions = cwj_get(node, "extensions");
    cwj *instances = cwj_get(extensions, ext);
    if (!instances) continue;
    if (!expand_node(d, nodes, node, cwj_get(instances, "attributes"), name, i)) return false;
    cwj_remove(extensions, ext);
    if (!extensions->count) cwj_remove(node, "extensions");
  }
  cw_gltf_doc_drop_extension(d->root, ext);
  return true;
}

/* Measure referenced vertices in the default scene. A parent transform leaves
 * original node indices, animation targets and shared mesh data intact. */
typedef struct {
  cw_gltf_doc *doc;
  cwj *nodes, *accessors;
  bool *seen;
  double lo, hi;
} height_scan;

static bool read_vector(cwj *v, int n, double *out) {
  if (!v || v->type != CWJ_ARR || v->count != n) return false;
  for (int i = 0; i < n; i++) {
    out[i] = cwj_num_or(v->items[i], NAN);
    if (!isfinite(out[i])) return false;
  }
  return true;
}

static bool local_matrix(cwj *node, t3_mat4 *m) {
  cwj *matrix = cwj_get(node, "matrix"), *t = cwj_get(node, "translation"),
      *r = cwj_get(node, "rotation"), *s = cwj_get(node, "scale");
  if (matrix) {
    double e[16];
    if (t || r || s || !read_vector(matrix, 16, e) || e[3] || e[7] || e[11] || e[15] != 1) return false;
    for (int i = 0; i < 16; i++) m->e[i] = (float)e[i];
  } else {
    double p[3] = {0}, q[4] = {0,0,0,1}, scale[3] = {1,1,1};
    if ((t && !read_vector(t, 3, p)) || (r && !read_vector(r, 4, q)) || (s && !read_vector(s, 3, scale))) return false;
    if (fabs(q[0]*q[0] + q[1]*q[1] + q[2]*q[2] + q[3]*q[3] - 1) > 0.0001) return false;
    t3_mat4_compose_d(m, p, q, scale);
  }
  return true;
}

static bool measure_primitive(height_scan *h, cwj *prim, const float *e) {
  acc_view pos, idx;
  int ai = (int)cwj_int(cwj_get(prim, "attributes"), "POSITION", -1);
  if (!acc_resolve(h->doc, h->accessors, ai, &pos) || pos.count <= 0 ||
      !cwj_string(pos.acc, "type") || strcmp(cwj_string(pos.acc, "type"), "VEC3")) return false;
  int ct = (int)cwj_int(pos.acc, "componentType", 0);
  if (ct != 5126 && (ct < 5120 || ct > 5123)) return false;
  cwj *norm = cwj_get(pos.acc, "normalized");
  double divisor = 1;
  if (norm && norm->b) {
    if (ct == 5126) return false;
    const double maxval[] = {127,255,32767,65535};
    divisor = maxval[ct - 5120];
  }
  int count = pos.count, it = 0;
  if (cwj_get(prim, "indices")) {
    if (!acc_resolve(h->doc, h->accessors, (int)cwj_int(prim, "indices", -1), &idx) ||
        !cwj_string(idx.acc, "type") || strcmp(cwj_string(idx.acc, "type"), "SCALAR")) return false;
    it = (int)cwj_int(idx.acc, "componentType", 0);
    if (it != 5121 && it != 5123 && it != 5125) return false;
    count = idx.count;
  }
  for (int i = 0; i < count; i++) {
    uint32_t v = it ? (uint32_t)comp_value(idx.data + i * idx.stride, it) : (uint32_t)i;
    if (v >= (uint32_t)pos.count) return false;
    double y = e[13];
    for (int k = 0; k < 3; k++) {
      double x = comp_value(pos.data + v * pos.stride + k * (pos.es / 3), ct);
      if (divisor != 1) x = fmax(-1, x / divisor);
      y += e[4*k+1] * x;
    }
    if (!isfinite(y)) return false;
    h->lo = fmin(h->lo, y);
    h->hi = fmax(h->hi, y);
  }
  return count > 0;
}

static bool measure_nodes(height_scan *h, cwj *list, const t3_mat4 *parent, int depth) {
  if (!list || list->type != CWJ_ARR || depth > 256) return false;
  for (int i = 0; i < list->count; i++) {
    double id = cwj_num_or(list->items[i], -1);
    if (!(id >= 0 && id < h->nodes->count && id == floor(id)) || h->seen[(int)id]) return false;
    h->seen[(int)id] = true;
    cwj *node = h->nodes->items[(int)id], *children = cwj_get(node, "children");
    t3_mat4 local, world;
    if (cwj_get(node, "skin") || cwj_get(cwj_get(node, "extensions"), "EXT_mesh_gpu_instancing") ||
        !local_matrix(node, &local)) return false;
    t3_mat4_multiply(&world, parent, &local);
    if (cwj_get(node, "mesh")) {
      cwj *mesh = cwj_at(cwj_get(h->doc->root, "meshes"), (int)cwj_int(node, "mesh", -1));
      cwj *prims = cwj_get(mesh, "primitives");
      if (!prims || prims->type != CWJ_ARR || cwj_get(mesh, "weights") || cwj_get(node, "weights")) return false;
      for (int j = 0; j < prims->count; j++)
        if (!measure_primitive(h, prims->items[j], world.e)) return false;
    }
    if (children && !measure_nodes(h, children, &world, depth+1)) return false;
  }
  return true;
}

static bool fit_scene(cw_gltf_doc *d, const cwp_settings *set, const char *name) {
  const char *height = cwp_settings_get(set, "mesh.height", NULL);
  if (height && !*height) height = NULL;
  bool ground = cwp_settings_bool(set, "mesh.ground", false);
  if (!height && !ground) return true;
  char *end;
  double target = height ? strtod(height, &end) : 0;
  if (height && (*end || !isfinite(target) || target <= 0)) {
    cwp_report("%s: mesh.height must be a positive finite number", name);
    return false;
  }
  cwj *scenes = cwj_get(d->root, "scenes");
  /* A root shared with another scene cannot also become a child. */
  if (!scenes || scenes->count != 1) {
    cwp_report("%s: mesh.height/mesh.ground require exactly one scene", name);
    return false;
  }
  cwj *scene = cwj_at(scenes, (int)cwj_int(d->root, "scene", 0));
  cwj *roots = cwj_get(scene, "nodes"), *nodes = cwj_get(d->root, "nodes");
  t3_mat4 identity;
  t3_mat4_identity(&identity);
  height_scan h = {d, nodes, cwj_get(d->root, "accessors"), NULL, INFINITY, -INFINITY};
  if (nodes && nodes->type == CWJ_ARR && nodes->count) {
    h.seen = cw_calloc(nodes->count, sizeof(bool), CW_MEM_GENERAL);
    bool ok = measure_nodes(&h, roots, &identity, 0);
    cw_free(h.seen);
    if (!ok) h.lo = INFINITY;
  }
  if (!isfinite(h.lo) || (height && h.hi <= h.lo)) {
    cwp_report("%s: mesh.height/mesh.ground need measurable static default scene geometry (height needs Y extent)", name);
    return false;
  }
  float scale = height ? (float)(target / (h.hi - h.lo)) : 1;
  float offset = ground ? (float)(-h.lo * scale) : 0;
  if (!isfinite(scale) || scale <= 0 || !isfinite(offset)) {
    cwp_report("%s: mesh.height/mesh.ground transform out of range", name);
    return false;
  }
  cwj *wrapper = cwj_obj(), *sc = cwj_arr(), *tr = cwj_arr(), *next = cwj_arr();
  for (int i = 0; i < 3; i++) {
    cwj_push(sc, cwj_numf(scale));
    cwj_push(tr, cwj_numf(i == 1 ? offset : 0));
  }
  cwj_set(wrapper, "children", cwj_clone(roots));
  cwj_set(wrapper, "scale", sc);
  cwj_set(wrapper, "translation", tr);
  cwj_push(next, cwj_num(nodes->count));
  cwj_push(nodes, wrapper);
  cwj_set(scene, "nodes", next);
  return true;
}

/* recompute accessor min/max over tight data (vertices may have been dropped) */
static void recompute_bounds(cwj *a, const uint8_t *data, int count, size_t es) {
  if (!cwj_get(a, "min") && !cwj_get(a, "max")) return;
  int ct = (int)cwj_int(a, "componentType", 5126);
  int cs = ct == 5120 || ct == 5121 ? 1 : ct == 5122 || ct == 5123 ? 2 : 4;
  int nc = (int)(es / (size_t)cs);
  if (nc > 16 || !count) return;
  double mn[16], mx[16];
  for (int c = 0; c < nc; c++) { mn[c] = 1e300; mx[c] = -1e300; }
  for (int i = 0; i < count; i++)
    for (int c = 0; c < nc; c++) {
      double v = comp_value(data + (size_t)i * es + (size_t)c * cs, ct);
      if (v < mn[c]) mn[c] = v;
      if (v > mx[c]) mx[c] = v;
    }
  cwj *jmin = cwj_arr(), *jmax = cwj_arr();
  for (int c = 0; c < nc; c++) {
    cwj_push(jmin, ct == 5126 ? cwj_numf((float)mn[c]) : cwj_num(mn[c]));
    cwj_push(jmax, ct == 5126 ? cwj_numf((float)mx[c]) : cwj_num(mx[c]));
  }
  cwj_set(a, "min", jmin);
  cwj_set(a, "max", jmax);
}

typedef struct {
  char *sig;
  int *acc;       /* vertex accessors (attributes + morph targets) */
  int acc_n;
  int *mesh, *prim;
  int prim_n;
  bool ok;
} group;

static void add_int(int **a, int *n, int v) {
  *a = cw_realloc(*a, (size_t)(*n + 1) * sizeof **a, CW_MEM_GENERAL);
  (*a)[(*n)++] = v;
}

static void collect_attrs(cwj *attrs, char *sig, size_t cap, int **acc, int *n) {
  for (int i = 0; attrs && i < attrs->count; i++) {
    int ai = (int)cwj_num_or(attrs->items[i], -1);
    size_t k = strlen(sig);
    snprintf(sig + k, cap - k, "%s=%d;", attrs->keys[i], ai);
    if (acc) add_int(acc, n, ai);
  }
}

/* new index accessor data: u16 when it fits */
static int write_indices(cw_gltf_doc *d, cwj *acc, const uint32_t *ix, size_t n, size_t nv, cw_meshopt_mode codec) {
  bool u16 = nv <= 65535;
  size_t bytes = n * (u16 ? 2 : 4);
  uint8_t *b = cw_alloc(bytes ? bytes : 1, CW_MEM_GENERAL);
  for (size_t i = 0; i < n; i++) {
    if (u16) ((uint16_t *)b)[i] = (uint16_t)ix[i];
    else ((uint32_t *)b)[i] = ix[i];
  }
  int v = cw_gltf_doc_add_view(d, b, bytes, 0, 34963);
  if (codec != CW_MESHOPT_NONE && n % 3 == 0) {
    d->views[v].compress = codec;
    d->views[v].count = (int)n;
    d->views[v].stride = u16 ? 2 : 4;
  }
  cwj_set(acc, "bufferView", cwj_num(v));
  cwj_remove(acc, "byteOffset");
  cwj_set(acc, "componentType", cwj_num(u16 ? 5123 : 5125));
  cwj_set(acc, "count", cwj_num((double)n));
  cwj_set(acc, "type", cwj_str("SCALAR"));
  cwj_remove(acc, "min");
  cwj_remove(acc, "max");
  cwj_remove(acc, "normalized");
  return v;
}

static int new_accessor(cwj *root) {
  cwj *accs = cwj_get(root, "accessors");
  cwj_push(accs, cwj_obj());
  return accs->count - 1;
}

/* three.c reads only set zero. Combine repeated joint indices before
 * truncation, with stable input order for equal weights. Work on fresh
 * accessors: source streams can be shared with unrelated primitives. */
typedef struct { acc_view view; int type, index; double scale; } skin_stream;
typedef struct { uint16_t joint; double weight; } skin_influence;

static bool skin_read(cw_gltf_doc *d, cwj *attrs, int slot, int count, skin_stream *s) {
  char key[32];
  bool weight = slot % 2 != 0;
  snprintf(key, sizeof key, "%s_%d", weight ? "WEIGHTS" : "JOINTS", slot / 2);
  double ai = cwj_num_or(cwj_get(attrs, key), -1);
  cwj *accessors = cwj_get(d->root, "accessors");
  if (ai < 0 || ai >= accessors->count || ai != floor(ai)) return false;
  s->index = (int)ai;
  if (!acc_resolve(d, accessors, s->index, &s->view) || s->view.count != count) return false;
  cwj *a = s->view.acc, *flag = cwj_get(a, "normalized");
  bool normalized = flag && flag->type == CWJ_BOOL && flag->b;
  if (!cwj_string(a, "type") || strcmp(cwj_string(a, "type"), "VEC4")) return false;
  s->type = (int)cwj_int(a, "componentType", 0);
  s->scale = !normalized ? 1.0 : s->type == 5121 ? 255.0 : 65535.0;
  if (s->type == 5126) return weight && !normalized;
  return (s->type == 5121 || s->type == 5123) && normalized == weight;
}

static double skin_component(const skin_stream *s, int vertex, int lane) {
  const acc_view *v = &s->view;
  return comp_value(v->data + vertex * v->stride + lane * (v->es / 4), s->type) / s->scale;
}

static int skin_write(cw_gltf_doc *d, uint8_t *data, int count, int type) {
  int id = new_accessor(d->root);
  cwj *a = cwj_at(cwj_get(d->root, "accessors"), id);
  int view = cw_gltf_doc_add_view(d, data, (size_t)count * (type == 5121 ? 4 : type == 5123 ? 8 : 16), 0, 34962);
  cwj_set(a, "bufferView", cwj_num(view));
  cwj_set(a, "componentType", cwj_num(type));
  cwj_set(a, "count", cwj_num(count));
  cwj_set(a, "type", cwj_str("VEC4"));
  return id;
}

static bool reduce_skin(cw_gltf_doc *d, cwj *attrs, int joints, bool *retired, int original_count) {
  if (!attrs || attrs->type != CWJ_OBJ) return false;
  int streams = 0;
  for (int k = 0; k < attrs->count; k++)
    if (!strncmp(attrs->keys[k], "JOINTS_", 7) || !strncmp(attrs->keys[k], "WEIGHTS_", 8)) streams++;
  cwj *pos = cwj_at(cwj_get(d->root, "accessors"), (int)cwj_int(attrs, "POSITION", -1));
  int count = (int)cwj_int(pos, "count", 0);
  if (streams < 2 || streams % 2 || count <= 0 || (size_t)count > SIZE_MAX / 16) return false;
  skin_stream *s = cw_alloc((size_t)streams * sizeof *s, CW_MEM_GENERAL);
  for (int k = 0; k < streams; k++) if (!skin_read(d, attrs, k, count, &s[k]) || s[k].index >= original_count) {
    cw_free(s);
    return false;
  }
  skin_influence *list = cw_alloc((size_t)streams * 2 * sizeof *list, CW_MEM_GENERAL);
  uint16_t *indices = cw_calloc((size_t)count, 8, CW_MEM_GENERAL);
  float *weights = cw_calloc((size_t)count, 16, CW_MEM_GENERAL);
  bool ok = true, changed = streams > 2;
  for (int v = 0; v < count && ok; v++) {
    int n = 0;
    for (int k = 0; k < streams && ok; k += 2) for (int lane = 0; lane < 4; lane++) {
      int joint = (int)skin_component(&s[k], v, lane);
      double w = skin_component(&s[k+1], v, lane);
      if (!isfinite(w) || w < 0 || joint >= joints) { ok = false; break; }
      if (!w) continue;
      int j = 0;
      while (j < n && list[j].joint != joint) j++;
      if (j == n) list[n++] = (skin_influence){ (uint16_t)joint, 0 };
      else changed = true;
      list[j].weight += w;
    }
    if (!n || !ok) { ok = false; break; }
    double sum = 0;
    int keep = n < 4 ? n : 4;
    for (int k = 0; k < keep; k++) {
      int best = k;
      for (int j = k + 1; j < n; j++) if (list[j].weight > list[best].weight) best = j;
      skin_influence item = list[best];
      memmove(list+k+1, list+k, (size_t)(best-k) * sizeof *list);
      list[k] = item;
      sum += item.weight;
    }
    if (fabs(sum - 1) > 0.001) changed = true;
    for (int k = 0; k < keep; k++) {
      indices[(size_t)v*4+k] = list[k].joint;
      weights[(size_t)v*4+k] = (float)(list[k].weight / sum);
    }
  }
  cw_free(list);
  if (ok && changed) for (int k = 0; k < streams; k++) retired[s[k].index] = true;
  cw_free(s);
  if (!ok || !changed) { cw_free(indices); cw_free(weights); return ok; }
  cwj_set(attrs, "JOINTS_0", cwj_num(skin_write(d, (uint8_t *)indices, count, 5123)));
  cwj_set(attrs, "WEIGHTS_0", cwj_num(skin_write(d, (uint8_t *)weights, count, 5126)));
  for (int k = 1; k < streams/2; k++) {
    char key[32];
    snprintf(key, sizeof key, "JOINTS_%d", k); cwj_remove(attrs, key);
    snprintf(key, sizeof key, "WEIGHTS_%d", k); cwj_remove(attrs, key);
  }
  return true;
}

static bool convert_skins(cw_gltf_doc *d, const char *name, bool *retired, int original_count) {
  cwj *nodes = cwj_get(d->root, "nodes"), *skins = cwj_get(d->root, "skins"), *meshes = cwj_get(d->root, "meshes");
  for (int m = 0; meshes && m < meshes->count; m++) {
    int joints = -1;
    for (int i = 0; nodes && i < nodes->count; i++) {
      cwj *node = nodes->items[i];
      if (cwj_int(node, "mesh", -1) != m || !cwj_get(node, "skin")) continue;
      cwj *palette = cwj_get(cwj_at(skins, (int)cwj_int(node, "skin", -1)), "joints");
      if (!palette || palette->type != CWJ_ARR || !palette->count) {
        cwp_report("%s: missing joint palette at node %d", name, i);
        return false;
      }
      if (joints < 0 || palette->count < joints) joints = palette->count;
    }
    if (joints < 0) continue;
    cwj *ps = cwj_get(meshes->items[m], "primitives");
    for (int p = 0; ps && p < ps->count; p++) {
      if (!reduce_skin(d, cwj_get(ps->items[p], "attributes"), joints, retired, original_count)) {
        cwp_report("%s: mesh.reduce_skin needs paired dense streams, valid joint indices and nonnegative weights with a positive sum at mesh %d primitive %d", name, m, p);
        return false;
      }
    }
  }
  return true;
}

/* Preserve accessor numbers and any stream still shared by other users.
 * A dense accessor without a bufferView is zero-initialized by glTF. */
static void keep_streams(cwj *attrs, bool *retired, int count) {
  for (int k = 0; attrs && k < attrs->count; k++) {
    double id = cwj_num_or(attrs->items[k], -1);
    if (id >= 0 && id < count && id == floor(id)) retired[(int)id] = false;
  }
}

static void release_streams(cwj *root, bool *retired, int count) {
  cwj *a = cwj_get(root, "accessors"), *meshes = cwj_get(root, "meshes");
  for (int m = 0; meshes && m < meshes->count; m++) {
    cwj *ps = cwj_get(meshes->items[m], "primitives");
    for (int p = 0; ps && p < ps->count; p++) {
      cwj *prim = ps->items[p], *targets = cwj_get(prim, "targets");
      keep_streams(cwj_get(prim, "attributes"), retired, count);
      for (int t = 0; targets && t < targets->count; t++) keep_streams(targets->items[t], retired, count);
    }
  }
  cwj *nodes = cwj_get(root, "nodes"), *clips = cwj_get(root, "animations");
  for (int n = 0; nodes && n < nodes->count; n++) {
    cwj *ext = cwj_get(cwj_get(nodes->items[n], "extensions"), "EXT_mesh_gpu_instancing");
    keep_streams(cwj_get(ext, "attributes"), retired, count);
  }
  for (int i = 0; clips && i < clips->count; i++) {
    cwj *samplers = cwj_get(clips->items[i], "samplers");
    for (int j = 0; samplers && j < samplers->count; j++) keep_streams(samplers->items[j], retired, count);
  }
  cwj *skins = cwj_get(root, "skins");
  for (int s = 0; skins && s < skins->count; s++) {
    int id = (int)cwj_int(skins->items[s], "inverseBindMatrices", -1);
    if (id >= 0 && id < count) retired[id] = false;
  }
  for (int i = 0; i < count; i++) if (retired[i]) {
    cwj *acc = a->items[i];
    cwj_remove(acc, "bufferView");
    cwj_remove(acc, "byteOffset");
    cwj_remove(acc, "min");
    cwj_remove(acc, "max");
  }
}

static bool reduce_skins(cw_gltf_doc *d, const char *name) {
  cwj *a = cwj_get(d->root, "accessors");
  if (!a || !a->count) return true;
  int count = a->count;
  bool *retired = cw_calloc((size_t)count, sizeof *retired, CW_MEM_GENERAL);
  bool ok = convert_skins(d, name, retired, count);
  if (ok) release_streams(d->root, retired, count);
  cw_free(retired);
  return ok;
}

/* Mesh instances can share geometry but bind different skeletons. Connected
 * meshes and skins must agree on the new index of every retained slot.
 * Stable order lets shorter palettes use a prefix of the same remap. */
typedef struct { int parent, length, *map; } palette_group;

static int palette_root(palette_group *groups, int i) {
  while (i != groups[i].parent) {
    groups[i].parent = groups[groups[i].parent].parent;
    i = groups[i].parent;
  }
  return i;
}

static bool palette_indices(cw_gltf_doc *d, cwj *attrs, int limit, int *map, bool write, bool *retired) {
  if (!attrs || attrs->type != CWJ_OBJ) return false;
  int streams = 0;
  for (int i = 0; i < attrs->count; i++)
    if (!strncmp(attrs->keys[i], "JOINTS_", 7) || !strncmp(attrs->keys[i], "WEIGHTS_", 8)) streams++;
  cwj *pos = cwj_at(cwj_get(d->root, "accessors"), (int)cwj_int(attrs, "POSITION", -1));
  int count = (int)cwj_int(pos, "count", 0);
  if (!streams || streams % 2 || count <= 0 || (size_t)count > SIZE_MAX / 8) return false;
  for (int k = 0; k < streams; k += 2) {
    skin_stream j, w;
    if (!skin_read(d, attrs, k, count, &j) || !skin_read(d, attrs, k+1, count, &w)) return false;
    uint8_t *data = write ? cw_alloc((size_t)count * j.view.es, CW_MEM_GENERAL) : NULL;
    bool changed = false;
    for (int v = 0; v < count; v++) for (int lane = 0; lane < 4; lane++) {
      int slot = (int)skin_component(&j, v, lane);
      double weight = skin_component(&w, v, lane);
      if (slot >= limit || !isfinite(weight) || weight < 0) { cw_free(data); return false; }
      if (!write) {
        if (weight > 0) map[slot] = 1;
      } else {
        uint16_t next = map[slot] < 0 ? 0 : (uint16_t)map[slot];
        changed |= next != slot;
        size_t offset = (size_t)v * j.view.es + lane * (j.view.es / 4);
        if (j.type == 5121) data[offset] = (uint8_t)next;
        else memcpy(data + offset, &next, 2);
      }
    }
    if (!changed) { cw_free(data); continue; }
    char key[32];
    snprintf(key, sizeof key, "JOINTS_%d", k / 2);
    retired[j.index] = true;
    cwj_set(attrs, key, cwj_num(skin_write(d, data, count, j.type)));
  }
  return true;
}

static bool palette_bind(cw_gltf_doc *d, cwj *skin, const int *map, bool *retired, int original_count) {
  cwj *joints = cwj_get(skin, "joints");
  int kept = 0;
  for (int i = 0; i < joints->count; i++) if (map[i] >= 0) kept++;
  if (!kept) return false;
  if (kept == joints->count) return true;
  if (cwj_get(skin, "inverseBindMatrices")) {
    int old = (int)cwj_int(skin, "inverseBindMatrices", -1);
    acc_view v;
    if (old >= original_count || !acc_resolve(d, cwj_get(d->root, "accessors"), old, &v) ||
        v.count < joints->count || v.es != 64 || cwj_int(v.acc, "componentType", 0) != 5126 ||
        !cwj_string(v.acc, "type") || strcmp(cwj_string(v.acc, "type"), "MAT4")) return false;
    uint8_t *data = cw_alloc((size_t)kept * 64, CW_MEM_GENERAL);
    for (int i = 0; i < joints->count; i++) if (map[i] >= 0)
      memcpy(data + (size_t)map[i]*64, v.data + (size_t)i*v.stride, 64);
    int id = new_accessor(d->root);
    cwj *a = cwj_at(cwj_get(d->root, "accessors"), id);
    int view = cw_gltf_doc_add_view(d, data, (size_t)kept * 64, 0, 0);
    cwj_set(a, "bufferView", cwj_num(view));
    cwj_set(a, "componentType", cwj_num(5126));
    cwj_set(a, "count", cwj_num(kept));
    cwj_set(a, "type", cwj_str("MAT4"));
    cwj_set(skin, "inverseBindMatrices", cwj_num(id));
    retired[old] = true;
  }
  cwj *next = cwj_arr();
  for (int i = 0; i < joints->count; i++) if (map[i] >= 0) cwj_push(next, cwj_clone(joints->items[i]));
  cwj_set(skin, "joints", next);
  return true;
}

static bool compact_palettes(cw_gltf_doc *d, const char *name) {
  cwj *skins = cwj_get(d->root, "skins"), *nodes = cwj_get(d->root, "nodes");
  cwj *meshes = cwj_get(d->root, "meshes"), *a = cwj_get(d->root, "accessors");
  if (!skins || !skins->count || !meshes || !meshes->count || !nodes) return true;
  if (!a || !a->count) return false;
  int count = a->count;
  palette_group *groups = cw_calloc((size_t)skins->count, sizeof *groups, CW_MEM_GENERAL);
  int *binding = cw_calloc((size_t)meshes->count, sizeof *binding, CW_MEM_GENERAL);
  int *limit = cw_calloc((size_t)meshes->count, sizeof *limit, CW_MEM_GENERAL);
  bool *retired = cw_calloc((size_t)count, sizeof *retired, CW_MEM_GENERAL);
  bool ok = false;
  for (int s = 0; s < skins->count; s++) groups[s].parent = s;
  for (int i = 0; i < nodes->count; i++) {
    cwj *n = nodes->items[i];
    if (!cwj_get(n, "skin")) continue;
    int s = (int)cwj_int(n, "skin", -1), m = (int)cwj_int(n, "mesh", -1);
    cwj *joints = cwj_get(cwj_at(skins, s), "joints");
    if (!joints || joints->type != CWJ_ARR || !joints->count || joints->count > 65536 ||
        m < 0 || m >= meshes->count) goto done;
    if (limit[m]) groups[palette_root(groups, s)].parent = palette_root(groups, binding[m]);
    binding[m] = s;
    if (!limit[m] || joints->count < limit[m]) limit[m] = joints->count;
    groups[s].length = joints->count;
  }
  for (int s = 0; s < skins->count; s++) {
    palette_group *group = &groups[palette_root(groups, s)];
    if (groups[s].length > group->length) group->length = groups[s].length;
  }
  for (int s = 0; s < skins->count; s++) if (groups[s].length && groups[s].parent == s)
    groups[s].map = cw_calloc((size_t)groups[s].length, sizeof(int), CW_MEM_GENERAL);
  for (int pass = 0; pass < 2; pass++) {
    for (int m = 0; m < meshes->count; m++) if (limit[m]) {
      int *map = groups[palette_root(groups, binding[m])].map;
      cwj *ps = cwj_get(meshes->items[m], "primitives");
      for (int p = 0; ps && p < ps->count; p++)
        if (!palette_indices(d, cwj_get(ps->items[p], "attributes"), limit[m], map, pass != 0, retired)) goto done;
    }
    if (!pass) for (int s = 0; s < skins->count; s++) if (groups[s].map) {
      int next = 0;
      for (int i = 0; i < groups[s].length; i++) groups[s].map[i] = groups[s].map[i] ? next++ : -1;
    }
  }
  for (int s = 0; s < skins->count; s++) if (groups[s].length)
    if (!palette_bind(d, skins->items[s], groups[palette_root(groups, s)].map, retired, count)) goto done;
  release_streams(d->root, retired, count);
  ok = true;
done:
  if (!ok) cwp_report("%s: mesh.compact_skin needs dense paired skin streams, valid palettes and readable inverse bind matrices", name);
  for (int s = 0; s < skins->count; s++) cw_free(groups[s].map);
  cw_free(retired); cw_free(limit); cw_free(binding); cw_free(groups);
  return ok;
}

/* Each interior sample restricts the slopes from the last kept key. When
 * the next endpoint would violate any constraint, keep the previous key.
 * Both curves are piecewise linear, so bounding the error at source times
 * also bounds the intervals between them. */
static double key_value(const acc_view *v, int i, int axis) {
  return comp_value(v->data + v->stride * i + 4 * axis, 5126);
}

static int linear_keys(const acc_view *time, const acc_view *value, double error, int *keep) {
  double lo[3], hi[3];
  int n = 1, base = 0;
  keep[0] = 0;
  for (int i = 0; i < time->count; i++) {
    double t = key_value(time, i, 0);
    if (!isfinite(t) || t < 0 || (i && t <= key_value(time, i-1, 0))) return 0;
    for (int c = 0; c < 3; c++) if (!isfinite(key_value(value, i, c))) return 0;
    if (!i) continue;
    if (i > base + 1) {
      double dt = t - key_value(time, base, 0);
      for (int c = 0; c < 3; c++) {
        double slope = (key_value(value, i, c) - key_value(value, base, c)) / dt;
        if (slope < lo[c] || slope > hi[c]) {
          base = i-1;
          keep[n++] = base;
          break;
        }
      }
    }
    double dt = t - key_value(time, base, 0);
    for (int c = 0; c < 3; c++) {
      double delta = key_value(value, i, c) - key_value(value, base, c);
      double l = (delta-error)/dt, h = (delta+error)/dt;
      if (i == base+1 || l > lo[c]) lo[c] = l;
      if (i == base+1 || h < hi[c]) hi[c] = h;
    }
  }
  keep[n++] = time->count-1;
  return n;
}

/* Lift shortest-arc rotations to a continuous curve on the unit sphere.
 * The signs here are for comparison only. Emit the original key bytes. */
typedef struct {
  double q[4], time, angle;
} rotation_key;

static double rotation_dot(const rotation_key *a, const rotation_key *b) {
  double dot = 0;
  for (int c = 0; c < 4; c++) dot += a->q[c] * b->q[c];
  return dot;
}

static bool rotation_fits(const rotation_key *keys, int first, int last, double limit) {
  const rotation_key *a = keys + first, *b = keys + last;
  double dot = rotation_dot(a, b);
  /* Crossing a half turn can reverse the arc when played back. */
  if (dot <= 1e-6) return false;
  double angle = acos(fmin(1, dot)), inv = angle > 0 ? 1 / sin(angle) : 0;
  double span = b->time - a->time, previous = 0;
  for (int i = first + 1; i <= last; i++) {
    const rotation_key *k = keys + i;
    if (k->angle < 0) return false;
    if (limit == 0) {
      for (int c = 0; c < 4; c++) if (k->q[c] != a->q[c]) return false;
      continue;
    }
    double u = (k->time - a->time) / span;
    double s = angle > 0 ? sin((1-u)*angle)*inv : 1-u;
    double t = angle > 0 ? sin(u*angle)*inv : u;
    double sq = 0;
    for (int c = 0; c < 4; c++) {
      double diff = k->q[c] - (s*a->q[c] + t*b->q[c]);
      sq += diff * diff;
    }
    /* Over this source interval (unit duration) the two SLERPs satisfy
     * p'' = -alpha^2 p and q'' = -beta^2 q. For M = max |p-q|, the
     * linear interpolation remainder gives
     * M <= max(endpoint errors) + (alpha^2 M + |alpha^2-beta^2|)/8.
     * Bound the whole interval, including motion between source keys. */
    double error = sqrt(sq), alpha = k->angle;
    double beta = angle * ((k->time - keys[i-1].time) / span);
    if (fmax(previous, error) + fabs(alpha*alpha - beta*beta)/8 > limit*(1 - alpha*alpha/8)) return false;
    previous = error;
  }
  return true;
}

/* Bisect failed spans. Recursion depth is logarithmic even on noisy tracks. */
static int rotation_span(const rotation_key *keys, int first, int last, double limit, int *keep) {
  if (last == first + 1 || rotation_fits(keys, first, last, limit)) {
    keep[0] = last;
    return 1;
  }
  int mid = first + (last-first)/2;
  int n = rotation_span(keys, first, mid, limit, keep);
  return n + rotation_span(keys, mid, last, limit, keep+n);
}

static int rotation_keys(const acc_view *time, const acc_view *value, double degrees, int *keep) {
  rotation_key *keys = cw_calloc((size_t)time->count, sizeof *keys, CW_MEM_GENERAL);
  int n = 0;
  for (int i = 0; i < time->count; i++) {
    rotation_key *k = keys + i;
    k->time = key_value(time, i, 0);
    if (!isfinite(k->time) || k->time < 0 || (i && k->time <= keys[i-1].time)) goto done;
    for (int c = 0; c < 4; c++) k->q[c] = key_value(value, i, c);
    double length = sqrt(rotation_dot(k,k));
    if (!isfinite(length) || fabs(length-1) > .001) goto done;
    for (int c = 0; c < 4; c++) k->q[c] /= length;
    if (i) {
      double dot = rotation_dot(k-1,k);
      if (dot < 0) for (int c = 0; c < 4; c++) k->q[c] = -k->q[c];
      k->angle = fabs(dot) <= 1e-6 ? -1 : acos(fmin(1, fabs(dot)));
    }
  }
  /* A physical angle theta gives a quaternion chord of 2 sin(theta/4). */
  double limit = 2 * sin(degrees * (3.14159265358979323846 / 720));
  keep[0] = 0;
  n = 1 + rotation_span(keys, 0, time->count-1, limit, keep+1);
done:
  cw_free(keys);
  return n;
}

static int write_keys(cw_gltf_doc *d, const acc_view *v, const int *keep, int n) {
  uint8_t *data = cw_alloc(v->es * n, CW_MEM_GENERAL);
  for (int i = 0; i < n; i++) memcpy(data + i*v->es, v->data + keep[i]*v->stride, v->es);
  int view = cw_gltf_doc_add_view(d, data, v->es * n, 0, 0);
  cwj *a = cwj_clone(v->acc), *accessors = cwj_get(d->root, "accessors");
  cwj_set(a, "bufferView", cwj_num(view));
  cwj_set(a, "count", cwj_num(n));
  cwj_remove(a, "byteOffset");
  // Time bounds are unchanged. Output extrema may have been removed.
  if (v->es != 4) { cwj_remove(a, "min"); cwj_remove(a, "max"); }
  cwj_push(accessors, a);
  return accessors->count-1;
}

static bool reduce_clips(cw_gltf_doc *d, const cwp_settings *set, const char *name) {
  const char *settings[] = {"animation.translation_error", "animation.scale_error", "animation.rotation_error_degrees"};
  double limits[3] = {-1,-1,-1};
  for (int i = 0; i < 3; i++) {
    const char *s = cwp_settings_get(set, settings[i], NULL);
    if (!s) continue;
    char *end;
    limits[i] = strtod(s, &end);
    if (s == end || *end || !isfinite(limits[i]) || limits[i] < 0) {
      cwp_report("%s: expected a finite nonnegative %s", name, settings[i]);
      return false;
    }
  }
  if (limits[2] > 180) {
    cwp_report("%s: animation.rotation_error_degrees must be at most 180", name);
    return false;
  }
  cwj *clips = cwj_get(d->root, "animations"), *a = cwj_get(d->root, "accessors");
  if (!clips || !a || !a->count || (limits[0] < 0 && limits[1] < 0 && limits[2] < 0)) return true;
  int count = a->count;
  bool *retired = cw_calloc((size_t)count, sizeof *retired, CW_MEM_GENERAL);
  for (int i = 0; i < clips->count; i++) {
    cwj *channels = cwj_get(clips->items[i], "channels"), *samplers = cwj_get(clips->items[i], "samplers");
    if (!channels || !samplers || !samplers->count) continue;
    int *uses = cw_calloc((size_t)samplers->count, sizeof *uses, CW_MEM_GENERAL);
    for (int j = 0; j < channels->count; j++) {
      cwj *ch = channels->items[j];
      int index = (int)cwj_int(ch, "sampler", -1);
      if (index < 0 || index >= samplers->count) continue;
      const char *path = cwj_string(cwj_get(ch, "target"), "path");
      uses[index] |= path && !strcmp(path, "translation") ? 1 : path && !strcmp(path, "scale") ? 2 :
                     path && !strcmp(path, "rotation") ? 4 : 8;
    }
    for (int j = 0; j < samplers->count; j++) {
      double limit = uses[j] == 1 ? limits[0] : uses[j] == 2 ? limits[1] : uses[j] == 4 ? limits[2] : -1;
      cwj *s = samplers->items[j];
      const char *mode = cwj_string(s, "interpolation");
      if (limit < 0 || (mode && strcmp(mode, "LINEAR"))) continue;
      int in = (int)cwj_int(s, "input", -1), out = (int)cwj_int(s, "output", -1);
      acc_view time, value;
      if (in < 0 || out < 0 || in >= count || out >= count ||
          !acc_resolve(d, a, in, &time) || !acc_resolve(d, a, out, &value) ||
          time.count < 3 || time.count != value.count || time.es != 4 || value.es != (uses[j] == 4 ? 16 : 12) ||
          (uses[j] == 4 && (!cwj_string(value.acc, "type") || strcmp(cwj_string(value.acc, "type"), "VEC4"))) ||
          cwj_int(time.acc, "componentType", 0) != 5126 || cwj_int(value.acc, "componentType", 0) != 5126) continue;
      int *keep = cw_alloc((size_t)time.count * sizeof *keep, CW_MEM_GENERAL);
      int n = uses[j] == 4 ? rotation_keys(&time, &value, limit, keep)
                           : linear_keys(&time, &value, limit, keep);
      if (n > 0 && n < time.count) {
        cwj_set(s, "input", cwj_num(write_keys(d, &time, keep, n)));
        cwj_set(s, "output", cwj_num(write_keys(d, &value, keep, n)));
        retired[in] = retired[out] = true;
      }
      cw_free(keep);
    }
    cw_free(uses);
  }
  release_streams(d->root, retired, count);
  cw_free(retired);
  return true;
}

/* Atlas only primitives missing UV0. xatlas may split vertices at seams.
 * Copy all streams through xref, including joint weights and morph targets.
 * Keep any source accessor still used by another primitive. */
static bool atlas_add(cw_gltf_doc *d, xatlasAtlas *atlas, cwj *prim) {
  cwj *a = cwj_get(d->root, "accessors"), *attrs = cwj_get(prim, "attributes");
  acc_view p, ix;
  if (cwj_int(prim, "mode", 4) != 4 || cwj_get(attrs, "TANGENT") ||
      cwj_get(cwj_get(prim, "extensions"), "KHR_draco_mesh_compression") ||
      cwj_get(cwj_get(prim, "extras"), "cw_lods") ||
      !acc_resolve(d, a, (int)cwj_int(attrs, "POSITION", -1), &p) ||
      cwj_int(p.acc, "componentType", 0) != 5126 || p.es != 12) return false;
  xatlasMeshDecl decl;
  xatlasMeshDeclInit(&decl);
  float *points = cw_alloc((size_t)p.count * 12, CW_MEM_GENERAL);
  bool ok = true;
  for (int i = 0; i < p.count; i++) {
    memcpy(points + 3*(size_t)i, p.data + i*p.stride, 12);
    for (int j = 0; j < 3; j++) if (!isfinite(points[3*(size_t)i+j])) ok = false;
  }
  decl.vertexPositionData = points;
  decl.vertexPositionStride = 12;
  decl.vertexCount = p.count;
  uint32_t *indices = NULL;
  if (cwj_get(prim, "indices")) {
    ok = ok && acc_resolve(d, a, (int)cwj_int(prim, "indices", -1), &ix);
    int ct = ok ? (int)cwj_int(ix.acc, "componentType", 0) : 0;
    if ((ct != 5121 && ct != 5123 && ct != 5125) || !cwj_string(ix.acc, "type") ||
        strcmp(cwj_string(ix.acc, "type"), "SCALAR") || ix.count % 3) ok = false;
    if (ok) {
      indices = cw_alloc((size_t)ix.count * 4, CW_MEM_GENERAL);
      for (int i = 0; i < ix.count; i++) {
        indices[i] = (uint32_t)comp_value(ix.data + i*ix.stride, ct);
        if (indices[i] >= decl.vertexCount) ok = false;
      }
      decl.indexData = indices;
      decl.indexCount = ix.count;
      decl.indexFormat = XATLAS_INDEX_FORMAT_UINT32;
    }
  } else if (p.count % 3) ok = false;
  if (ok) ok = xatlasAddMesh(atlas, &decl, 0) == XATLAS_ADD_MESH_ERROR_SUCCESS;
  cw_free(indices);
  cw_free(points);
  return ok;
}

static bool atlas_streams(cw_gltf_doc *d, cwj *attrs, int *users, const xatlasMesh *mesh, int count) {
  cwj *accessors = cwj_get(d->root, "accessors");
  for (int i = 0; i < attrs->count; i++) {
    int ai = (int)cwj_num_or(attrs->items[i], -1);
    acc_view v;
    if (!acc_resolve(d, accessors, ai, &v) || v.count != count) return false;
    uint8_t *data = cw_alloc(v.es * mesh->vertexCount, CW_MEM_GENERAL);
    for (uint32_t j = 0; j < mesh->vertexCount; j++)
      memcpy(data + j*v.es, v.data + mesh->vertexArray[j].xref*v.stride, v.es);
    cwj *acc = v.acc;
    if (--users[ai]) {
      acc = cwj_clone(acc);
      cwj_set(attrs, attrs->keys[i], cwj_num(accessors->count));
      cwj_push(accessors, acc);
    }
    int view = cw_gltf_doc_add_view(d, data, v.es * mesh->vertexCount, 0, 34962);
    cwj_set(acc, "bufferView", cwj_num(view));
    cwj_set(acc, "count", cwj_num(mesh->vertexCount));
    cwj_remove(acc, "byteOffset");
    recompute_bounds(acc, data, (int)mesh->vertexCount, v.es);
  }
  return true;
}

static bool atlas_apply(cw_gltf_doc *d, cwj *prim, int *users, const xatlasAtlas *atlas, const xatlasMesh *mesh) {
  cwj *a = cwj_get(d->root, "accessors"), *attrs = cwj_get(prim, "attributes");
  int count = (int)cwj_int(cwj_at(a, (int)cwj_int(attrs, "POSITION", -1)), "count", 0);
  if (!mesh->vertexCount || !mesh->indexCount || count <= 0) return false;
  for (uint32_t i = 0; i < mesh->vertexCount; i++) {
    const xatlasVertex *v = &mesh->vertexArray[i];
    if (v->atlasIndex != 0 || v->xref >= (uint32_t)count || !isfinite(v->uv[0]) || !isfinite(v->uv[1])) return false;
  }
  if (!atlas_streams(d, attrs, users, mesh, count)) return false;
  cwj *targets = cwj_get(prim, "targets");
  for (int t = 0; targets && t < targets->count; t++)
    if (!atlas_streams(d, targets->items[t], users, mesh, count)) return false;
  float *uv = cw_alloc((size_t)mesh->vertexCount * 8, CW_MEM_GENERAL);
  for (uint32_t i = 0; i < mesh->vertexCount; i++) {
    uv[2*i] = mesh->vertexArray[i].uv[0] / atlas->width;
    uv[2*i+1] = mesh->vertexArray[i].uv[1] / atlas->height;
  }
  int id = new_accessor(d->root);
  cwj *acc = cwj_at(a, id);
  int view = cw_gltf_doc_add_view(d, (uint8_t *)uv, (size_t)mesh->vertexCount * 8, 0, 34962);
  cwj_set(acc, "bufferView", cwj_num(view));
  cwj_set(acc, "count", cwj_num(mesh->vertexCount));
  cwj_set(acc, "componentType", cwj_num(5126));
  cwj_set(acc, "type", cwj_str("VEC2"));
  cwj_set(attrs, "TEXCOORD_0", cwj_num(id));
  int ia = (int)cwj_int(prim, "indices", -1);
  if (ia < 0 || --users[ia]) {
    ia = new_accessor(d->root);
    cwj_set(prim, "indices", cwj_num(ia));
  }
  write_indices(d, cwj_at(a, ia), mesh->indexArray, mesh->indexCount, mesh->vertexCount, CW_MESHOPT_NONE);
  return true;
}

static bool generate_uvs(cw_gltf_doc *d, const char *name) {
  cwj *a = cwj_get(d->root, "accessors"), *meshes = cwj_get(d->root, "meshes");
  if (!a || !meshes) return true;
  int *users = cw_calloc((size_t)a->count+1, sizeof *users, CW_MEM_GENERAL);
  xatlasAtlas *atlas = xatlasCreate();
  bool ok = true;
  unsigned n = 0;
  for (int m = 0; ok && m < meshes->count; m++) {
    cwj *ps = cwj_get(meshes->items[m], "primitives");
    for (int p = 0; ok && ps && p < ps->count; p++) {
      cwj *prim = ps->items[p], *attrs = cwj_get(prim, "attributes"), *targets = cwj_get(prim, "targets");
      int ia = (int)cwj_int(prim, "indices", -1);
      if (ia >= 0 && ia < a->count) users[ia]++;
      for (int t = -1; t < (targets ? targets->count : 0); t++) {
        cwj *streams = t < 0 ? attrs : targets->items[t];
        for (int j = 0; j < streams->count; j++) {
          double ai = cwj_num_or(streams->items[j], -1);
          if (!(ai >= 0 && ai < a->count && ai == floor(ai))) { ok = false; break; }
          users[(int)ai]++;
        }
      }
      if (ok && !cwj_get(attrs, "TEXCOORD_0")) {
        ok = atlas_add(d, atlas, prim);
        n++;
      }
    }
  }
  if (ok && n) {
    xatlasPackOptions pack;
    xatlasPackOptionsInit(&pack);
    pack.padding = 4;
    pack.resolution = 1024;
    xatlasGenerate(atlas, NULL, &pack);
    ok = atlas->meshCount == n && atlas->atlasCount == 1 && atlas->width && atlas->height;
    unsigned i = 0;
    for (int m = 0; ok && m < meshes->count; m++) {
      cwj *ps = cwj_get(meshes->items[m], "primitives");
      for (int p = 0; ok && ps && p < ps->count; p++) {
        cwj *prim = ps->items[p];
        if (!cwj_get(cwj_get(prim, "attributes"), "TEXCOORD_0"))
          ok = atlas_apply(d, prim, users, atlas, &atlas->meshes[i++]);
      }
    }
  }
  xatlasDestroy(atlas);
  cw_free(users);
  if (!ok) cwp_report("%s: mesh.generate_uvs needs nondegenerate float triangle meshes without sparse streams, tangents or baked LODs", name);
  return ok;
}

static void parse_lods(const char *s, float *r, int *n) {
  *n = 0;
  while (s && *s && *n < CW_MESH_MAX_LODS_IMPORT) {
    char *e;
    double v = strtod(s, &e);
    if (e == s) { s++; continue; }
    if (v > 0 && v < 1) r[(*n)++] = (float)v;
    s = e;
  }
}

/* Map identical vertices back to a representative in the original streams.
 * The fetch pass later compacts the referenced representatives. Comparing
 * all attributes preserves UV seams, skin weights and morph deltas. */
static void weld_indices(const acc_view *av, int n, size_t nv, uint32_t **ix,
                         const size_t *counts, int prims, uint32_t *remap) {
  struct meshopt_Stream streams[16];
  if (n < 1 || n > 16) return; /* meshoptimizer's stream limit */
  for (int k = 0; k < n; k++) {
    if (av[k].es > 256 || av[k].es > av[k].stride) return;
    streams[k] = (struct meshopt_Stream){ av[k].data, av[k].es, av[k].stride };
  }
  size_t unique = meshopt_generateVertexRemapMulti(remap, NULL, nv, nv, streams, (size_t)n);
  if (unique == nv) return;
  uint32_t *source = cw_alloc(unique * sizeof *source, CW_MEM_GENERAL);
  for (size_t i = nv; i > 0; i--) source[remap[i - 1]] = (uint32_t)(i - 1);
  for (size_t i = 0; i < nv; i++) remap[i] = source[remap[i]];
  for (int q = 0; q < prims; q++) meshopt_remapIndexBuffer(ix[q], ix[q], counts[q], remap);
  cw_free(source);
}

/* Resolve after vertex remapping, so UVs and positions use the same indices.
 * Normalized integer UVs have the same scale as their float equivalents. */
static float *lod_uvs(cw_gltf_doc *d, cwj *accessors, cwj *prim, size_t count) {
  int ai = (int)cwj_int(cwj_get(prim, "attributes"), "TEXCOORD_0", -1);
  acc_view uv;
  if (ai < 0 || !acc_resolve(d, accessors, ai, &uv) || (size_t)uv.count != count ||
      !cwj_string(uv.acc, "type") || strcmp(cwj_string(uv.acc, "type"), "VEC2")) return NULL;
  int ct = (int)cwj_int(uv.acc, "componentType", 0);
  if (ct != 5126 && ct != 5121 && ct != 5123 && ct != 5120 && ct != 5122) return NULL;
  const cwj *norm = cwj_get(uv.acc, "normalized");
  double scale = 1;
  if (norm && norm->b)
    scale = ct == 5121 ? 255 : ct == 5123 ? 65535 : ct == 5120 ? 127 : ct == 5122 ? 32767 : 1;
  float *out = cw_alloc((count + 1) * 2 * sizeof(float), CW_MEM_GENERAL);
  for (size_t i = 0; i < count; i++) for (size_t k = 0; k < 2; k++) {
    double v = comp_value(uv.data + i * uv.stride + k * (uv.es / 2), ct) / scale;
    if (!isfinite(v)) { cw_free(out); return NULL; }
    out[2 * i + k] = (float)(scale > 1 && v < -1 ? -1 : v);
  }
  return out;
}

/* Gram-Schmidt on the packed copy. Preserve the authored sign. A zero or
 * parallel tangent needs a new UV-derived direction, so leave it for audit. */
static void project_tangent(uint8_t *dst, const uint8_t *normal) {
  float n[3], t[3];
  memcpy(n, normal, sizeof n);
  memcpy(t, dst, sizeof t);
  double nn = 0, nt = 0, tt = 0;
  for (int j = 0; j < 3; j++) {
    nn += (double)n[j] * n[j];
    nt += (double)n[j] * t[j];
    tt += (double)t[j] * t[j];
  }
  if (!(nn > 0 && tt > 0 && isfinite(nn) && isfinite(tt))) return;
  double v[3], length2 = 0;
  for (int j = 0; j < 3; j++) {
    v[j] = t[j] - n[j] * (nt / nn);
    length2 += v[j] * v[j];
  }
  if (length2 <= tt * 1e-12) return;
  double scale = 1 / sqrt(length2);
  for (int j = 0; j < 3; j++) t[j] = (float)(v[j] * scale);
  memcpy(dst, t, sizeof t);
}

static void process_meshes(cw_gltf_doc *d, const cwp_settings *set, cwp_gltf_stats *st) {
  cwj *root = d->root, *meshes = cwj_get(root, "meshes"), *accessors = cwj_get(root, "accessors");
  if (!meshes || !accessors) return;
  bool project = cwp_settings_bool(set, "mesh.orthogonalize_tangents", false);
  bool dedup = cwp_settings_bool(set, "mesh.deduplicate", false);
  bool optimize = cwp_settings_bool(set, "mesh.optimize", true);
  bool compress = cwp_settings_bool(set, "mesh.compress", false);
  /* TRIANGLES can rotate a triangle. INDICES preserves its first corner. */
  cw_meshopt_mode codec = !compress ? CW_MESHOPT_NONE :
      cwp_settings_bool(set, "mesh.exact_indices", false) ? CW_MESHOPT_INDICES : CW_MESHOPT_TRIANGLES;
  float ratios[CW_MESH_MAX_LODS_IMPORT];
  int nlods;
  parse_lods(cwp_settings_get(set, "mesh.lods", "0.5 0.25"), ratios, &nlods);
  float lod_error = (float)cwp_settings_num(set, "mesh.lod_error", 0.02);
  float uv_weight = (float)cwp_settings_num(set, "mesh.lod_uv_weight", 0);
  float weights[2] = { uv_weight, uv_weight };
  /* group primitives by their vertex streams */
  group *g = NULL;
  int gn = 0;
  for (int m = 0; m < meshes->count; m++) {
    cwj *prims = cwj_get(meshes->items[m], "primitives");
    for (int p = 0; prims && p < prims->count; p++) {
      cwj *pr = prims->items[p];
      st->prims++;
      if (cwj_int(pr, "mode", 4) != 4) continue;
      if (cwj_get(cwj_get(pr, "extensions"), "KHR_draco_mesh_compression")) continue;
      char sig[4096] = "";
      collect_attrs(cwj_get(pr, "attributes"), sig, sizeof sig, NULL, NULL);
      cwj *targets = cwj_get(pr, "targets");
      for (int t = 0; targets && t < targets->count; t++) {
        strncat(sig, "|", sizeof sig - strlen(sig) - 1);
        collect_attrs(targets->items[t], sig, sizeof sig, NULL, NULL);
      }
      int gi = -1;
      for (int i = 0; i < gn; i++)
        if (!strcmp(g[i].sig, sig)) gi = i;
      if (gi < 0) {
        g = cw_realloc(g, (size_t)(gn + 1) * sizeof *g, CW_MEM_GENERAL);
        memset(&g[gn], 0, sizeof *g);
        g[gn].sig = cw_strdup(sig, CW_MEM_GENERAL);
        g[gn].ok = true;
        char tmp[4096] = "";
        collect_attrs(cwj_get(pr, "attributes"), tmp, sizeof tmp, &g[gn].acc, &g[gn].acc_n);
        for (int t = 0; targets && t < targets->count; t++) collect_attrs(targets->items[t], tmp, sizeof tmp, &g[gn].acc, &g[gn].acc_n);
        gi = gn++;
      }
      add_int(&g[gi].mesh, &g[gi].prim_n, m);
      g[gi].prim_n--;
      add_int(&g[gi].prim, &g[gi].prim_n, p);
    }
  }
  /* an accessor in two groups would be reordered twice: leave those groups */
  int *owner = cw_alloc((size_t)accessors->count * sizeof *owner + 4, CW_MEM_GENERAL);
  for (int i = 0; i < accessors->count; i++) owner[i] = -1;
  for (int i = 0; i < gn; i++)
    for (int k = 0; k < g[i].acc_n; k++) {
      int a = g[i].acc[k];
      if (a < 0 || a >= accessors->count) { g[i].ok = false; continue; }
      if (owner[a] >= 0 && owner[a] != i) { g[i].ok = false; g[owner[a]].ok = false; }
      owner[a] = i;
    }
  int *index_users = cw_calloc((size_t)accessors->count + 1, sizeof *index_users, CW_MEM_GENERAL);
  for (int m = 0; m < meshes->count; m++) {
    cwj *prims = cwj_get(meshes->items[m], "primitives");
    for (int p = 0; prims && p < prims->count; p++) {
      int ia = (int)cwj_int(prims->items[p], "indices", -1);
      if (ia >= 0 && ia < accessors->count) index_users[ia]++;
    }
  }
  for (int gi = 0; gi < gn; gi++) {
    group *G = &g[gi];
    if (!G->ok) continue;
    cwj *prim0 = cwj_at(cwj_get(meshes->items[G->mesh[0]], "primitives"), G->prim[0]);
    int pos_ai = (int)cwj_int(cwj_get(prim0, "attributes"), "POSITION", -1);
    acc_view pos;
    if (!acc_resolve(d, accessors, pos_ai, &pos) || cwj_int(pos.acc, "componentType", 0) != 5126 || pos.es != 12) continue;
    int nv = pos.count;
    acc_view *av = cw_alloc((size_t)G->acc_n * sizeof *av + 1, CW_MEM_GENERAL);
    bool ok = nv > 0;
    for (int k = 0; k < G->acc_n && ok; k++) ok = acc_resolve(d, accessors, G->acc[k], &av[k]) && av[k].count == nv;
    /* indices of every primitive, as u32 */
    uint32_t **ix = cw_calloc((size_t)G->prim_n, sizeof *ix, CW_MEM_GENERAL);
    size_t *ixn = cw_calloc((size_t)G->prim_n, sizeof *ixn, CW_MEM_GENERAL);
    for (int q = 0; q < G->prim_n && ok; q++) {
      cwj *pr = cwj_at(cwj_get(meshes->items[G->mesh[q]], "primitives"), G->prim[q]);
      int ia = (int)cwj_int(pr, "indices", -1);
      if (ia >= 0) {
        acc_view iv;
        if (!acc_resolve(d, accessors, ia, &iv) || !cwj_string(iv.acc, "type") || strcmp(cwj_string(iv.acc, "type"), "SCALAR")) { ok = false; break; }
        int ct = (int)cwj_int(iv.acc, "componentType", 0);
        ixn[q] = (size_t)iv.count;
        ix[q] = cw_alloc(ixn[q] * 4 + 4, CW_MEM_GENERAL);
        for (size_t i = 0; i < ixn[q]; i++) {
          uint32_t v = (uint32_t)comp_value(iv.data + i * iv.stride, ct);
          if (v >= (uint32_t)nv) { ok = false; break; }
          ix[q][i] = v;
        }
      } else {
        ixn[q] = (size_t)nv;
        ix[q] = cw_alloc(ixn[q] * 4 + 4, CW_MEM_GENERAL);
        for (size_t i = 0; i < ixn[q]; i++) ix[q][i] = (uint32_t)i;
      }
      if (ixn[q] % 3) ok = false;
    }
    if (!ok) goto next;
    float *P = cw_alloc((size_t)nv * 12, CW_MEM_GENERAL);
    for (int i = 0; i < nv; i++) memcpy(P + i * 3, pos.data + (size_t)i * pos.stride, 12);
    size_t total = 0;
    for (int q = 0; q < G->prim_n; q++) total += ixn[q];
    uint32_t *remap = cw_alloc((size_t)nv * 4, CW_MEM_GENERAL);
    size_t newv = (size_t)nv;
    if (optimize) {
      if (dedup && cwj_get(cwj_get(prim0, "attributes"), "NORMAL"))
        weld_indices(av, G->acc_n, (size_t)nv, ix, ixn, G->prim_n, remap);
      for (int q = 0; q < G->prim_n; q++) {
        meshopt_optimizeVertexCache(ix[q], ix[q], ixn[q], (size_t)nv);
        meshopt_optimizeOverdraw(ix[q], ix[q], ixn[q], P, (size_t)nv, 12, 1.05f);
      }
      uint32_t *all = cw_alloc(total * 4 + 4, CW_MEM_GENERAL);
      size_t k = 0;
      for (int q = 0; q < G->prim_n; q++) { memcpy(all + k, ix[q], ixn[q] * 4); k += ixn[q]; }
      newv = meshopt_optimizeVertexFetchRemap(remap, all, total, (size_t)nv);
      cw_free(all);
    } else {
      for (int i = 0; i < nv; i++) remap[i] = (uint32_t)i;
    }
    st->vertices_in += nv;
    st->vertices_out += (int)newv;
    /* Resolve both streams before replacing either accessor. */
    cwj *attrs = cwj_get(prim0, "attributes");
    int tangent = (int)cwj_int(attrs, "TANGENT", -1);
    acc_view normal;
    bool fix = project && optimize && tangent >= 0 &&
               acc_resolve(d, accessors, (int)cwj_int(attrs, "NORMAL", -1), &normal) &&
               normal.count == nv && normal.es == 12 && cwj_int(normal.acc, "componentType", 0) == 5126;
    /* vertex streams in the new order, one tight view each */
    for (int k = 0; k < G->acc_n && optimize; k++) {
      size_t es = av[k].es;
      uint8_t *nb = cw_calloc(newv ? newv : 1, es, CW_MEM_GENERAL);
      bool adjust = fix && G->acc[k] == tangent && es == 16 && cwj_int(av[k].acc, "componentType", 0) == 5126;
      for (int i = 0; i < nv; i++) {
        if (remap[i] == ~0u) continue;
        uint8_t *dst = nb + (size_t)remap[i] * es;
        memcpy(dst, av[k].data + (size_t)i * av[k].stride, es);
        if (adjust) project_tangent(dst, normal.data + (size_t)i * normal.stride);
      }
      int v = cw_gltf_doc_add_view(d, nb, newv * es, 0, 34962);
      if (compress && es % 4 == 0 && es <= 256) {
        d->views[v].compress = CW_MESHOPT_ATTRIBUTES;
        d->views[v].count = (int)newv;
        d->views[v].stride = (int)es;
        st->compressed_views++;
      }
      cwj *acc = av[k].acc;
      cwj_set(acc, "bufferView", cwj_num(v));
      cwj_remove(acc, "byteOffset");
      cwj_set(acc, "count", cwj_num((double)newv));
      recompute_bounds(acc, nb, (int)newv, es);
    }
    float *NP = P;
    if (optimize) {
      NP = cw_alloc(newv * 12 + 12, CW_MEM_GENERAL);
      for (int i = 0; i < nv; i++)
        if (remap[i] != ~0u) memcpy(NP + (size_t)remap[i] * 3, P + i * 3, 12);
      for (int q = 0; q < G->prim_n; q++) meshopt_remapIndexBuffer(ix[q], ix[q], ixn[q], remap);
    }
    float *uv = nlods && uv_weight > 0 && isfinite(uv_weight) ? lod_uvs(d, accessors, prim0, newv) : NULL;
    for (int q = 0; q < G->prim_n; q++) {
      cwj *pr = cwj_at(cwj_get(meshes->items[G->mesh[q]], "primitives"), G->prim[q]);
      int ia = (int)cwj_int(pr, "indices", -1);
      if (optimize) {
        if (ia < 0 || index_users[ia] > 1) { /* none, or shared with another primitive: a new accessor */
          if (ia >= 0) index_users[ia]--;
          ia = new_accessor(d->root);
          cwj_set(pr, "indices", cwj_num(ia));
        }
        write_indices(d, cwj_at(accessors, ia), ix[q], ixn[q], newv, codec);
        if (compress) st->compressed_views++;
        st->prims_optimized++;
      }
      st->triangles += (int)(ixn[q] / 3);
      /* LODs */
      cwj *list = cwj_arr();
      size_t prev = ixn[q];
      uint32_t *lod = cw_alloc(ixn[q] * 4 + 4, CW_MEM_GENERAL);
      for (int l = 0; l < nlods; l++) {
        size_t target = (size_t)((double)ixn[q] * ratios[l]) / 3 * 3;
        if (target < 3) break;
        float err = 0;
        size_t n = uv ? meshopt_simplifyWithAttributes(lod, ix[q], ixn[q], NP, newv, 12, uv, 8,
                                                      weights, 2, NULL, target, lod_error, 0, &err)
                      : meshopt_simplify(lod, ix[q], ixn[q], NP, newv, 12, target, lod_error, 0, &err);
        if (!n || n > prev * 9 / 10) break; /* no real reduction left within the error bound */
        meshopt_optimizeVertexCache(lod, lod, n, newv);
        int la = new_accessor(d->root);
        write_indices(d, cwj_at(accessors, la), lod, n, newv, codec);
        cwj *e = cwj_obj();
        cwj_set(e, "indices", cwj_num(la));
        cwj_set(e, "error", cwj_numf(err));
        cwj_push(list, e);
        st->lods++;
        st->lod_triangles += (int)(n / 3);
        prev = n;
      }
      cw_free(lod);
      if (list->count) {
        cwj *ex = cwj_get(pr, "extras");
        if (!ex || ex->type != CWJ_OBJ) { ex = cwj_obj(); cwj_set(pr, "extras", ex); }
        cwj_set(ex, "cw_lods", list);
      } else {
        cwj_free(list);
      }
    }
    cw_free(uv);
    if (NP != P) cw_free(NP);
    cw_free(P);
    cw_free(remap);
  next:
    for (int q = 0; q < G->prim_n; q++) cw_free(ix[q]);
    cw_free(ix);
    cw_free(ixn);
    cw_free(av);
  }
  for (int i = 0; i < gn; i++) { cw_free(g[i].sig); cw_free(g[i].acc); cw_free(g[i].mesh); cw_free(g[i].prim); }
  cw_free(g);
  cw_free(owner);
  cw_free(index_users);
}

typedef struct img_job {
  int image;
  char name[CWP_PATH_MAX + 32];
  const uint8_t *src;
  size_t len;
  const cwp_settings *set;
  bool srgb;
  uint8_t *out;
  size_t out_len;
} img_job;

static void *img_thread(void *arg) {
  img_job *j = arg;
  j->out = cwp_import_texture(j->name, j->src, j->len, j->set, j->srgb, &j->out_len);
  return NULL;
}

/* at most as many threads as cores at a time */
static void run_jobs(img_job *jobs, int n) {
#ifdef _WIN32
  SYSTEM_INFO si;
  GetSystemInfo(&si);
  long cores = (long)si.dwNumberOfProcessors;
#else
  long cores = sysconf(_SC_NPROCESSORS_ONLN);
#endif
  int width = cores > 0 ? (int)cores : 1;
  if (getenv("CWPACK_THREADS")) width = CW_MAX(1, atoi(getenv("CWPACK_THREADS"))); /* 1 = serial (tests) */
  for (int b = 0; b < n; b += width) {
    pthread_t th[256];
    int m = CW_MIN(width, CW_MIN(n - b, 256));
    bool started[256] = { false };
    for (int i = 0; i < m; i++) started[i] = pthread_create(&th[i], NULL, img_thread, &jobs[b + i]) == 0;
    for (int i = 0; i < m; i++) {
      if (started[i]) pthread_join(th[i], NULL);
      else img_thread(&jobs[b + i]);
    }
  }
}

/* embedded images -> KTX2 (texture.format = ktx2) */
static void process_images(cw_gltf_doc *d, const char *name, const cwp_settings *set, cwp_gltf_stats *st) {
  if (strcmp(cwp_settings_get(set, "texture.format", "keep"), "ktx2")) return;
  cwj *root = d->root, *images = cwj_get(root, "images"), *textures = cwj_get(root, "textures"),
      *materials = cwj_get(root, "materials");
  if (!images || !textures) return;
  /* linear data: normal, occlusion, metallic-roughness maps */
  bool *linear = cw_calloc((size_t)images->count + 1, 1, CW_MEM_GENERAL);
  for (int m = 0; materials && m < materials->count; m++) {
    cwj *mat = materials->items[m];
    cwj *coat = cwj_get(cwj_get(mat, "extensions"), "KHR_materials_clearcoat");
    cwj *refs[] = { cwj_get(mat, "normalTexture"), cwj_get(mat, "occlusionTexture"),
                     cwj_get(cwj_get(mat, "pbrMetallicRoughness"), "metallicRoughnessTexture"),
                     cwj_get(coat, "clearcoatNormalTexture") };
    for (size_t r = 0; r < sizeof refs / sizeof refs[0]; r++) {
      int t = (int)cwj_int(refs[r], "index", -1);
      int img = (int)cwj_int(cwj_at(textures, t), "source", -1);
      if (img >= 0 && img < images->count) linear[img] = true;
    }
  }
  bool any = false;
  /* encode every image at once, one thread each (each encode is itself
   * single-threaded, so the bytes do not depend on the thread count), then
   * apply the results in image order */
  img_job *jobs = cw_calloc((size_t)images->count + 1, sizeof *jobs, CW_MEM_GENERAL);
  int nj = 0;
  for (int i = 0; i < images->count; i++) {
    cwj *im = images->items[i];
    int bv = (int)cwj_int(im, "bufferView", -1);
    const char *mime = cwj_string(im, "mimeType");
    if (bv < 0 || bv >= d->view_count || (mime && !strcmp(mime, "image/ktx2"))) continue;
    img_job *j = &jobs[nj++];
    j->image = i;
    snprintf(j->name, sizeof j->name, "%s#image/%d", name, i);
    j->src = d->views[bv].data;
    j->len = d->views[bv].len;
    j->set = set;
    j->srgb = !linear[i];
  }
  cwp_basis_init();
  run_jobs(jobs, nj);
  for (int q = 0; q < nj; q++) {
    cwj *im = images->items[jobs[q].image];
    uint8_t *k = jobs[q].out;
    size_t n = jobs[q].out_len;
    if (!k) continue;
    int v = cw_gltf_doc_add_view(d, k, n, 0, 0);
    cwj_set(im, "bufferView", cwj_num(v));
    cwj_set(im, "mimeType", cwj_str("image/ktx2"));
    st->images_ktx2++;
    any = true;
  }
  cw_free(jobs);
  if (any) {
    for (int t = 0; t < textures->count; t++) {
      cwj *tx = textures->items[t];
      int img = (int)cwj_int(tx, "source", -1);
      const char *mime = cwj_string(cwj_at(images, img), "mimeType");
      if (!mime || strcmp(mime, "image/ktx2")) continue;
      cwj *ext = cwj_get(tx, "extensions");
      if (!ext) { ext = cwj_obj(); cwj_set(tx, "extensions", ext); }
      cwj *b = cwj_obj();
      cwj_set(b, "source", cwj_num(img));
      cwj_set(ext, "KHR_texture_basisu", b);
      cwj_remove(tx, "source");
    }
    for (int pass = 0; pass < 2; pass++) {
      const char *key = pass ? "extensionsRequired" : "extensionsUsed";
      cwj *list = cwj_get(root, key);
      if (!list) { list = cwj_arr(); cwj_set(root, key, list); }
      bool has = false;
      for (int i = 0; i < list->count; i++) has |= list->items[i]->type == CWJ_STR && !strcmp(list->items[i]->text, "KHR_texture_basisu");
      if (!has) cwj_push(list, cwj_str("KHR_texture_basisu"));
    }
  }
  cw_free(linear);
}

/* every accessor a primitive reads must lie inside its bufferView, and every
 * index a primitive names must exist: a broken file fails here with a message
 * naming the accessor, instead of importing to nothing */
static bool validate(cw_gltf_doc *d, char *err, size_t cap) {
  cwj *accs = cwj_get(d->root, "accessors"), *meshes = cwj_get(d->root, "meshes"), *mats = cwj_get(d->root, "materials");
  int nacc = accs ? accs->count : 0;
  for (int i = 0; i < nacc; i++) {
    cwj *a = accs->items[i];
    int bv = (int)cwj_int(a, "bufferView", -1);
    if (bv < 0 || cwj_get(a, "sparse")) continue; /* zero-filled or sparse: nothing to bound here */
    if (bv >= d->view_count) { snprintf(err, cap, "accessor %d: bufferView %d does not exist (%d views)", i, bv, d->view_count); return false; }
    if (!d->views[bv].data) continue; /* a compressed fallback view (decoded later) */
    size_t es = (size_t)cw_gltf_accessor_elem_size(a);
    if (!es) { snprintf(err, cap, "accessor %d: unknown type / componentType", i); return false; }
    cwj *view = cwj_at(cwj_get(d->root, "bufferViews"), bv);
    size_t stride = (size_t)cwj_int(view, "byteStride", 0);
    if (!stride) stride = es;
    long long count = cwj_int(a, "count", 0);
    size_t off = (size_t)cwj_int(a, "byteOffset", 0);
    if (count < 0) { snprintf(err, cap, "accessor %d: negative count", i); return false; }
    size_t need = count ? off + (size_t)(count - 1) * stride + es : off;
    if (need > d->views[bv].len) {
      snprintf(err, cap, "accessor %d reads past its data: %lld elements of %zu bytes from byteOffset %zu need %zu bytes, "
                         "bufferView %d has %zu (the file is truncated or its counts are wrong)",
               i, count, es, off, need, bv, d->views[bv].len);
      return false;
    }
  }
  for (int m = 0; meshes && m < meshes->count; m++) {
    cwj *ps = cwj_get(meshes->items[m], "primitives");
    for (int q = 0; ps && q < ps->count; q++) {
      cwj *pr = ps->items[q], *at = cwj_get(pr, "attributes");
      if (!at || !cwj_get(at, "POSITION")) { snprintf(err, cap, "mesh %d primitive %d has no POSITION attribute", m, q); return false; }
      for (int k = 0; k < at->count; k++) {
        int ai = (int)at->items[k]->num;
        if (ai < 0 || ai >= nacc) { snprintf(err, cap, "mesh %d primitive %d: attribute %s names accessor %d (there are %d)", m, q, at->keys[k], ai, nacc); return false; }
      }
      int ii = (int)cwj_int(pr, "indices", -1), mi = (int)cwj_int(pr, "material", -1);
      if (cwj_get(pr, "indices") && (ii < 0 || ii >= nacc)) { snprintf(err, cap, "mesh %d primitive %d: indices name accessor %d (there are %d)", m, q, ii, nacc); return false; }
      if (cwj_get(pr, "material") && (mi < 0 || !mats || mi >= mats->count)) { snprintf(err, cap, "mesh %d primitive %d: material %d does not exist", m, q, mi); return false; }
    }
  }
  return true;
}

uint8_t *cwp_import_gltf(const char *name, const uint8_t *src, size_t len, cwp_read_fn read, void *ctx,
                         const cwp_settings *set, size_t *out_len, cwp_gltf_stats *st) {
  return cwp_import_gltf_ex(name, src, len, read, ctx, set, NULL, 0, out_len, st);
}

uint8_t *cwp_import_gltf_ex(const char *name, const uint8_t *src, size_t len, cwp_read_fn read, void *ctx,
                            const cwp_settings *set, const uint8_t *retarget_src, size_t retarget_len, size_t *out_len,
                            cwp_gltf_stats *st) {
  char err[512];
  cw_gltf_doc d;
  memset(st, 0, sizeof *st);
  if (!cw_gltf_doc_open(&d, src, len, (cw_gltf_read_fn)read, ctx, err, sizeof err)) {
    cwp_report("%s: %s", name, err);
    return NULL;
  }
  if (!cw_gltf_doc_meshopt_decode(&d, err, sizeof err) || !validate(&d, err, sizeof err)) {
    cwp_report("%s: %s", name, err);
    cw_gltf_doc_free(&d);
    return NULL;
  }
  /* the version of this importer, for anyone reading the output */
  cwj *asset = cwj_get(d.root, "asset");
  if (asset) {
    cwj_set(asset, "generator", cwj_str("cartwheel cwpack"));
  }
  /* Retargeting identifies joints by name, including unweighted parents.
   * Resolve those tracks before compacting the renderer's joint list. */
  bool compact_skin = cwp_settings_bool(set, "mesh.compact_skin", false);
  cwp_prune_stats compact;
  if ((cwp_settings_bool(set, "mesh.expand_instances", false) && !expand_instances(&d, name)) ||
      !fit_scene(&d, set, name) ||
      (cwp_settings_bool(set, "mesh.reduce_skin", false) && !reduce_skins(&d, name)) ||
      (compact_skin && retarget_src && !cwp_retarget_bake(&d, name, retarget_src, retarget_len, set, &st->retargeted_clips)) ||
      (compact_skin && !compact_palettes(&d, name)) ||
      (cwp_settings_bool(set, "mesh.generate_uvs", false) && !generate_uvs(&d, name)) ||
      !cwp_compact_materials(d.root, name, set, &compact)) {
    cw_gltf_doc_free(&d);
    return NULL;
  }
  st->merged_materials = compact.merged;
  process_meshes(&d, set, st);
  process_images(&d, name, set, st);
  if (!compact_skin && retarget_src && !cwp_retarget_bake(&d, name, retarget_src, retarget_len, set, &st->retargeted_clips)) {
    cw_gltf_doc_free(&d);
    return NULL;
  }
  if (!reduce_clips(&d, set, name)) { cw_gltf_doc_free(&d); return NULL; }
  uint8_t *out = cw_gltf_doc_write_glb(&d, out_len);
  cw_gltf_doc_free(&d);
  return out;
}

bool cwp_gltf_subresources(const uint8_t *src, size_t len, void (*cb)(const char *name, const char *type, void *user),
                           void (*file_cb)(const char *uri, void *user), void *user) {
  const char *json;
  size_t jl, bl;
  const uint8_t *bin;
  cwj *r = cw_glb_split(src, len, &json, &jl, &bin, &bl) ? cwj_parse(json, jl, NULL, 0) : NULL;
  if (!r || !cwj_get(r, "asset")) {
    cwj_free(r);
    return false;
  }
  char sub[64];
  cwj *ms = cwj_get(r, "meshes"), *mats = cwj_get(r, "materials"), *txs = cwj_get(r, "textures");
  for (int m = 0; cb && ms && m < ms->count; m++) {
    cwj *ps = cwj_get(ms->items[m], "primitives");
    for (int q = 0; ps && q < ps->count; q++) {
      snprintf(sub, sizeof sub, "mesh/%d/%d", m, q);
      cb(sub, "mesh", user);
    }
  }
  for (int i = 0; cb && mats && i < mats->count; i++) { snprintf(sub, sizeof sub, "material/%d", i); cb(sub, "material", user); }
  for (int i = 0; cb && txs && i < txs->count; i++) { snprintf(sub, sizeof sub, "texture/%d", i); cb(sub, "texture", user); }
  const char *lists[] = { "buffers", "images" };
  for (int l = 0; file_cb && l < 2; l++) {
    cwj *a = cwj_get(r, lists[l]);
    for (int i = 0; a && i < a->count; i++) {
      const char *u = cwj_string(a->items[i], "uri");
      if (u && strncmp(u, "data:", 5)) file_cb(u, user);
    }
  }
  cwj_free(r);
  return true;
}
