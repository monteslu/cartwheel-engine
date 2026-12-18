/* World streaming (cartwheel/stream.h): cells, sources, hysteresis, the
 * deterministic activation in cw_stream_tick and the floating origin.
 *
 * Everything that decides what the simulation sees is double arithmetic on
 * the sources' positions (+ - * and comparisons: IEEE, the same on every
 * host) and runs in cw_stream_tick. Wall clock times are only reported. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "cartwheel/stream.h"

#define MAX_SOURCES 8

typedef struct st_cell {
  bool speculative, activate;
  uint8_t state;     /* cw_cell_state */
  uint64_t handle;   /* stable storage in the pool until unload */
  bool loaded_once;  /* on_load ran (data valid) */
  bool preparing;    /* on_load ran, cell_ready not yet true */
  cw_res res;
  void *data;
  double d2;         /* squared distance to the nearest source at the last tick */
} st_cell;

typedef struct st_source {
  cw_stream_position p;
  int priority;
  bool used, visual_only;
  uint64_t order;
  int ticks;
  bool sampled, forecasting;
  cw_stream_position last, ahead;
} st_source;

struct cw_stream {
  cw_stream_desc d;
  char *path_format;
  cw_pool records;
  cw_map cells;         /* row-major cell id -> pool handle */
  uint64_t source_order;
  CW_ARRAY(int) live;   /* ids of cells not NONE, ascending */
  st_source src[MAX_SOURCES];
  int nsrc;
  int32_t anchor_x, anchor_z;
  cw_dvec3 origin;      /* world position of local (0, 0, 0) */
  cw_stream_stats st;
  uint64_t tick;
};

static double now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec / 1e6;
}

cw_stream_desc cw_stream_default_desc(void) {
  return (cw_stream_desc){ .cell_size = 512, .load_radius = 1500, .active_radius = 600 };
}

cw_stream *cw_stream_create(const cw_stream_desc *d) {
  if (!d || d->cells_x <= 0 || d->cells_z <= 0 || (int64_t)d->cells_x*d->cells_z > INT32_MAX) {
    cw_error("cw_stream_create: need 1..INT32_MAX cells in total");
    return NULL;
  }
  if (!isfinite(d->cell_size) || !isfinite(d->load_radius) || !isfinite(d->hysteresis) ||
      !isfinite(d->origin.x) || !isfinite(d->origin.y) || !isfinite(d->origin.z) ||
      !(d->cell_size > 0) || !(d->active_radius >= 0) || d->active_radius > d->load_radius) {
    cw_error("cw_stream_create: needs cell_size > 0 and 0 <= active_radius <= load_radius (got %g, %g, %g)",
             d->cell_size, (double)d->active_radius, (double)d->load_radius);
    return NULL;
  }
  cw_stream *s = cw_calloc(1, sizeof *s, CW_MEM_GAME);
  s->d = *d;
  if (!(s->d.hysteresis > 0)) s->d.hysteresis = (float)(d->cell_size / 4);
  if (s->d.max_requests_per_tick <= 0) s->d.max_requests_per_tick = 8;
  if (s->d.prepare_per_frame <= 0) s->d.prepare_per_frame = 1;
  if (s->d.max_prefetch_cells<=0) s->d.max_prefetch_cells=8;
  if (d->path_format) s->d.path_format = s->path_format = cw_strdup(d->path_format, CW_MEM_GAME);
  cw_pool_init(&s->records, sizeof(st_cell), CW_MEM_GAME);
  cw_map_init(&s->cells, CW_MEM_GAME);
  s->origin = d->origin;
  s->st.activation_hash = 0xcbf29ce484222325ull;
  return s;
}

const cw_stream_desc *cw_stream_get_desc(const cw_stream *s) { return &s->d; }

/* ── coordinates ─────────────────────────────────────────────────────── */
cw_dvec3 cw_stream_origin(const cw_stream *s) { return s->origin; }
static bool carry(double size, int32_t *cell, double *metres) {
  double n = floor(*metres / size);
  double index = *cell + n;
  if (!(index >= INT32_MIN && index <= INT32_MAX)) return false;
  double rest = *metres - n * size;
  if (rest >= size) { rest -= size; index++; }
  else if (rest < 0) { rest += size; index--; }
  if (!(index >= INT32_MIN && index <= INT32_MAX && rest >= 0 && rest < size)) return false;
  *cell = (int32_t)index;
  *metres = rest;
  return true;
}

