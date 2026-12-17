/* Opt-in glTF material compaction. Keep the first occurrence and its JSON
 * layout. Sort object keys only in the comparison copy, never array entries. */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "cwpack.h"
#include "json.h"

typedef struct { char *key; cwj *value; } member;

static int by_key(const void *a, const void *b) {
  return strcmp(((const member *)a)->key, ((const member *)b)->key);
}

static void sort_keys(cwj *v) {
  for (int i = 0; i < v->count; i++) sort_keys(v->items[i]);
  if (v->type != CWJ_OBJ || v->count < 2) return;
  member *tmp = cw_alloc(v->count * sizeof *tmp, CW_MEM_GENERAL);
  for (int i = 0; i < v->count; i++) tmp[i] = (member){v->keys[i], v->items[i]};
  qsort(tmp, v->count, sizeof *tmp, by_key);
  for (int i = 0; i < v->count; i++) {
    v->keys[i] = tmp[i].key;
    v->items[i] = tmp[i].value;
  }
  cw_free(tmp);
}

typedef struct {
  bool animated;
  int index;
  char *key;
} material;

/* Two passes. Mark independently animated materials before merging. Rewrite
 * the pointers after assigning the final indices, preserving property paths. */
static bool pointers(cwj *root, material *map, int count, bool rewrite) {
  cwj *anims = cwj_get(root, "animations");
  for (int i = 0; anims && i < anims->count; i++) {
    cwj *channels = cwj_get(anims->items[i], "channels");
    for (int j = 0; channels && j < channels->count; j++) {
      cwj *target = cwj_get(channels->items[j], "target");
      cwj *ext = cwj_get(cwj_get(target, "extensions"), "KHR_animation_pointer");
      const char *path = cwj_string(ext, "pointer");
      if (!path || strncmp(path, "/materials/", 11)) continue;
      char *tail;
      long id = strtol(path+11, &tail, 10);
      if (path[11] < '0' || path[11] > '9' || id < 0 || id >= count || *tail != '/') return false;
      if (!rewrite) map[id].animated = true;
      else if (map[id].index != id) {
        size_t cap = strlen(path)+1;
        char *next = cw_alloc(cap, CW_MEM_GENERAL);
        snprintf(next, cap, "/materials/%d%s", map[id].index, tail);
        cwj_set(ext, "pointer", cwj_str(next));
        cw_free(next);
      }
    }
  }
  return true;
}

static bool remap(cwj *v, const char *key, const material *map, int n) {
  double id = cwj_num_or(cwj_get(v, key), -1);
  if (!(id >= 0 && id < n && id == floor(id))) return false;
  if (map[(int)id].index != id) cwj_set(v, key, cwj_num(map[(int)id].index));
  return true;
}

static bool references(cwj *root, material *map, int n) {
  cwj *meshes = cwj_get(root, "meshes");
  for (int i = 0; meshes && i < meshes->count; i++) {
    cwj *ps = cwj_get(meshes->items[i], "primitives");
    for (int j = 0; ps && j < ps->count; j++) {
      cwj *p = ps->items[j];
      if (cwj_get(p, "material") && !remap(p, "material", map, n)) return false;
      cwj *variants = cwj_get(cwj_get(p, "extensions"), "KHR_materials_variants");
      cwj *mappings = cwj_get(variants, "mappings");
      for (int k = 0; mappings && k < mappings->count; k++)
        if (!remap(mappings->items[k], "material", map, n)) return false;
    }
  }
  return pointers(root, map, n, true);
}

bool cwp_merge_materials(cwj *root, const char *name, int *merged) {
  cwj *mats = cwj_get(root, "materials");
  if (!mats || mats->count < 2) return true;
  int n = mats->count;
  for (int i = 0; i < n; i++) {
    if (cwj_get(cwj_get(mats->items[i], "extensions"), "MSFT_lod")) {
      cwp_report("%s: mesh.merge_materials does not support MSFT_lod on materials", name);
      return false;
    }
  }
  material *map = cw_calloc(n, sizeof *map, CW_MEM_GENERAL);
  size_t size = 2 * (size_t)n;
  int *table = cw_calloc(size, sizeof *table, CW_MEM_GENERAL);
  bool ok = pointers(root, map, n, false);
  int kept = 0;
  for (int i = 0; ok && i < n; i++) {
    if (!map[i].animated) {
      cwj *copy = cwj_clone(mats->items[i]);
      sort_keys(copy);
      size_t len;
      map[i].key = cwj_write(copy, &len);
      cwj_free(copy);
      size_t slot = cw_hash_bytes(map[i].key, len, 0) % size;
      while (table[slot] && strcmp(map[table[slot]-1].key, map[i].key)) slot = (slot+1) % size;
      if (table[slot]) {
        map[i].index = map[table[slot]-1].index;
        continue;
      }
      table[slot] = i+1;
    }
    map[i].index = kept++;
  }
  if (ok) ok = references(root, map, n);
  if (ok) {
    int dst = 0;
    for (int i = 0; i < n; i++) {
      if (map[i].index == dst) mats->items[dst++] = mats->items[i];
      else cwj_free(mats->items[i]);
    }
    mats->count = dst;
    *merged = n-dst;
  } else cwp_report("%s: invalid material reference or animation pointer", name);
  for (int i = 0; i < n; i++) cw_free(map[i].key);
  cw_free(table);
  cw_free(map);
  return ok;
}
