#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include "cartwheel/core.h"
#include "cartwheel/stream.h"
#include "cartwheel/surface.h"

typedef struct vt_slot {
  int x, y, level;
  bool ready, wanted, held;
  cw_res request;
} vt_slot;

struct cw_virtual_texture {
  char *path;
  t3_material *material;
  t3_texture *atlas, *table;
  int side, tile, grid, root, limit;
  cw_virtual_texture_stats stats;
  vt_slot slots[];
};

static uint32_t word(const uint8_t *p) {
  return p[0] | (uint32_t)p[1]<<8 | (uint32_t)p[2]<<16 | (uint32_t)p[3]<<24;
}

static bool install(cw_virtual_texture *v, int i, const uint8_t *p, size_t size) {
  int pitch = v->tile+2, x = i%v->side*pitch, y = i/v->side*pitch;
  if (size != 4u+4u*pitch*pitch || word(p) != cw_hash32(p+4,size-4,2166136261u)) return false;
  t3_texture *a = v->atlas;
  for (int j=0; j<pitch; j++)
    memcpy(a->pixels+4*((y+j)*a->width+x),p+4+4*pitch*j,4*pitch);
  t3_texture_add_update_rect(a,x,y,pitch,pitch);
  a->version++;
  v->slots[i].ready = true;
  return true;
}

/* Each entry maps a finest-level tile to its physical slot and resident
 * level. Slot zero supplies the root until the requested tile is valid. */
static void map_tile(cw_virtual_texture *v, int i, bool clear) {
  vt_slot *s = v->slots+i;
  int span = 1<<s->level, slot = clear ? 0 : i;
  uint8_t entry[4] = {slot%v->side,slot/v->side,clear ? v->root : s->level,255};
  int x=s->x*span, y=s->y*span;
  bool changed=false;
  for (int j=0;j<span;j++) for (int k=0;k<span;k++) {
    uint8_t *dst=v->table->pixels+4*((y+j)*v->grid+x+k);
    /* A parent can arrive or leave while its sharper children are resident. */
    if (i && (clear ? dst[1]*v->side+dst[0]!=i : dst[3] && dst[2]<s->level)) continue;
    if (!memcmp(dst,entry,4)) continue;
    memcpy(dst,entry,4);
    changed=true;
  }
  if (!changed) return;
  t3_texture_add_update_rect(v->table,x,y,span,span);
  v->table->version++;
}

void cw_virtual_texture_close(cw_virtual_texture *v) {
  if (!v) return;
  for (int i=1;i<v->side*v->side;i++) cw_res_release(v->slots[i].request);
  if (v->material) {
    cw_surface_remove(v->material,"cwvirtual");
    t3_release(v->material);
  }
  t3_release(v->table);
  t3_release(v->atlas);
  cw_free(v->path);
  cw_free(v);
}

cw_virtual_texture *cw_virtual_texture_open(const char *path, t3_material *m, int side, int limit) {
  if (!path || !*path || strlen(path)>960 || !m || side<1 || side>32 || limit<1 || limit>16 ||
      cw_surface_has(m,"cwvirtual")) return NULL;
  cw_res res = cw_res_load(path,CW_RES_BINARY);
  const cw_blob *b = cw_res_blob(res);
  cw_virtual_texture *v = NULL;
  if (!b || b->len<16 || memcmp(b->data,"CVT1",4)) goto fail;
  uint32_t w=word(b->data+4), tile=word(b->data+8);
  if (tile<32 || tile>256 || (tile&(tile-1)) || w<tile || w>256*tile || (w&(w-1)) ||
      (tile+2)*side>4096 || b->len!=16+4*(tile+2)*(tile+2)) goto fail;
  v = cw_calloc(1,sizeof *v+side*side*sizeof(vt_slot),CW_MEM_RENDER);
  v->path = cw_strdup(path,CW_MEM_RENDER);
  v->side=side; v->tile=tile; v->grid=w/tile; v->limit=limit;
  for (int n=v->grid;n>1;n/=2) v->root++;
  int dim=(tile+2)*side;
  v->atlas=t3_data_texture_new(dim,dim,NULL);
  v->atlas->min_filter=v->atlas->mag_filter=T3_LINEAR;
  v->atlas->color_space=T3_SRGB_COLOR_SPACE;
  v->table=t3_data_texture_new(v->grid,v->grid,NULL);
  v->stats.atlas_bytes=4*dim*dim;
  v->stats.table_bytes=4*v->grid*v->grid;
  v->slots[0].level=v->root;
  if (!install(v,0,b->data+12,b->len-12)) goto fail;
  map_tile(v,0,false);
  if (!cw_surface_apply(m,"cwvirtual")) goto fail;
  v->material=t3_retain(m);
  const float layout[3]={(float)v->grid,(float)tile,1.0f/dim};
  if (!cw_surface_set_texture(m,"cwvirtual","atlas",v->atlas) ||
      !cw_surface_set_texture(m,"cwvirtual","pages",v->table) ||
      !cw_surface_set(m,"cwvirtual","layout",layout,3)) goto fail;
  cw_res_release(res);
  return v;
fail:
  cw_res_release(res);
  cw_virtual_texture_close(v);
  return NULL;
}