bool cw_stream_normalize(const cw_stream *s, cw_stream_position *p) {
  if (!s || !p || !isfinite(p->offset.y)) return false;
  cw_stream_position q = *p;
  if (!carry(s->d.cell_size, &q.cx, &q.offset.x) || !carry(s->d.cell_size, &q.cz, &q.offset.z)) return false;
  *p = q;
  return true;
}

bool cw_stream_position_from_local(const cw_stream *s, t3_vec3 l, cw_stream_position *out) {
  if (!s || !out) return false;
  cw_stream_position q = { s->anchor_x, s->anchor_z, { l.x, l.y, l.z } };
  if (!cw_stream_normalize(s, &q)) return false;
  *out = q;
  return true;
}

static cw_dvec3 relative(const cw_stream *s, cw_stream_position p, int x, int z) {
  return (cw_dvec3){ ((double)p.cx-x)*s->d.cell_size + p.offset.x, p.offset.y,
                    ((double)p.cz-z)*s->d.cell_size + p.offset.z };
}
t3_vec3 cw_stream_position_to_local(const cw_stream *s, cw_stream_position p) {
  cw_dvec3 q = relative(s,p,s->anchor_x,s->anchor_z);
  return (t3_vec3){ (float)q.x, (float)q.y, (float)q.z };
}
static cw_stream_position from_world(const cw_stream *s, cw_dvec3 w) {
  return (cw_stream_position){0,0,{w.x-s->d.origin.x,w.y-s->d.origin.y,w.z-s->d.origin.z}};
}
t3_vec3 cw_stream_to_local(const cw_stream *s, cw_dvec3 w) {
  return cw_stream_position_to_local(s,from_world(s,w));
}
cw_dvec3 cw_stream_to_world(const cw_stream *s, t3_vec3 l) {
  return (cw_dvec3){ s->d.origin.x + (s->anchor_x*s->d.cell_size + l.x), s->d.origin.y + l.y,
                    s->d.origin.z + (s->anchor_z*s->d.cell_size + l.z) };
}

static st_cell *lookup(const cw_stream *s, int id) {
  uint64_t h;
  return cw_map_get(&s->cells,(uint64_t)id,&h) ? cw_pool_get(&s->records,h) : NULL;
}

static bool enabled(const cw_stream *s, int id) {
  return !s->d.cell_enabled || s->d.cell_enabled(id%s->d.cells_x,id/s->d.cells_x,s->d.user);
}

static cw_stream_cell cell_info(const cw_stream *s, int id) {
  const st_cell *c = lookup(s,id);
  int cx = id % s->d.cells_x, cz = id / s->d.cells_x;
  cw_dvec3 o = { s->d.origin.x + cx * s->d.cell_size, s->d.origin.y, s->d.origin.z + cz * s->d.cell_size };
  t3_vec3 local = cw_stream_position_to_local(s,(cw_stream_position){cx,cz,{0}});
  return (cw_stream_cell){ cx, cz, id, o, local, c->res, c->data };
}

/* ── sources ─────────────────────────────────────────────────────────── */
int cw_stream_source_add(cw_stream *s, cw_dvec3 p, int priority) {
  return s ? cw_stream_source_add_position(s,from_world(s,p),priority) : -1;
}
int cw_stream_source_add_position(cw_stream *s, cw_stream_position p, int priority) {
  if (!cw_stream_normalize(s,&p)) return -1;
  for (int i = 0; i < MAX_SOURCES; i++)
    if (!s->src[i].used) {
      s->src[i] = (st_source){ .p=p, .priority=priority, .used=true, .order=++s->source_order };
      if (i >= s->nsrc) s->nsrc = i + 1;
      return i;
    }
  cw_error("cw_stream_source_add: at most %d sources", MAX_SOURCES);
  return -1;
}
void cw_stream_source_move(cw_stream *s, int i, cw_dvec3 p) {
  if (s) cw_stream_source_move_position(s,i,from_world(s,p));
}
bool cw_stream_source_move_position(cw_stream *s, int i, cw_stream_position p) {
  if (!s || i<0 || i>=s->nsrc || !s->src[i].used || !cw_stream_normalize(s,&p)) return false;
  s->src[i].p=p;
  return true;
}
void cw_stream_source_move_local(cw_stream *s, int i, t3_vec3 p) {
  if (s) cw_stream_source_move_position(s,i,(cw_stream_position){s->anchor_x,s->anchor_z,{p.x,p.y,p.z}});
}

