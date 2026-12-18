#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include "cartwheel/core.h"
#include "cartwheel/stream.h"

typedef struct page {
  uint32_t bytes, hash;
  float error;
  bool failed;
} page;
typedef struct region {
  t3_sphere bounds;
  t3_mesh *mesh;
  t3_geometry *root;
  page levels[8];
  int id, coarse, current, wanted, reading;
  cw_res request;
  float pixels, priority;
  bool ahead, transition;
} region;
struct cw_geometry_stream {
  char *path;
  t3_object *group;
  region *regions, **order;
  size_t budget;
  int max_pending;
  float hysteresis;
  cw_geometry_stream_stats stats;
};

static uint32_t u32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1]<<8 | (uint32_t)p[2]<<16 | (uint32_t)p[3]<<24;
}
static float f32(const uint8_t *p) {
  uint32_t bits = u32(p);
  float v;
  memcpy(&v, &bits, 4);
  return v;
}

static t3_geometry *decode(const page *level, const uint8_t *data, size_t len) {
  if (len != level->bytes || cw_hash32(data, len, 2166136261u) != level->hash) return NULL;
  return t3_geometry_page_decode(data, len);
}

void cw_geometry_stream_close(cw_geometry_stream *s) {
  if (!s) return;
  if (s->group->parent) t3_object_remove(s->group->parent, s->group);
  for (int i = 0; i < s->stats.regions; i++) {
    cw_res_release(s->regions[i].request);
    t3_release(s->regions[i].root);
  }
  t3_release(s->group);
  cw_free(s->path);
  cw_free(s->regions);
  cw_free(s->order);
  cw_free(s);
}

t3_object *cw_geometry_stream_group(cw_geometry_stream *s) { return s ? s->group : NULL; }

cw_geometry_stream *cw_geometry_stream_open(const char *path, t3_material *material, size_t budget, int max_pending) {
  if (!path || !*path || strlen(path) > 960 || !material || max_pending < 1 || max_pending > 256) return NULL;
  cw_res asset = cw_res_load(path, CW_RES_BINARY);
  const cw_blob *blob = cw_res_blob(asset);
  cw_geometry_stream *s = NULL;
  if (!blob || blob->len < 12 || memcmp(blob->data, "CWG1", 4)) goto fail;
  uint32_t n = u32(blob->data+4), levels = u32(blob->data+8);
  if (!n || n > 1048576 || !levels || levels > 8) goto fail;
  size_t stride = 20 + levels*12, offset = 12 + n*stride;
  if (offset > blob->len || n > (blob->len-offset)/34) goto fail;
  s = cw_calloc(1,sizeof *s,CW_MEM_RENDER);
  s->path = cw_strdup(path,CW_MEM_RENDER);
  s->group = t3_group_new();
  s->budget = budget;
  s->max_pending = max_pending;
  s->stats.root_bytes = blob->len;
  s->regions = cw_calloc(n,sizeof(region),CW_MEM_RENDER);
  s->order = cw_alloc(n*sizeof(region *),CW_MEM_RENDER);
  for (uint32_t i = 0; i < n; i++) {
    region *r = &s->regions[i];
    const uint8_t *p = blob->data + 12 + i*stride;
    uint32_t count = u32(p+16);
    if (!count || count > levels) goto fail;
    r->id = (int)i;
    r->current = r->coarse = (int)count-1;
    r->bounds = (t3_sphere){ {f32(p),f32(p+4),f32(p+8)}, f32(p+12) };
    if (!isfinite(r->bounds.center.x) || !isfinite(r->bounds.center.y) || !isfinite(r->bounds.center.z) ||
        !isfinite(r->bounds.radius) || r->bounds.radius < 0) goto fail;
    for (uint32_t l = 0; l < count; l++) {
      const uint8_t *q = p + 20 + l*12;
      page *e = &r->levels[l];
      e->error = f32(q); e->bytes = u32(q+4); e->hash = u32(q+8);
      if (!isfinite(e->error) || (l ? e->error < r->levels[l-1].error : e->error != 0) ||
          e->bytes < 34 || e->bytes > 6*1024*1024) goto fail;
    }
    page *e = &r->levels[r->coarse];
    if (e->bytes > blob->len-offset) goto fail;
    r->root = decode(e, blob->data+offset, e->bytes);
    if (!r->root) goto fail;
    offset += e->bytes;
    r->mesh = t3_mesh_new(r->root, material);
    t3_object_add(s->group, r->mesh);
    t3_release(r->mesh);
    s->stats.regions++;
  }
  if (offset != blob->len) goto fail;
  cw_res_release(asset);
  return s;
fail:
  cw_res_release(asset);
  cw_geometry_stream_close(s);
  return NULL;
}

