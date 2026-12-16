/* Keep the pinned Box3D recorder internals confined to this translation unit. */
#include <string.h>
#include "physics3d_internal.h"
#include "snapshot3d.h"
#include "../../deps/box3d/src/world_snapshot.h"
#include "../../deps/box3d/src/physics_world.h"
#include "../../deps/box3d/src/shape.h"

/* Mesh and heightfield shapes borrow registry bytes after deserialization.
 * Either the rollback slot or the live world can outlast the other. */
typedef struct cw__geometry3 {
  int refs;
  b3GeometryRegistry reg;
  b3RegistrySlot *slots;
} cw__geometry3;

struct cw__world3_image {
  cw_world3d world;
  b3RecBuffer buf;
  cw__geometry3 *geometry;
  CW_ARRAY(cw__body3) bodies;
  CW_ARRAY(cw__joint3) joints;
  CW_ARRAY(void *) shape_users;
  CW_ARRAY(b3SensorEndTouchEvent) sensors;
  CW_ARRAY(b3ContactEndTouchEvent) contacts;
  int substeps;
  int32_t steps, span;
  bool by_tick;
  uint32_t hash;
  b3BodyId ground;
};

void cw__geometry3_release(cw__geometry3 *g) {
  if (!g || --g->refs) return;
  for (int i = 0; i < g->reg.count; i++)
    if (g->slots[i].live) b3Free(g->slots[i].live, (size_t)g->slots[i].byteCount);
  cw_free(g->slots);
  b3FreeRegistry(&g->reg);
  cw_free(g);
}

void cw__world3_image_free(cw__world3_image *s) {
  if (!s) return;
  cw__geometry3_release(s->geometry);
  b3RecBufFree(&s->buf);
  cw_array_free(&s->bodies);
  cw_array_free(&s->joints);
  cw_array_free(&s->shape_users);
  cw_array_free(&s->sensors);
  cw_array_free(&s->contacts);
  cw_free(s);
}

/* The solver writes geometry ids into the stream. Sharing is safe only if
 * the full ordered registry matches, including bytes on a hash collision.
 * The live world's geometry can differ from its latest save after a rewind. */
static bool same_geometry(const b3GeometryRegistry *a, const b3GeometryRegistry *b) {
  if (a->count != b->count) return false;
  for (int i = 0; i < a->count; i++) {
    const b3GeometryEntry *x = &a->entries[i], *y = &b->entries[i];
    if (x->kind != y->kind || x->byteCount != y->byteCount || x->contentHash != y->contentHash ||
        memcmp(x->bytes, y->bytes, (size_t)x->byteCount)) return false;
  }
  return true;
}

static cw__geometry3 *share_geometry(cw__world3 *w, b3GeometryRegistry *reg) {
  cw__geometry3 *g = w->last_saved;
  if (g && same_geometry(&g->reg, reg)) {
    b3FreeRegistry(reg);
    g->refs++;
    return g;
  }
  cw__geometry3_release(g);
  g = w->last_saved = cw_calloc(1, sizeof *g, CW_MEM_PHYSICS);
  g->refs = 2; /* world cache and snapshot */
  g->reg = *reg;
  if (reg->count) g->slots = cw_calloc((size_t)reg->count, sizeof *g->slots, CW_MEM_PHYSICS);
  for (int i = 0; i < reg->count; i++) {
    b3GeometryEntry *e = &reg->entries[i];
    g->slots[i] = (b3RegistrySlot){ e->kind, e->byteCount, e->bytes, NULL };
  }
  return g;
}