bool cw_stream_source_set_visual_only(cw_stream *s, int i, bool visual_only) {
  if (!s || i<0 || i>=s->nsrc || !s->src[i].used) return false;
  s->src[i].visual_only=visual_only;
  return true;
}

bool cw_stream_source_predict(cw_stream *s, int i, int ticks) {
  if (!s || i<0 || i>=s->nsrc || !s->src[i].used || ticks<0) return false;
  st_source *src=s->src+i;
  if (src->ticks!=ticks) src->sampled=false;
  src->ticks=ticks;
  return true;
}

/* Sample before rebase. The displacement is between grid addresses,
 * independent of how far the local origin moved this tick. */
static bool forecast(cw_stream *s) {
  bool any=false;
  for (int i=0;i<s->nsrc;i++) {
    st_source *a=s->src+i;
    a->forecasting=false;
    if (!a->used || !a->ticks || !s->d.load_radius) continue;
    if (a->sampled) {
      cw_dvec3 q=relative(s,a->p,a->last.cx,a->last.cz);
      double dx=q.x-a->last.offset.x, dz=q.z-a->last.offset.z;
      double speed=sqrt(dx*dx+dz*dz);
      if (speed>0 && speed<=s->d.load_radius) {
        double lead=fmin((double)a->ticks,s->d.load_radius/speed);
        a->ahead=a->p;
        a->ahead.offset.x+=dx*lead;
        a->ahead.offset.z+=dz*lead;
        a->forecasting=cw_stream_normalize(s,&a->ahead);
        any|=a->forecasting;
      }
    }
    a->last=a->p;
    a->sampled=true;
  }
  return any;
}

bool cw_stream_source_remove(cw_stream *s, int i) {
  if (!s || i<0 || i>=s->nsrc || !s->src[i].used) return false;
  s->src[i]=(st_source){0};
  while (s->nsrc && !s->src[s->nsrc-1].used) s->nsrc--;
  return true;
}

/* ── cells ───────────────────────────────────────────────────────────── */
static void hash_event(cw_stream *s, int id, int on) {
  uint64_t h = s->st.activation_hash;
  uint64_t v[3] = { s->tick, (uint64_t)id, (uint64_t)on };
  const uint8_t *b = (const uint8_t *)v;
  for (size_t i = 0; i < sizeof v; i++) h = (h ^ b[i]) * 0x100000001b3ull;
  s->st.activation_hash = h;
}

/* squared horizontal distance from p to cell id's square, and the nearest
 * source's priority (the best, when several are as near) */
static double cell_d2(const cw_stream *s, int id, int *prio, bool future, int *owner, double *simulation) {
  int cx = id % s->d.cells_x, cz = id / s->d.cells_x;
  double best = INFINITY;
  int bp = 0;
  for (int i = 0; i < s->nsrc; i++) {
    if (!s->src[i].used || (future && !s->src[i].forecasting)) continue;
    cw_dvec3 q = relative(s,future?s->src[i].ahead:s->src[i].p,cx,cz);
    double dx = q.x < 0 ? -q.x : fmax(0,q.x-s->d.cell_size);
    double dz = q.z < 0 ? -q.z : fmax(0,q.z-s->d.cell_size);
    double d2 = dx * dx + dz * dz;
    /* The closest camera can win the load without owning activation. */
    if (simulation && !s->src[i].visual_only && d2<*simulation) *simulation=d2;
    if (d2 < best || (d2 == best && s->src[i].priority > bp)) {
      best=d2;
      bp=s->src[i].priority;
      if (owner) *owner=i;
    }
  }
  if (prio) *prio = bp;
  return best;
}

static int id_order(const void *a, const void *b) {
  return *(const int *)a - *(const int *)b;
}