bool cw_geometry_stream_set_hysteresis(cw_geometry_stream *s, float margin) {
  if (!s || !(margin >= 0 && margin < 1)) return false;
  s->hysteresis = margin;
  return true;
}

static int priority_order(const void *lhs, const void *rhs) {
  const region *a = *(region *const *)lhs, *b = *(region *const *)rhs;
  if (a->ahead != b->ahead) return a->ahead ? 1 : -1;
  if (a->priority != b->priority) return a->priority > b->priority ? -1 : 1;
  return a->id - b->id;
}

static void use_page(region *r, t3_geometry *g, int l) {
  t3_retain(g);
  t3_release(r->mesh->geometry);
  r->mesh->geometry = g;
  r->current = l;
}

static void select_page(region *r, float error, size_t *room, cw_geometry_stream_stats *st) {
  int l = 0;
  while (l < r->coarse && isfinite(r->pixels) && r->levels[l+1].error*r->pixels <= error) l++;
  int goal = l;
  while (l < r->coarse && (r->levels[l].failed || r->levels[l].bytes > *room)) l++;
  if (!r->ahead && l > goal) st->limited++;
  r->wanted = l;
  if (l != r->coarse) *room -= r->levels[l].bytes;
}

cw_geometry_stream_stats cw_geometry_stream_update(cw_geometry_stream *s, t3_camera *cam, int height, float error) {
  return cw_geometry_stream_update_views(s, &(cw_geometry_view){cam,height,false}, 1, error);
}