cw__world3_image *cw__world3_save(cw_world3d world, size_t *bytes, uint64_t *hash) {
  cw__world3 *w = cw__w3(world);
  if (!w) return NULL;
  b3World *b = b3GetWorldFromId(w->id);
  cw__world3_image *s = cw_calloc(1, sizeof *s, CW_MEM_PHYSICS);
  s->world = world;
  s->substeps = w->substeps;
  s->steps = w->steps;
  s->span = w->span;
  s->by_tick = w->by_tick;
  s->hash = w->hash;
  s->ground = w->ground;
  b3Recording rec = { 0 };
  b3SerializeWorld(b, &s->buf, &rec);
  cw__geometry3 *g = s->geometry = share_geometry(w, &rec.registry);
  *bytes = sizeof *s + sizeof *g + (size_t)s->buf.capacity + (size_t)g->reg.capacity * sizeof *g->reg.entries;
  for (int i = 0; i < g->reg.count; i++) *bytes += sizeof *g->slots + (size_t)g->slots[i].byteCount;
  for (int i = 0; i < w->bodies.slot_count; i++) {
    cw__body3 *r = cw_pool_at(&w->bodies, i);
    if (r) cw_array_push(&s->bodies, *r);
  }
  for (int i = 0; i < w->joints.slot_count; i++) {
    cw__joint3 *r = cw_pool_at(&w->joints, i);
    if (r) cw_array_push(&s->joints, *r);
  }
  for (int i = 0; i < b->shapes.count; i++) {
    b3Shape *shape = &b->shapes.data[i];
    cw_array_push(&s->shape_users, shape->id == i ? shape->userData : NULL);
  }
  /* Events queued by destruction between steps belong to the next tick. */
  int k = b->endEventArrayIndex;
  for (int i = 0; i < b->sensorEndEvents[k].count; i++) cw_array_push(&s->sensors, b->sensorEndEvents[k].data[i]);
  for (int i = 0; i < b->contactEndEvents[k].count; i++) cw_array_push(&s->contacts, b->contactEndEvents[k].data[i]);
#define STORED(a) ((size_t)(a).cap * sizeof *(a).data)
  *bytes += STORED(s->bodies) + STORED(s->joints) + STORED(s->shape_users) + STORED(s->sensors) + STORED(s->contacts);
#undef STORED
  *hash = b3HashWorldState(b);
  return s;
}

bool cw__world3_restore(cw_world3d world, const cw__world3_image *s) {
  cw__world3 *w = cw__w3(world);
  if (!w || s->world.id != world.id) return false;
  b3World *b = b3GetWorldFromId(w->id);
  cw__geometry3 *g = s->geometry;
  b3RecReader reader = { .slots = g->slots, .slotCount = g->reg.count };
  if (!b3DeserializeIntoShell(s->buf.data, s->buf.size, b, &reader)) return false;
  g->refs++;
  cw__geometry3_release(w->geometry);
  w->geometry = g;
  w->substeps = s->substeps;
  w->steps = s->steps;
  w->span = s->span;
  w->by_tick = s->by_tick;
  w->hash = s->hash;
  w->ground = s->ground;
  cw_array_clear(&w->events);
  cw_array_clear(&w->breaking);
  cw_pool_free_all(&w->bodies);
  cw_pool_free_all(&w->joints);
  cw_pool_init(&w->bodies, sizeof(cw__body3), CW_MEM_PHYSICS);
  cw_pool_init(&w->joints, sizeof(cw__joint3), CW_MEM_PHYSICS);
  uint64_t id;
  for (int i = 0; i < s->bodies.count; i++) {
    cw__body3 *r = cw_pool_alloc(&w->bodies, &id);
    *r = s->bodies.data[i];
    b3Body_SetUserData(b3LoadBodyId(r->id), r);
  }
  for (int i = 0; i < s->joints.count; i++) {
    cw__joint3 *r = cw_pool_alloc(&w->joints, &id);
    *r = s->joints.data[i];
    b3Joint_SetUserData(b3LoadJointId(r->id), r);
  }
  for (int i = 0; i < s->shape_users.count; i++) b->shapes.data[i].userData = s->shape_users.data[i];
  for (int i = 0; i < 2; i++) {
    b3Array_Clear(b->sensorEndEvents[i]);
    b3Array_Clear(b->contactEndEvents[i]);
  }
  int k = b->endEventArrayIndex;
  for (int i = 0; i < s->sensors.count; i++) b3Array_Push(b->sensorEndEvents[k], s->sensors.data[i]);
  for (int i = 0; i < s->contacts.count; i++) b3Array_Push(b->contactEndEvents[k], s->contacts.data[i]);
  return true;
}