static cw_res load_file(cw_stream *s, int id, int prio, double d2, bool speculative) {
  char path[512];
  snprintf(path, sizeof path, s->path_format, id % s->d.cells_x, id / s->d.cells_x);
  /* nearer first: a priority from the distance in metres (sqrt is exact IEEE everywhere) */
  double m = sqrt(d2);
  int64_t score = (int64_t)prio * 1000000 - (int)(m < 999999 ? m : 999999);
  int p = speculative ? INT32_MIN+1 : (int)CW_CLAMP(score, INT32_MIN+2, INT32_MAX);
  return cw_res_load_async_ex(path, s->d.cell_type, &(cw_res_load_opts){ .lane = s->d.res_lane, .priority = p });
}

static void request(cw_stream *s, int id, int prio, double d2, bool speculative, bool activate) {
  uint64_t h;
  st_cell *c = cw_pool_alloc(&s->records,&h);
  c->handle=h;
  c->speculative=speculative;
  c->activate=activate;
  if (speculative) {
    s->st.prefetched++;
    s->st.prefetching++;
  }
  c->d2=d2;
  cw_map_set(&s->cells,(uint64_t)id,h);
  cw_array_push(&s->live,id);
  if (s->live.count>s->st.peak_cells) s->st.peak_cells=s->live.count;
  c->state = CW_CELL_LOADING;
  c->loaded_once = false;
  c->data = NULL;
  if (s->path_format) c->res=load_file(s,id,prio,d2,speculative);
  s->st.loads++;
}

static bool file_ready(const st_cell *c) {
  cw_res_state rs = cw_res_get_state(c->res);
  return CW_HANDLE_IS_NULL(c->res) || rs == CW_RES_STATE_READY || rs == CW_RES_STATE_FAILED;
}

static void run_on_load(cw_stream *s, int id) {
  st_cell *c = lookup(s,id);
  double t0 = now_ms();
  if (s->d.on_load && (CW_HANDLE_IS_NULL(c->res) || cw_res_is_ready(c->res))) {
    cw_stream_cell ci = cell_info(s, id);
    c->data = s->d.on_load(s, &ci, s->d.user);
  }
  double ms = now_ms() - t0;
  if (ms > s->st.prepare_ms_max) s->st.prepare_ms_max = ms;
  c->loaded_once = true;
  c->preparing = false;
  if (s->d.cell_ready) {
    cw_stream_cell ci = cell_info(s, id);
    c->preparing = !s->d.cell_ready(s, &ci, false, s->d.user);
  }
  c->state = c->preparing ? CW_CELL_LOADING : CW_CELL_LOADED;
}

static void finish_preparing(cw_stream *s, int id, bool wait) {
  st_cell *c = lookup(s,id);
  if (!c->preparing) return;
  cw_stream_cell ci = cell_info(s, id);
  if (s->d.cell_ready(s, &ci, wait, s->d.user) || wait) {
    c->preparing = false;
    c->state = CW_CELL_LOADED;
  }
}

static void drop(cw_stream *s, int id) {
  st_cell *c = lookup(s,id);
  if (c->state == CW_CELL_ACTIVE) {
    if (s->d.on_deactivate) { cw_stream_cell ci = cell_info(s, id); s->d.on_deactivate(s, &ci, s->d.user); }
    hash_event(s, id, 0);
    s->st.deactivations++;
    c->state = CW_CELL_LOADED;
  }
  if (c->loaded_once) {
    if (s->d.on_unload) { cw_stream_cell ci = cell_info(s, id); s->d.on_unload(s, &ci, s->d.user); }
    s->st.unloads++;
  }
  cw_res_release(c->res); /* a load in flight is cancelled; a ready file may stay in the residency cache */
  c->res = (cw_res){ 0 };
  c->data = NULL;
  c->loaded_once = false;
  c->preparing = false;
  c->state = CW_CELL_NONE;
}

