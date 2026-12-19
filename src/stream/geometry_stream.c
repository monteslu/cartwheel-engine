#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include "cartwheel/core.h"
#include "cartwheel/stream.h"
#include "cartwheel/profile.h"

typedef struct page {
  uint32_t bytes, hash;
  float error;
  bool failed;
} page;
typedef struct placement {
  union {
    t3_mesh *mesh;
    struct { uint32_t index; float key; } sort;
  };
  t3_sphere bounds;
  float scale;
} placement;
typedef struct batch {
  t3_mesh *mesh;
  t3_sphere bounds;
  int count;
} batch;
typedef struct region {
  batch *groups;
  int batches;
  placement *draws;
  int copies;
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
  region *regions, **order, **previous;
  int previous_count;
  t3_sphere *blocks;
  placement *draws;
  size_t budget;
  uint64_t triangles;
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
    cw_free(s->regions[i].groups);
  }
  t3_release(s->group);
  cw_free(s->path);
  cw_free(s->draws);
  cw_free(s->regions);
  cw_free(s->order);
  cw_free(s->previous);
  cw_free(s->blocks);
  cw_free(s);
}

t3_object *cw_geometry_stream_group(cw_geometry_stream *s) { return s ? s->group : NULL; }

cw_geometry_stream *cw_geometry_stream_open(const char *path, t3_material *material, size_t budget, int max_pending) {
  if (!material) return NULL;
  return cw_geometry_stream_open_scene(path,NULL,0,material,budget,max_pending);
}

/* Bound the largest singular value by the maximum absolute row sum of
 * M^T M. Nested rotations under nonuniform scales can introduce shear. */
static float stretch(const t3_mat4 *m) {
  double largest=0;
  for (int i=0;i<3;i++) {
    double sum=0;
    for (int j=0;j<3;j++) {
      double dot=0;
      for (int k=0;k<3;k++) dot+=(double)m->e[4*i+k]*m->e[4*j+k];
      sum+=fabs(dot);
    }
    largest=fmax(largest,sum);
  }
  return (float)sqrt(largest);
}

static t3_mat4 read_matrix(const uint8_t *matrices, uint32_t index) {
  t3_mat4 m;
  for (int k=0;k<16;k++) m.e[k]=f32(matrices+64*index+4*k);
  return m;
}

/* Instance normal transforms require orthogonal, nonzero axes. A single
 * winding state also cannot represent a reflected copy. */
static bool instance_safe(const t3_mat4 *m) {
  t3_vec3 axis[3];
  for (int i=0;i<3;i++) {
    const float *v=m->e+4*i;
    t3_vec3 a={v[0],v[1],v[2]};
    float len=t3_vec3_length(a);
    if (!(len>0) || !isfinite(len)) return false;
    axis[i]=t3_vec3_scale(a,1/len);
    for (int j=0;j<i;j++) if (fabsf(t3_vec3_dot(axis[i],axis[j]))>1e-5f) return false;
  }
  return t3_vec3_dot(axis[0],t3_vec3_cross(axis[1],axis[2]))>0;
}

static int placement_order(const void *lhs, const void *rhs) {
  const placement *a=lhs,*b=rhs;
  if (a->sort.key!=b->sort.key) return a->sort.key<b->sort.key ? -1 : 1;
  return (int)a->sort.index-(int)b->sort.index;
}

/* Split on the widest axis. Equal keys keep file order across platforms.
 * Only the leaves are needed after open. */
