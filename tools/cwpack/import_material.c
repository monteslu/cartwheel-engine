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

/* Opt-in reachability pass. The packer runs this on the source JSON before
 * queuing external images (even on cache hits), and the importer runs the
 * same traversal before rewriting the GLB. Keep source order throughout. */
enum { MAT, TEX, IMG, SAMP, TABLES };
static const char *const sections[TABLES] = {"materials", "textures", "images", "samplers"};
typedef struct {
  cwj *array;
  int count, *index; /* -1 unreachable, then the new index */
} resource_table;

static bool supported_extension(const char *name) {
  static const char *const known[] = {
    "KHR_animation_pointer", "KHR_lights_punctual", "KHR_mesh_quantization",
    "KHR_texture_transform", "KHR_texture_basisu", "EXT_texture_webp", "EXT_texture_avif",
    "MSFT_texture_dds", "EXT_meshopt_compression", "EXT_mesh_gpu_instancing",
    "KHR_materials_variants", "KHR_materials_unlit", "KHR_materials_pbrSpecularGlossiness",
    "KHR_materials_clearcoat", "KHR_materials_sheen", "KHR_materials_ior",
    "KHR_materials_transmission", "KHR_materials_volume", "KHR_materials_specular",
    "KHR_materials_emissive_strength", "KHR_materials_iridescence", "KHR_materials_anisotropy",
    "KHR_materials_dispersion", "KHR_materials_diffuse_transmission"
  };
  for (size_t i = 0; i < sizeof known / sizeof *known; i++) if (!strcmp(name, known[i])) return true;
  return false;
}

/* Check actual extension objects too. Some exporters omit extensionsUsed. */
static const char *unsupported(const cwj *v) {
  for (int i = 0; v && i < v->count; i++) {
    const char *key = v->type == CWJ_OBJ ? v->keys[i] : "";
    if (!strcmp(key, "extras")) continue;
    const cwj *child = v->items[i];
    if (!strcmp(key, "extensions")) {
      if (child->type != CWJ_OBJ) return "malformed extensions";
      for (int j = 0; j < child->count; j++)
        if (!supported_extension(child->keys[j])) return child->keys[j];
    } else if (!strcmp(key, "extensionsUsed") || !strcmp(key, "extensionsRequired")) {
      for (int j = 0; j < child->count; j++) {
        const cwj *id = child->items[j];
        if (id->type != CWJ_STR) return "malformed extension list";
        if (!supported_extension(id->text)) return id->text;
      }
    }
    const char *bad = unsupported(child);
    if (bad) return bad;
  }
  return NULL;
}

static bool use_index(resource_table *table, cwj *obj, const char *key, bool rewrite) {
  double id = cwj_num_or(cwj_get(obj, key), -1);
  if (!(id >= 0 && id < table->count && id == floor(id))) return false;
  int *index = &table->index[(int)id];
  if (!rewrite) *index = 0;
  else if (*index < 0) return false;
  else if (*index != id) cwj_set(obj, key, cwj_num(*index));
  return true;
}

static bool texture_slots(resource_table *textures, cwj *v, bool rewrite) {
  for (int i = 0; i < v->count; i++) {
    const char *key = v->type == CWJ_OBJ ? v->keys[i] : "";
    if (!strcmp(key, "extras")) continue;
    size_t len = strlen(key);
    if (len >= 7 && !strcmp(key+len-7, "Texture")) {
      if (!use_index(textures, v->items[i], "index", rewrite)) return false;
    } else if (!texture_slots(textures, v->items[i], rewrite)) return false;
  }
  return true;
}