static void rebase(cw_stream *s) {
  if (!(s->d.rebase_distance > 0) || !s->nsrc) return;
  int first = -1;
  for (int i=0; i<s->nsrc; i++)
    if (s->src[i].used && !s->src[i].visual_only && (first<0 || s->src[i].order<s->src[first].order)) first=i;
  if (first<0) return;
  const cw_stream_position p=s->src[first].p;
  cw_dvec3 q=relative(s,p,s->anchor_x,s->anchor_z);
  if (q.x*q.x+q.z*q.z <= s->d.rebase_distance*s->d.rebase_distance) return;
  double cs=s->d.cell_size;
  int32_t x=p.cx+(p.cx<INT32_MAX && p.offset.x>=cs*0.5);
  int32_t z=p.cz+(p.cz<INT32_MAX && p.offset.z>=cs*0.5);
  if (x==s->anchor_x && z==s->anchor_z) return;
  t3_vec3 shift = cw_stream_position_to_local(s,(cw_stream_position){x,z,{0}});
  s->anchor_x=x; s->anchor_z=z;
  s->origin.x=s->d.origin.x+x*cs;
  s->origin.z=s->d.origin.z+z*cs;
  s->st.rebases++;
  if (s->d.on_rebase) s->d.on_rebase(s, shift, s->d.user);
  for (int i = 0; i < s->live.count; i++) {
    int id = s->live.data[i];
    if (lookup(s,id)->loaded_once && s->d.on_cell_rebase) {
      cw_stream_cell ci = cell_info(s, id);
      s->d.on_cell_rebase(s, &ci, s->d.user);
    }
  }
}

typedef struct { double d2; int prio, id; bool mandatory; } st_cand;
static int cand_cmp(const void *a, const void *b) {
  const st_cand *x = a, *y = b;
  if (x->prio != y->prio) return x->prio > y->prio ? -1 : 1;
  if (x->d2 != y->d2) return x->d2 < y->d2 ? -1 : 1;
  return (x->id > y->id) - (x->id < y->id);
}

/* A max heap retains only as many optional requests as this tick can
 * issue. Keep all mandatory activations separately, then sort the union
 * once. The ordering is identical to sorting the full search area. */
typedef CW_ARRAY(st_cand) candidates;
static void offer(candidates *heap, int cap, st_cand item) {
  if (heap->count < cap) {
    int i=heap->count;
    cw_array_push(heap,item);
    while (i>0) {
      int parent=(i-1)/2;
      if (cand_cmp(&heap->data[parent],&item)>=0) break;
      heap->data[i]=heap->data[parent];
      i=parent;
    }
    heap->data[i]=item;
  } else if (cap && cand_cmp(&item,heap->data)<0) {
    int i=0;
    while (i<heap->count/2) {
      int child=i*2+1;
      if (child+1<heap->count && cand_cmp(&heap->data[child+1],&heap->data[child])>0) child++;
      if (cand_cmp(&heap->data[child],&item)<=0) break;
      heap->data[i]=heap->data[child];
      i=child;
    }
    heap->data[i]=item;
  }
}