static void partition(region *r, placement *a, int count, int limit, const uint8_t *matrices,
                      t3_material *material, t3_object *parent) {
  t3_vec3 lo=a->bounds.center, hi=lo;
  for (int i=1;i<count;i++) {
    t3_vec3 v=a[i].bounds.center;
    lo=(t3_vec3){fminf(lo.x,v.x),fminf(lo.y,v.y),fminf(lo.z,v.z)};
    hi=(t3_vec3){fmaxf(hi.x,v.x),fmaxf(hi.y,v.y),fmaxf(hi.z,v.z)};
  }
  if (count>limit) {
    t3_vec3 span=t3_vec3_sub(hi,lo);
    for (int i=0;i<count;i++) {
      t3_vec3 v=a[i].bounds.center;
      a[i].sort.key=span.z>fmaxf(span.x,span.y) ? v.z : span.y>span.x ? v.y : v.x;
    }
    qsort(a,(size_t)count,sizeof *a,placement_order);
    int half=count/2;
    partition(r,a,half,limit,matrices,material,parent);
    partition(r,a+half,count-half,limit,matrices,material,parent);
    return;
  }
  batch *b=&r->groups[r->batches++];
  b->count=count;
  b->bounds.center=t3_vec3_add(t3_vec3_scale(lo,0.5f),t3_vec3_scale(hi,0.5f));
  t3_instanced_mesh *im=t3_instanced_mesh_new(r->root,material,count);
  for (int i=0;i<count;i++) {
    t3_mat4 m=read_matrix(matrices,a[i].sort.index);
    t3_instanced_mesh_set_matrix_at(im,i,&m);
    float distance=t3_vec3_length(t3_vec3_sub(a[i].bounds.center,b->bounds.center));
    b->bounds.radius=fmaxf(b->bounds.radius,distance+a[i].bounds.radius);
  }
  b->bounds.radius=nextafterf(b->bounds.radius,INFINITY);
  b->mesh=&im->mesh;
  t3_object_add(parent,im);
  t3_release(im);
}

/* The packer emits adjacent regions in spatial order. Enclose consecutive
 * single placements without changing mesh order or the page priority ties.
 * Blocks containing repeated instances use the existing per-copy path. */
enum { REGION_BLOCK = 16 };
static void index_blocks(cw_geometry_stream *s) {
  int count=s->stats.regions/REGION_BLOCK;
  if (!count) return;
  s->blocks=cw_alloc((size_t)count*sizeof *s->blocks,CW_MEM_RENDER);
  for (int i=0;i<count;i++) {
    region *r=s->regions+i*REGION_BLOCK;
    t3_sphere *block=s->blocks+i;
    block->radius=-1;
    t3_vec3 lo=r->draws->bounds.center,hi=lo;
    bool single=true;
    for (int j=0;j<REGION_BLOCK;j++) {
      if (r[j].copies!=1) { single=false; break; }
      t3_vec3 v=r[j].draws->bounds.center;
      lo=(t3_vec3){fminf(lo.x,v.x),fminf(lo.y,v.y),fminf(lo.z,v.z)};
      hi=(t3_vec3){fmaxf(hi.x,v.x),fmaxf(hi.y,v.y),fmaxf(hi.z,v.z)};
    }
    if (!single) continue;
    block->center=t3_vec3_add(t3_vec3_scale(lo,0.5f),t3_vec3_scale(hi,0.5f));
    float radius=0;
    for (int j=0;j<REGION_BLOCK;j++) {
      t3_sphere b=r[j].draws->bounds;
      radius=fmaxf(radius,t3_vec3_length(t3_vec3_sub(b.center,block->center))+b.radius);
    }
    if (isfinite(radius)) block->radius=nextafterf(radius,INFINITY);
  }
}