static bool pointer_refs(cwj *root, resource_table *tables, int count, bool rewrite) {
  cwj *anims = cwj_get(root, "animations");
  for (int i = 0; anims && i < anims->count; i++) {
    cwj *channels = cwj_get(anims->items[i], "channels");
    for (int j = 0; channels && j < channels->count; j++) {
      cwj *target = cwj_get(channels->items[j], "target");
      cwj *ext = cwj_get(cwj_get(target, "extensions"), "KHR_animation_pointer");
      if (!ext) continue;
      const char *path = cwj_string(ext, "pointer");
      if (!path || *path != '/') return false;
      for (int t = 0; t < count; t++) {
        size_t len = strlen(sections[t]);
        if (strncmp(path+1, sections[t], len) || path[1+len] != '/') continue;
        const char *start = path + len + 2;
        char *tail;
        long id = strtol(start, &tail, 10);
        if (*start < '0' || *start > '9' || id < 0 || id >= tables[t].count || *tail != '/') return false;
        int *index = &tables[t].index[id];
        if (!rewrite) *index = 0;
        else if (*index != id) {
          size_t cap = strlen(path)+1;
          char *next = cw_alloc(cap, CW_MEM_GENERAL);
          snprintf(next, cap, "/%s/%d%s", sections[t], *index, tail);
          cwj_set(ext, "pointer", cwj_str(next));
          cw_free(next);
        }
        break;
      }
    }
  }
  return true;
}

static bool material_refs(cwj *root, resource_table *tables, bool rewrite) {
  cwj *meshes = cwj_get(root, "meshes");
  for (int i = 0; meshes && i < meshes->count; i++) {
    cwj *ps = cwj_get(meshes->items[i], "primitives");
    for (int j = 0; ps && j < ps->count; j++) {
      cwj *p = ps->items[j];
      if (cwj_get(p, "material") && !use_index(&tables[MAT], p, "material", rewrite)) return false;
      cwj *variants = cwj_get(cwj_get(p, "extensions"), "KHR_materials_variants");
      cwj *mappings = cwj_get(variants, "mappings");
      for (int k = 0; mappings && k < mappings->count; k++)
        if (!use_index(&tables[MAT], mappings->items[k], "material", rewrite)) return false;
    }
  }
  return true;
}

static bool merge_materials(cwj *root, const char *name, cwp_prune_stats *stats) {
  cwj *mats = cwj_get(root, "materials");
  if (!mats || mats->count < 2) return true;
  int n = mats->count;
  for (int i = 0; i < n; i++) {
    if (cwj_get(cwj_get(mats->items[i], "extensions"), "MSFT_lod")) {
      cwp_report("%s: mesh.merge_materials does not support MSFT_lod on materials", name);
      return false;
    }
  }
  /* Mark independently animated materials before looking for duplicates. */
  int *index = cw_alloc((size_t)n * sizeof *index, CW_MEM_GENERAL);
  for (int i = 0; i < n; i++) index[i] = -1;
  resource_table map = {mats, n, index};
  char **keys = cw_calloc(n, sizeof *keys, CW_MEM_GENERAL);
  size_t size = 2 * (size_t)n;
  int *table = cw_calloc(size, sizeof *table, CW_MEM_GENERAL);
  bool ok = pointer_refs(root, &map, 1, false);
  int kept = 0;
  for (int i = 0; ok && i < n; i++) {
    if (index[i] < 0) {
      cwj *copy = cwj_clone(mats->items[i]);
      sort_keys(copy);
      size_t len;
      keys[i] = cwj_write(copy, &len);
      cwj_free(copy);
      size_t slot = cw_hash_bytes(keys[i], len, 0) % size;
      while (table[slot] && strcmp(keys[table[slot]-1], keys[i])) slot = (slot+1) % size;
      if (table[slot]) {
        index[i] = index[table[slot]-1];
        continue;
      }
      table[slot] = i+1;
    }
    index[i] = kept++;
  }
  if (ok) ok = material_refs(root, &map, true) && pointer_refs(root, &map, 1, true);
  if (ok) {
    int dst = 0;
    for (int i = 0; i < n; i++) {
      if (index[i] == dst) mats->items[dst++] = mats->items[i];
      else cwj_free(mats->items[i]);
    }
    mats->count = dst;
    stats->merged = n-dst;
    int prefix = 0;
    while (prefix < n && index[prefix] == prefix) prefix++;
    if (!stats->removed[MAT] || prefix < stats->stable[MAT]) stats->stable[MAT] = prefix;
  } else cwp_report("%s: invalid material reference or animation pointer", name);
  for (int i = 0; i < n; i++) cw_free(keys[i]);
  cw_free(table);
  cw_free(keys);
  cw_free(index);
  return ok;
}