void cw_stream_tick(cw_stream *s) {
  if (!s) return;
  s->tick++;
  s->st.ticks = s->tick;
  bool predict=forecast(s);
  rebase(s);
  const double cs = s->d.cell_size, h = s->d.hysteresis;
  const double L = s->d.load_radius, A = s->d.active_radius;
  const double L2 = L * L, A2 = A * A, Lh2 = (L + h) * (L + h), Ah2 = (A + h) * (A + h);
  /* 1. what left the sets: deactivate, then unload (id order) */
  for (int i = 0; i < s->live.count; i++) {
    int id = s->live.data[i];
    st_cell *c = lookup(s,id);
    int prio=0;
    double simulation=INFINITY;
    c->d2 = enabled(s,id) ? cell_d2(s,id,&prio,false,NULL,&simulation) : INFINITY;
    c->activate=simulation<=A2;
    if (c->speculative && c->d2<=L2) {
      /* Re-requesting a queued asset raises its finish priority. Keep the
       * original reference and release the temporary one immediately. */
      if (s->path_format && !file_ready(c)) cw_res_release(load_file(s,id,prio,c->d2,false));
      s->st.prefetch_hits++;
      if (c->state==CW_CELL_LOADED) s->st.prefetch_ready++;
      s->st.prefetching--;
      c->speculative=false;
    }
    if (c->state == CW_CELL_ACTIVE && simulation > Ah2) {
      if (s->d.on_deactivate) { cw_stream_cell ci = cell_info(s, id); s->d.on_deactivate(s, &ci, s->d.user); }
      hash_event(s, id, 0);
      s->st.deactivations++;
      c->state = CW_CELL_LOADED;
    }
  }
  int w = 0;
  for (int i = 0; i < s->live.count; i++) {
    int id = s->live.data[i];
    st_cell *c = lookup(s,id);
    bool drop_early=c->speculative && (!predict || !isfinite(c->d2) || cell_d2(s,id,NULL,true,NULL,NULL)>L2);
    if ((drop_early || (!c->speculative && c->d2>Lh2)) && c->state!=CW_CELL_ACTIVE) {
      if (c->speculative) { s->st.prefetching--; s->st.prefetch_dropped++; }
      drop(s, id);
      cw_map_remove(&s->cells,(uint64_t)id);
      cw_pool_release(&s->records,c->handle);
      continue;
    }
    s->live.data[w++] = id;
  }
  s->live.count = w;
  /* 2. what entered the load set: cells within L of any source not loading yet */
  int budget=s->d.max_requests_per_tick;
  bool changed=false;
  for (int pass=0;pass<=(int)predict;pass++) {
    bool future=pass!=0;
    if (future && (budget<=0 || s->st.prefetching>=s->d.max_prefetch_cells)) break;
    candidates cand={0}, mandatory={0};
    int cap=future ? CW_MIN(budget,s->d.max_prefetch_cells-s->st.prefetching) : budget;
    for (int k = 0; k < s->nsrc; k++) {
      if (!s->src[k].used || (future && !s->src[k].forecasting)) continue;
      cw_stream_position p=future?s->src[k].ahead:s->src[k].p;
      int x0 = (int)CW_CLAMP(p.cx+ceil((p.offset.x-L)/cs)-1,0,s->d.cells_x);
      int z0 = (int)CW_CLAMP(p.cz+ceil((p.offset.z-L)/cs)-1,0,s->d.cells_z);
      int x1 = (int)CW_CLAMP(p.cx+floor((p.offset.x+L)/cs),-1,s->d.cells_x-1);
      int z1 = (int)CW_CLAMP(p.cz+floor((p.offset.z+L)/cs),-1,s->d.cells_z-1);
      for (int cz = z0; cz <= z1; cz++)
        for (int cx = x0; cx <= x1; cx++) {
          int id = cz * s->d.cells_x + cx;
          if (lookup(s,id)) continue;
          /* Only the nearest source offers a given cell. Include the
           * tangent edge of both sides of the search square above. */
          int prio, owner=-1;
          double simulation=INFINITY;
          double d2=cell_d2(s,id,&prio,future,&owner,future ? NULL : &simulation);
          if (d2>L2 || owner!=k || !enabled(s,id)) continue;
          st_cand e={d2,prio,id,simulation<=A2};
          if (e.mandatory) cw_array_push(&mandatory,e);
          else offer(&cand,cap,e);
        }
    }
    for (int i=0;i<mandatory.count;i++) cw_array_push(&cand,mandatory.data[i]);
    cw_array_free(&mandatory);
    if (cand.count) {
      qsort(cand.data, (size_t)cand.count, sizeof *cand.data, cand_cmp);
      for (int i = 0; i < cand.count; i++) {
        st_cand e = cand.data[i];
        /* cells that must activate now are requested whatever the budget */
        if (future && (budget<=0 || s->st.prefetching>=s->d.max_prefetch_cells)) break;
        if (budget > 0 || e.mandatory) {
          request(s,e.id,e.prio,future?cell_d2(s,e.id,NULL,false,NULL,NULL):e.d2,future,e.mandatory);
          changed=true;
          budget--;
        }
      }
    }
    cw_array_free(&cand);
  }
  if (changed) qsort(s->live.data,(size_t)s->live.count,sizeof(int),id_order);
  /* 3. activate what entered the active set, in id order; a cell not loaded yet makes the tick wait */
  for (int i = 0; i < s->live.count; i++) {
    int id = s->live.data[i];
    st_cell *c = lookup(s,id);
    if (c->state == CW_CELL_ACTIVE || !c->activate) continue;
    if (!c->loaded_once || c->preparing) {
      double t0 = now_ms();
      if (!c->loaded_once) {
        if (!CW_HANDLE_IS_NULL(c->res)) cw_res_wait(c->res);
        run_on_load(s, id);
      }
      finish_preparing(s, id, true);
      double ms = now_ms() - t0;
      if (s->tick == 1) { /* the start position: what a game loads before play begins */
        s->st.start_cells++;
        s->st.start_ms += ms;
      } else {
        s->st.stalls++;
        s->st.stall_ms += ms;
        if (ms > s->st.stall_ms_max) s->st.stall_ms_max = ms;
      }
    }
    if (s->d.on_activate) { cw_stream_cell ci = cell_info(s, id); s->d.on_activate(s, &ci, s->d.user); }
    hash_event(s, id, 1);
    s->st.activations++;
    c->state = CW_CELL_ACTIVE;
  }
}