static cw_geometry_stream *open_geometry(const char *path, t3_material *const *materials, int material_count,
                                         t3_material *fallback, size_t budget, int max_pending, int limit) {
  if (!path || !*path || strlen(path)>960 || material_count<0 || (material_count && !materials) ||
      max_pending<1 || max_pending>256) return NULL;
  cw_res asset = cw_res_load(path, CW_RES_BINARY);
  const cw_blob *blob = cw_res_blob(asset);
  cw_geometry_stream *s = NULL;
  if (!blob || blob->len<12) goto fail;
  bool scene=!memcmp(blob->data,"CWG2",4);
  if (scene ? blob->len<16 : memcmp(blob->data,"CWG1",4)!=0) goto fail;
  uint32_t n = u32(blob->data+4), levels = u32(blob->data+8);
  if (!n || n > 1048576 || !levels || levels > 8) goto fail;
  uint32_t transforms=scene ? u32(blob->data+12) : 0;
  if (scene && (!transforms || transforms>1048576)) goto fail;
  size_t header=scene?16:12, stride=(scene?32:20)+levels*12;
  size_t offset=header+n*stride+64*transforms;
  if (offset > blob->len || n > (blob->len-offset)/34) goto fail;
  const uint8_t *matrices=blob->data+header+n*stride;
  uint32_t draws=scene ? 0 : n;
  if (scene) for (uint32_t i=0;i<n;i++) {
    const uint8_t *q=blob->data+header+(i+1)*stride-12;
    uint32_t first=u32(q), copies=u32(q+4);
    if (!copies || first>=transforms || copies>transforms-first || copies>1048576-draws) goto fail;
    draws+=copies;
  }
  s = cw_calloc(1,sizeof *s,CW_MEM_RENDER);
  s->path = cw_strdup(path,CW_MEM_RENDER);
  s->group = t3_group_new();
  s->budget = budget;
  s->max_pending = max_pending;
  s->stats.root_bytes = blob->len;
  s->draws = cw_calloc(draws,sizeof(placement),CW_MEM_RENDER);
  s->regions = cw_calloc(n,sizeof(region),CW_MEM_RENDER);
  s->order = cw_alloc(n*sizeof(region *),CW_MEM_RENDER);
  s->previous = cw_alloc(n*sizeof(region *),CW_MEM_RENDER);
  for (uint32_t i = 0; i < n; i++) {
    region *r = &s->regions[i];
    const uint8_t *p = blob->data + header + i*stride;
    uint32_t count = u32(p+16);
    if (!count || count > levels) goto fail;
    r->id = (int)i;
    r->pixels = -1;
    r->current = r->coarse = (int)count-1;
    t3_sphere bounds = { {f32(p),f32(p+4),f32(p+8)}, f32(p+12) };
    if (!isfinite(bounds.center.x) || !isfinite(bounds.center.y) || !isfinite(bounds.center.z) ||
        !isfinite(bounds.radius) || bounds.radius < 0) goto fail;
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
    s->stats.regions++;
    uint32_t first=scene ? u32(p+stride-12) : 0;
    uint32_t slot=scene ? u32(p+stride-4) : UINT32_MAX;
    t3_material *material=slot<(uint32_t)material_count ? materials[slot] : NULL;
    if (!material) material=fallback;
    if (!material) goto fail;
    r->copies=scene ? (int)u32(p+stride-8) : 1;
    s->triangles += (uint64_t)r->copies * (r->root->index->count / 3);
    r->draws=s->draws+s->stats.placements;
    bool batchable=limit && r->copies>1 && !material->transparent;
    for (int j=0;j<r->copies;j++) {
      placement *a=r->draws+j;
      a->bounds=bounds;
      a->scale=1;
      if (scene) {
        a->sort.index=first+j;
        t3_mat4 matrix=read_matrix(matrices,first+j);
        const float *e=matrix.e;
        for (int k=0;k<16;k++) if (!isfinite(e[k])) goto fail;
        if (e[3] || e[7] || e[11] || e[15]!=1) goto fail;
        if (batchable && !instance_safe(&matrix)) batchable=false;
        a->scale=stretch(&matrix);
        a->bounds.center=t3_vec3_apply_mat4(bounds.center,&matrix);
        a->bounds.radius*=a->scale;
        t3_vec3 c=a->bounds.center;
        if (!isfinite(c.x) || !isfinite(c.y) || !isfinite(c.z) || !isfinite(a->bounds.radius)) goto fail;
      }
      s->stats.placements++;
    }
    if (batchable) {
      int capacity=1;
      while (capacity*limit<r->copies) capacity*=2;
      r->groups=cw_calloc(capacity,sizeof(batch),CW_MEM_RENDER);
      partition(r,r->draws,r->copies,limit,matrices,material,s->group);
      s->stats.batches+=r->batches;
    } else for (int j=0;j<r->copies;j++) {
      placement *a=r->draws+j;
      a->mesh=t3_mesh_new(r->root,material);
      t3_object_add(s->group,a->mesh);
      t3_release(a->mesh);
      if (scene) {
        t3_object *o=&a->mesh->base;
        o->matrix=read_matrix(matrices,first+j);
        o->matrix_auto_update=false;
        o->matrix_world_needs_update=true;
      }
    }
  }
  if (offset != blob->len) goto fail;
  index_blocks(s);
  cw_res_release(asset);
  return s;
fail:
  cw_res_release(asset);
  cw_geometry_stream_close(s);
  return NULL;
}

cw_geometry_stream *cw_geometry_stream_open_scene(const char *path, t3_material *const *materials, int material_count,
                                                 t3_material *fallback, size_t budget, int max_pending) {
  return open_geometry(path,materials,material_count,fallback,budget,max_pending,0);
}

