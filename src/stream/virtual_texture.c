#include <math.h>
#include <stdio.h>
#include "cartwheel/core.h"
#include "cartwheel/stream.h"
#include "cartwheel/surface.h"

typedef struct vt_slot {
  int x, y, level;
  bool ready, wanted;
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
  for (int j=0;j<span;j++) for (int k=0;k<span;k++)
    memcpy(v->table->pixels+4*((y+j)*v->grid+x+k),entry,4);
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

cw_virtual_texture_stats cw_virtual_texture_update(cw_virtual_texture *v, float u0, float v0, float u1, float v1, int width, int height) {
  if (!v || !(u0>=0 && u0<u1 && u1<=1 && v0>=0 && v0<v1 && v1<=1) || width<1 || height<1)
    return (cw_virtual_texture_stats){0};
  cw_virtual_texture_stats *st=&v->stats;
  int count=v->side*v->side, grid=v->grid, level=0;
  int x0,y0,x1,y1;
  for (;;) {
    x0=(int)(u0*grid); y0=(int)(v0*grid);
    x1=(int)ceilf(u1*grid); y1=(int)ceilf(v1*grid);
    if (grid==1 || ((x1-x0)*(y1-y0)<count &&
        ((u1-u0)*grid*v->tile<2.0f*width || (v1-v0)*grid*v->tile<2.0f*height))) break;
    grid/=2;
    level++;
  }
  st->level=level;
  st->wanted=grid==1 ? 0 : (x1-x0)*(y1-y0);
  st->pending=st->ready=0;
  int present[1024]={0};
  for (int i=1;i<count;i++) {
    vt_slot *s=v->slots+i;
    if (!s->wanted) continue;
    if (level!=s->level || s->x<x0 || s->x>=x1 || s->y<y0 || s->y>=y1) {
      if (s->ready) { map_tile(v,i,true); st->evictions++; }
      if (s->request.id) { cw_res_release(s->request); st->cancelled++; }
      *s=(vt_slot){0};
      continue;
    }
    present[(s->y-y0)*(x1-x0)+s->x-x0]=i;
    if (s->request.id) {
      cw_res_state state=cw_res_get_state(s->request);
      if (state==CW_RES_STATE_LOADING) { st->pending++; continue; }
      const cw_blob *b=state==CW_RES_STATE_READY ? cw_res_blob(s->request) : NULL;
      if (b && install(v,i,b->data,b->len)) { map_tile(v,i,false); st->installs++; }
      else { st->failures++; }
      cw_res_release(s->request);
      s->request=(cw_res){0};
    }
    if (s->ready) st->ready++;
  }
  int next=1;
  for (int j=0;j<st->wanted && st->pending<v->limit;j++) {
    if (present[j]) continue;
    while (next<count && v->slots[next].wanted) next++;
    if (next==count) break;
    vt_slot *s=v->slots+next++;
    s->x=x0+j%(x1-x0); s->y=y0+j/(x1-x0); s->level=level; s->wanted=true;
    char path[1024];
    snprintf(path,sizeof path,"%s.%d.%d.%d.bin",v->path,level,s->x,s->y);
    s->request=cw_res_load_async_ex(path,CW_RES_BINARY,&(cw_res_load_opts){.lane=1});
    st->requests++;
    if (s->request.id) st->pending++;
    else { st->failures++; }
  }
  return *st;
}