typedef struct { double d2; int id; } st_prep;
static int prep_cmp(const void *a, const void *b) {
  const st_prep *x = a, *y = b;
  if (x->d2 != y->d2) return x->d2 < y->d2 ? -1 : 1;
  return (x->id > y->id) - (x->id < y->id);
}

void cw_stream_frame(cw_stream *s) {
  if (!s) return;
  /* cells whose on_load work finished in the background */
  for (int i = 0; i < s->live.count; i++)
    if (lookup(s,s->live.data[i])->preparing) finish_preparing(s, s->live.data[i], false);
  st_prep best[64];
  int n = 0;
  for (int i = 0; i < s->live.count; i++) {
    int id = s->live.data[i];
    st_cell *c = lookup(s,id);
    if (c->state != CW_CELL_LOADING || c->loaded_once || !file_ready(c)) continue;
    st_prep e = { c->d2, id };
    if (n < (int)CW_ARRAY_LEN(best)) best[n++] = e;
    else if (prep_cmp(&e, &best[n - 1]) < 0) best[n - 1] = e;
    else continue;
    qsort(best, (size_t)n, sizeof *best, prep_cmp);
  }
  for (int i = 0; i < n && i < s->d.prepare_per_frame; i++) run_on_load(s, best[i].id);
}

/* ── queries ─────────────────────────────────────────────────────────── */
cw_cell_state cw_stream_cell_state(const cw_stream *s, int cx, int cz) {
  if (!s || cx < 0 || cz < 0 || cx >= s->d.cells_x || cz >= s->d.cells_z) return CW_CELL_NONE;
  const st_cell *c=lookup(s,cz*s->d.cells_x+cx);
  return c ? (cw_cell_state)c->state : CW_CELL_NONE;
}
void *cw_stream_cell_data(const cw_stream *s, int cx, int cz) {
  if (!s || cx < 0 || cz < 0 || cx >= s->d.cells_x || cz >= s->d.cells_z) return NULL;
  const st_cell *c = lookup(s,cz*s->d.cells_x+cx);
  return c && c->loaded_once ? c->data : NULL;
}
bool cw_stream_cell_at(const cw_stream *s, cw_dvec3 p, int *cx, int *cz) {
  if (!s || !cx || !cz || !isfinite(p.x) || !isfinite(p.z)) return false;
  double fx = floor((p.x - s->d.origin.x) / s->d.cell_size), fz = floor((p.z - s->d.origin.z) / s->d.cell_size);
  if (fx < 0 || fz < 0 || fx >= s->d.cells_x || fz >= s->d.cells_z) return false;
  *cx = (int)fx, *cz = (int)fz;
  return true;
}

void cw_stream_get_stats(const cw_stream *s, cw_stream_stats *o) {
  memset(o, 0, sizeof *o);
  if (!s) return;
  *o = s->st;
  o->loading = o->loaded = o->active = 0;
  for (int i = 0; i < s->live.count; i++) {
    const st_cell *c = lookup(s,s->live.data[i]);
    if (c->state == CW_CELL_LOADING) o->loading++;
    else o->loaded++;
    if (c->state == CW_CELL_ACTIVE) o->active++;
  }
}

void cw_stream_destroy(cw_stream *s) {
  if (!s) return;
  for (int i = 0; i < s->live.count; i++) drop(s, s->live.data[i]);
  cw_array_free(&s->live);
  cw_map_free(&s->cells);
  cw_pool_free_all(&s->records);
  cw_free(s->path_format);
  cw_free(s);
}