cw_geometry_stream *cw_geometry_stream_open_batched(const char *path, t3_material *const *materials, int material_count,
                                                   t3_material *fallback, size_t budget, int max_pending, int max_instances) {
  if (max_instances<2 || max_instances>1024) return NULL;
  return open_geometry(path,materials,material_count,fallback,budget,max_pending,max_instances);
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

uint64_t cw_geometry_stream_triangles(const cw_geometry_stream *s) {
  return s ? s->triangles : 0;
}

static void use_page(cw_geometry_stream *s, region *r, t3_geometry *g, int l) {
  /* All copies switch as one, even when grouped in spatial batches. */
  t3_mesh *first = r->batches ? r->groups[0].mesh : r->draws[0].mesh;
  s->triangles -= (uint64_t)r->copies * (first->geometry->index->count / 3);
  s->triangles += (uint64_t)r->copies * (g->index->count / 3);
  int count=r->batches ? r->batches : r->copies;
  for (int i=0;i<count;i++) {
    t3_mesh *mesh=r->batches ? r->groups[i].mesh : r->draws[i].mesh;
    t3_retain(g);
    t3_release(mesh->geometry);
    mesh->geometry=g;
  }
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
  CW_PROFILE_SCOPE("geometry.stream");
  t3_object_update_world_matrix(s->group,true,false);
  const t3_mat4 *world = &s->group->matrix_world;
  float scale = stretch(world);
  cw_geometry_stream_stats *st = &s->stats;
  st->visible = st->refined = st->limited = st->pending = 0;
  st->detail_bytes = st->pending_bytes = 0;
  st->peak_error_px = 0;
  st->batch_tests = st->placement_tests = 0;
  st->ahead = st->pending_ahead = 0;
  /* Only the last update's candidates can own reads or fine pages.
   * Reset them even when this view skips their entire block. */
  for (int i=0;i<s->previous_count;i++) {
    region *r=s->previous[i];
    r->wanted=r->coarse;
    r->pixels=-1;
    r->ahead=r->transition=false;
  }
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
      if (i%REGION_BLOCK==0 && i+REGION_BLOCK<=st->regions) {
        const t3_sphere *b=s->blocks+i/REGION_BLOCK;
        if (b->radius>=0) {
          t3_vec3 c=t3_vec3_apply_mat4(b->center,world);
          if (!t3_frustum_intersects_sphere(&f,(t3_sphere){c,scale*b->radius})) {
            i+=REGION_BLOCK-1;
            continue;
          }
        }
      }
      region *r = &s->regions[i];
      /* All placements share one page. The most demanding visible copy
       * determines its level, even if the first copy is offscreen. */
      float pixels=-1;
      int next=0, group=0;
      for (int j=0;j<r->copies;) {
        if (r->batches && j==next) {
          const batch *b=&r->groups[group++];
          next+=b->count;
          st->batch_tests++;
          t3_vec3 center=t3_vec3_apply_mat4(b->bounds.center,world);
          if (!t3_frustum_intersects_sphere(&f,(t3_sphere){center,scale*b->bounds.radius})) {
            j=next;
            continue;
          }
        }
        st->placement_tests++;
        const placement *a=r->draws+j++;
        t3_vec3 c=t3_vec3_apply_mat4(a->bounds.center,world);
        float radius=scale*a->bounds.radius;
        if (!t3_frustum_intersects_sphere(&f,(t3_sphere){c,radius})) continue;
        t3_vec3 d=t3_vec3_sub(c,eye);
        float size=scale*a->scale*t3_lod_pixels(&lens,d,radius,t3_vec3_length(d));
        pixels=isfinite(size) ? fmaxf(pixels,size) : INFINITY;
      }
      if (pixels<0) continue;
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
  for (int i = 0; i < s->previous_count; i++) {
    region *r = s->previous[i];
    if (r->current != r->wanted && r->current != r->coarse && !r->transition) {
      use_page(s,r,r->root,r->coarse);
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
        use_page(s,r,g,r->reading);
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
  region **spare=s->previous;
  s->previous=s->order;
  s->order=spare;
  s->previous_count=candidates;
  CW_PROFILE_COUNTER("geometry.batch_tests",st->batch_tests);
  CW_PROFILE_COUNTER("geometry.placement_tests",st->placement_tests);
  CW_PROFILE_COUNTER("geometry.detail_bytes",st->detail_bytes+st->pending_bytes);
  return *st;
}