cw_geometry_stream_stats cw_geometry_stream_update_views(cw_geometry_stream *s, const cw_geometry_view *views,
                                                        int count, float error) {
  if (!s || !views || count <= 0 || !isfinite(error) || error < 0) return (cw_geometry_stream_stats){0};
  for (int k = 0; k < count; k++)
    if (!views[k].camera || views[k].viewport_height <= 0) return (cw_geometry_stream_stats){0};
  t3_object_update_world_matrix(s->group,true,false);
  const t3_mat4 *world = &s->group->matrix_world;
  float scale = t3_mat4_max_scale_on_axis(world);
  cw_geometry_stream_stats *st = &s->stats;
  st->visible = st->refined = st->limited = st->pending = 0;
  st->detail_bytes = st->pending_bytes = 0;
  st->peak_error_px = 0;
  st->ahead = st->pending_ahead = 0;
  int candidates = 0;
  /* Merge demand before issuing or cancelling reads. A negative projection
   * marks a region outside every frustum seen so far. */
  for (int k = 0; k < count; k++) {
    t3_camera *cam = views[k].camera;
    t3_object_update_world_matrix(cam,true,false);
    t3_mat4 view, vp;
    t3_mat4_invert(&view, &cam->base.matrix_world);
    t3_mat4_multiply(&vp, &cam->projection_matrix, &view);
    t3_frustum f;
    t3_frustum_from_matrix(&f, &vp);
    t3_lod_projection lens = t3_lod_lens(cam,(float)views[k].viewport_height);
    t3_vec3 eye = t3_mat4_get_position(&cam->base.matrix_world);
    for (int i = 0; i < st->regions; i++) {
      region *r = &s->regions[i];
      if (!k) {
        r->wanted = r->coarse;
        r->pixels = -1;
        r->ahead = r->transition = false;
      }
      t3_vec3 c = t3_vec3_apply_mat4(r->bounds.center,world);
      float radius = scale*r->bounds.radius;
      if (!t3_frustum_intersects_sphere(&f,(t3_sphere){c,radius})) continue;
      t3_vec3 d = t3_vec3_sub(c,eye);
      float pixels = scale*t3_lod_pixels(&lens,d,radius,t3_vec3_length(d));
      if (r->pixels < 0) {
        s->order[candidates++] = r;
        r->ahead = views[k].prefetch;
        if (!r->ahead) st->visible++;
      } else if (r->ahead != views[k].prefetch) {
        if (!r->ahead) continue;
        /* A live view supersedes an earlier forecast, even at lower resolution. */
        r->ahead = false;
        r->pixels = -1;
        st->visible++;
      }
      r->pixels = isfinite(pixels) ? fmaxf(r->pixels,pixels) : INFINITY;
      r->priority = isfinite(r->pixels) ? r->pixels*r->levels[r->coarse].error : INFINITY;
    }
  }
  qsort(s->order,(size_t)candidates,sizeof(region *),priority_order);
  size_t room = s->budget;
  for (int i = 0; i < st->visible; i++) select_page(s->order[i],error,&room,st);
  /* Reserve all normal selections first. Keeping an existing finer page
   * must never displace detail that another region needs to meet target. */
  if (s->hysteresis > 0) {
    float release = error * (1.0f - s->hysteresis);
    for (int i = 0; i < st->visible; i++) {
      region *r = s->order[i];
      int l = r->wanted;
      if (!l || !isfinite(r->pixels)) continue;
      float projected = r->levels[l].error * r->pixels;
      if (projected > error || projected <= release) continue;
      int keep = r->request.id ? r->reading : r->current;
      if (keep >= l || r->levels[keep].failed) continue;
      size_t available = room + (l == r->coarse ? 0 : r->levels[l].bytes);
      if (r->levels[keep].bytes > available) continue;
      room = available - r->levels[keep].bytes;
      r->wanted = keep;
    }
  }
  /* Keep visible transitions ahead of speculative detail. */
  for (int i = 0; i < st->visible; i++) {
    region *r = s->order[i];
    if (r->current != r->wanted && r->current != r->coarse && r->wanted != r->coarse &&
        r->levels[r->current].bytes <= room) {
      room -= r->levels[r->current].bytes;
      r->transition = true;
    }
  }
  for (int i = st->visible; i < candidates; i++) select_page(s->order[i],error,&room,st);
  /* Retain the coarse mesh even when a replacement is missing or corrupt. */
  for (int i = 0; i < st->regions; i++) {
    region *r = &s->regions[i];
    if (r->current != r->wanted && r->current != r->coarse && !r->transition) {
      use_page(r,r->root,r->coarse);
      st->evictions++;
    }
    if (!r->request.id) continue;
    cw_res_state state = cw_res_get_state(r->request);
    if (r->reading != r->wanted) st->cancelled++;
    else if (state == CW_RES_STATE_LOADING) {
      if (r->ahead) continue; /* charge these only after live reads */
      st->pending++;
      st->pending_bytes += r->levels[r->reading].bytes;
      continue;
    } else {
      const cw_blob *blob = state == CW_RES_STATE_READY ? cw_res_blob(r->request) : NULL;
      page *e = &r->levels[r->reading];
      t3_geometry *g = blob ? decode(e,blob->data,blob->len) : NULL;
      if (g) {
        if (r->current != r->coarse) st->evictions++;
        use_page(r,g,r->reading);
        t3_release(g);
        st->installs++;
      } else {
        e->failed = true;
        st->failures++;
      }
    }
    cw_res_release(r->request);
    r->request = (cw_res){0};
  }
  for (int i = 0; i < candidates; i++) {
    region *r = s->order[i];
    if (r->ahead && r->request.id) {
      if (st->pending >= s->max_pending) {
        cw_res_release(r->request);
        r->request = (cw_res){0};
        st->cancelled++;
      } else {
        st->pending++;
        st->pending_bytes += r->levels[r->reading].bytes;
      }
    }
    page *e = &r->levels[r->wanted];
    if (r->current != r->wanted && !e->failed && !r->request.id && st->pending < s->max_pending) {
      char path[1024];
      snprintf(path,sizeof path,"%s.%d.%d.bin",s->path,r->id,r->wanted);
      r->request = cw_res_load_async_ex(path,CW_RES_BINARY,&(cw_res_load_opts){.lane=1,.priority=candidates-i});
      r->reading = r->wanted;
      st->requests++;
      if (r->request.id) { st->pending++; st->pending_bytes += e->bytes; }
      else { e->failed = true; st->failures++; }
    }
    if (r->current != r->coarse) {
      st->detail_bytes += r->levels[r->current].bytes;
      if (r->ahead) st->ahead++;
      else st->refined++;
    }
    if (r->ahead) {
      if (r->request.id) st->pending_ahead++;
      continue;
    }
    float err = r->levels[r->current].error;
    if (err > 0) st->peak_error_px = fmaxf(st->peak_error_px,err*r->pixels);
  }
  return *st;
}