static bool visit_resources(cwj *root, resource_table *tables, bool rewrite) {
  if (!pointer_refs(root, tables, TABLES, rewrite) || !material_refs(root, tables, rewrite)) return false;
  for (int i = 0; i < tables[MAT].count; i++) if (tables[MAT].index[i] >= 0)
    if (!texture_slots(&tables[TEX], tables[MAT].array->items[i], rewrite)) return false;
  for (int i = 0; i < tables[TEX].count; i++) if (tables[TEX].index[i] >= 0) {
    cwj *tex = tables[TEX].array->items[i], *ext = cwj_get(tex, "extensions");
    if (cwj_get(tex, "sampler") && !use_index(&tables[SAMP], tex, "sampler", rewrite)) return false;
    if (cwj_get(tex, "source") && !use_index(&tables[IMG], tex, "source", rewrite)) return false;
    const char *formats[] = {"KHR_texture_basisu", "EXT_texture_webp", "EXT_texture_avif", "MSFT_texture_dds"};
    for (size_t k = 0; k < sizeof formats / sizeof *formats; k++) {
      cwj *format = cwj_get(ext, formats[k]);
      if (format && !use_index(&tables[IMG], format, "source", rewrite)) return false;
    }
  }
  return true;
}

static bool prune_unused(cwj *root, const char *name, cwp_prune_stats *stats) {
  const char *bad = unsupported(root);
  if (bad) {
    cwp_report("%s: mesh.prune_unused does not support %s", name, bad);
    return false;
  }
  resource_table tables[TABLES] = {0};
  bool ok = false;
  for (int t = 0; t < TABLES; t++) {
    resource_table *tab = &tables[t];
    tab->array = cwj_get(root, sections[t]);
    if (!tab->array) continue;
    if (tab->array->type != CWJ_ARR) goto done;
    tab->count = tab->array->count;
    if (!tab->count) continue;
    tab->index = cw_alloc((size_t)tab->count * sizeof *tab->index, CW_MEM_GENERAL);
    for (int i = 0; i < tab->count; i++) tab->index[i] = -1;
  }
  if (!visit_resources(root, tables, false)) goto done;
  for (int t = 0; t < TABLES; t++) {
    int next = 0;
    for (int i = 0; i < tables[t].count; i++) if (tables[t].index[i] >= 0) tables[t].index[i] = next++;
  }
  if (!visit_resources(root, tables, true)) goto done;
  for (int t = 0; t < TABLES; t++) {
    resource_table *tab = &tables[t];
    int kept = 0;
    for (int i = 0; i < tab->count; i++) {
      if (tab->index[i] < 0) cwj_free(tab->array->items[i]);
      else tab->array->items[kept++] = tab->array->items[i];
    }
    stats->removed[t] = tab->count - kept;
    if (t == MAT || t == TEX) {
      int j = 0;
      while (j < tab->count && tab->index[j] == j) j++;
      stats->stable[t] = j;
    }
    if (tab->array) {
      tab->array->count = kept;
      if (!kept) cwj_remove(root, sections[t]);
    }
  }
  ok = true;
done:
  for (int t = 0; t < TABLES; t++) cw_free(tables[t].index);
  if (!ok) cwp_report("%s: mesh.prune_unused found an invalid resource reference or animation pointer", name);
  return ok;
}

bool cwp_compact_materials(cwj *root, const char *name, const cwp_settings *set, cwp_prune_stats *stats) {
  memset(stats, 0, sizeof *stats);
  if (cwp_settings_bool(set, "mesh.prune_unused", false) && !prune_unused(root, name, stats)) return false;
  if (cwp_settings_bool(set, "mesh.merge_materials", false) && !merge_materials(root, name, stats)) return false;
  return true;
}