/* The tree is at most eight levels deep. Walk only requested branches.
 * Once a plan overflows the atlas, retry with a coarser minimum mip. */
typedef struct vt_tile {
  uint8_t level, x, y;
  uint16_t slot;
} vt_tile;
typedef struct vt_plan {
  const cw_texture_view *views;
  int count, tile, minimum, used, capacity;
  bool forecast;
  vt_tile tiles[1024];
} vt_plan;

static bool collect(vt_plan *p, int x, int y, int level, int grid) {
  if (p->used>p->capacity) return false;
  bool descend=false, here=false, blocked=false;
  for (int i=0;i<p->count;i++) {
    const cw_texture_view *a=&p->views[i];
    if (a->u0*grid>=x+1 || a->u1*grid<=x || a->v0*grid>=y+1 || a->v1*grid<=y) continue;
    if (a->prefetch!=p->forecast) {
      if (p->forecast) blocked=true;
      continue;
    }
    /* The parent already meets the projection target for this rectangle. */
    float w=(a->u1-a->u0)*grid*p->tile, h=(a->v1-a->v0)*grid*p->tile;
    if (w>=2.0f*a->width && h>=2.0f*a->height) continue;
    if (level>p->minimum && (w<a->width || h<a->height)) descend=true;
    else here=true;
  }
  if (descend) {
    bool full=true;
    for (int j=0;j<4;j++)
      if (!collect(p,2*x+j%2,2*y+j/2,level-1,grid*2)) full=false;
    if (full) return true; /* children cover the entire parent */
  }
  if (!here || blocked || grid==1 || p->used>p->capacity) return false;
  if (p->used<p->capacity) p->tiles[p->used]=(vt_tile){level,x,y,0};
  p->used++;
  return true;
}

static int compare_tile(const void *left, const void *right) {
  const vt_tile *a=left, *b=right;
  if (a->level!=b->level) return b->level-a->level; /* broad coverage first */
  if (a->y!=b->y) return a->y-b->y;
  return a->x-b->x;
}

/* Reserve a resident parent while finer tiles are in flight. The old page
 * table points directly to the best available fallback for a missing tile.
 * Live requests already own their slots. Forecasts get the remainder. */
static void retain_parents(cw_virtual_texture *v, vt_plan *p) {
  for (int i=1;i<v->side*v->side;i++) v->slots[i].held=false;
  for (int j=0;j<p->used && p->capacity>p->used;j++) {
    vt_tile t=p->tiles[j];
    int cell=((t.y*v->grid+t.x)<<t.level);
    const uint8_t *old=v->table->pixels+4*cell;
    int i=old[1]*v->side+old[0];
    if (!i || old[2]<=t.level || v->slots[i].held) continue;
    vt_slot *s=v->slots+i;
    vt_tile parent={s->level,s->x,s->y,0};
    if (bsearch(&parent,p->tiles,p->used,sizeof parent,compare_tile)) continue;
    s->held=true;
    p->capacity--;
  }
}

cw_virtual_texture_stats cw_virtual_texture_update(cw_virtual_texture *v, float u0, float v0, float u1, float v1, int width, int height) {
  return cw_virtual_texture_update_views(v,&(cw_texture_view){u0,v0,u1,v1,width,height,false},1);
}

cw_virtual_texture_stats cw_virtual_texture_update_views(cw_virtual_texture *v, const cw_texture_view *views, int count) {
  if (!v || !views || count<1) return (cw_virtual_texture_stats){0};
  bool forecast=false;
  for (int i=0;i<count;i++) {
    const cw_texture_view *a=&views[i];
    if (!(a->u0>=0 && a->u0<a->u1 && a->u1<=1 && a->v0>=0 && a->v0<a->v1 && a->v1<=1) ||
        a->width<1 || a->height<1) return (cw_virtual_texture_stats){0};
    forecast |= a->prefetch;
  }
  int slots=v->side*v->side;
  vt_plan plan={.views=views,.count=count,.tile=v->tile,.capacity=slots-1};
  cw_virtual_texture_stats *st=&v->stats;
  st->wanted=st->ready=st->pending=st->pending_ahead=st->ahead=0;
  st->level=v->root;
  st->retained=0;
  for (int pass=0;pass<2;pass++) {
    if (pass && (!forecast || st->wanted==plan.capacity)) break;
    plan.forecast=pass!=0;
    for (plan.minimum=0;plan.minimum<v->root;plan.minimum++) {
      plan.used=st->wanted;
      collect(&plan,0,0,v->root,1);
      if (plan.used<=plan.capacity) break;
      plan.used=st->wanted;
    }
    qsort(plan.tiles+st->wanted,plan.used-st->wanted,sizeof(vt_tile),compare_tile);
    if (!pass) {
      st->wanted=plan.used;
      retain_parents(v,&plan);
      if (st->wanted) st->level=plan.tiles[st->wanted-1].level;
    }
  }

  bool removed=false;
  for (int i=1;i<slots;i++) {
    vt_slot *s=v->slots+i;
    if (!s->wanted) continue;
    vt_tile key={s->level,s->x,s->y,0};
    vt_tile *tile=bsearch(&key,plan.tiles,st->wanted,sizeof key,compare_tile);
    if (!tile) tile=bsearch(&key,plan.tiles+st->wanted,plan.used-st->wanted,sizeof key,compare_tile);
    if (!tile) {
      if (s->held) continue;
      if (s->ready) { map_tile(v,i,true); removed=true; st->evictions++; }
      if (s->request.id) { cw_res_release(s->request); st->cancelled++; }
      *s=(vt_slot){0};
      continue;
    }
    tile->slot=i;
    if (s->request.id) {
      cw_res_state state=cw_res_get_state(s->request);
      if (state==CW_RES_STATE_LOADING) continue;
      const cw_blob *b=state==CW_RES_STATE_READY ? cw_res_blob(s->request) : NULL;
      if (b && install(v,i,b->data,b->len)) { map_tile(v,i,false); st->installs++; }
      else st->failures++;
      cw_res_release(s->request);
      s->request=(cw_res){0};
    }
    if (s->ready) {
      if (tile-plan.tiles<st->wanted) st->ready++;
      else st->ahead++;
    }
  }
  for (int i=1;i<slots;i++) {
    vt_slot *s=v->slots+i;
    if (!s->held) continue;
    if (st->ready<st->wanted) { st->retained++; continue; }
    map_tile(v,i,true);
    *s=(vt_slot){0};
    st->evictions++;
    removed=true;
  }
  /* Restore resident ancestors in cells uncovered by evicted children.
   * Existing mappings generate no uploads. */
  if (removed) for (int i=1;i<slots;i++) if (v->slots[i].ready) map_tile(v,i,false);

  int next=1, live_pending=0;
  for (int pass=0;pass<2;pass++) {
    int begin=pass ? st->wanted : 0, end=pass ? plan.used : st->wanted;
    /* Keep matching in-flight reads first. Live reads may displace forecasts. */
    for (int j=begin;j<end;j++) {
      vt_slot *s=v->slots+plan.tiles[j].slot;
      if (!s->request.id) continue;
      if (st->pending>=v->limit) {
        cw_res_release(s->request);
        *s=(vt_slot){0};
        plan.tiles[j].slot=0;
        st->cancelled++;
      } else st->pending++;
    }
    for (int j=begin;j<end && st->pending<v->limit;j++) {
      vt_tile t=plan.tiles[j];
      if (t.slot) continue;
      while (next<slots && v->slots[next].wanted) next++;
      if (next==slots) break;
      vt_slot *s=v->slots+next++;
      s->x=t.x; s->y=t.y; s->level=t.level; s->wanted=true;
      char path[1024];
      snprintf(path,sizeof path,"%s.%d.%d.%d.bin",v->path,s->level,s->x,s->y);
      s->request=cw_res_load_async_ex(path,CW_RES_BINARY,&(cw_res_load_opts){.lane=1,.priority=pass ? 0 : 1});
      st->requests++;
      if (s->request.id) st->pending++;
      else st->failures++;
    }
    if (!pass) live_pending=st->pending;
  }
  st->pending_ahead=st->pending-live_pending;
  return *st;
}
