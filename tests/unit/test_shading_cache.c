/* What the shading parts cost a big scene each frame (gate shading-cache).
 *
 * A material's parts are read from its extension name (cartwheel/shading.h). The engine asks for them every frame for
 * every material of the scene (the gi part's tagging, the G-buffer's walk), and a city has tens of thousands of meshes.
 * The name is split once per extension id (three.c never renames an id), and the gi tagging keeps its verdict per id,
 * so asking again costs a lookup.
 *
 *   parts: cw_shading_has / add / remove / set give the same answers on many materials, before and after the
 *          extension changes, with every material of one extension sharing one split (cw__shading_split_count moves
 *          by the extensions newly met, not the questions asked)
 *   gi_tag: a scene of 4000 meshes over six materials tagged 20 times: the plain, clustered and surface materials take
 *          the gi part, the terrain one does not, a Lambert never; the verdicts worked out from names
 *          (cw__gi_tag_decisions) are one per extension, not one per material per frame; a material whose
 *          extension changes later is decided again and tagged the same frame
 *   gi_index: the same scene through the gi pass's per-frame tagging (cw__gi_tag_indexed): the meshes are listed once
 *          and looked at again only when their slots change (cw__gi_meshes_tagged moves by the scene's meshes once,
 *          then by the changed ones), a material swapped in by a plain write or an extension taken off is tagged on
 *          the next frame, and a mesh added (the structure moved) is listed and tagged
 *
 * Controls (native, getenv): CW_TEST_SHADING_NO_SPLIT_CACHE=1 splits the name on every question (the split count
 * grows with the questions) and CW_TEST_GI_TAG_NO_MEMO=1 decides every material every frame (the decisions grow with
 * the frames); CW_TEST_GI_TAG_WALK=1 (the gate shading-cache-index) walks and tags the whole scene every frame, as
 * before; any of them fails the suite. */
#include <string.h>

#include "test.h"
#include "cartwheel/scene.h"
#include "cartwheel/shading.h"

/* engine internals (src/render/shading.c, src/gi/reflection_probe.c) */
#include "../../src/gi/gi_internal.h"

static void test_parts(void) {
  enum { N = 300 };
  t3_material *m[N];
  for (int i = 0; i < N; i++) m[i] = t3_mesh_standard_material_new(0x808080);
  unsigned long s0 = cw__shading_split_count();
  for (int i = 0; i < N; i++) {
    CHECK(cw_shading_add(m[i], "csm"));
    CHECK(cw_shading_add(m[i], "cluster"));
  }
  /* every material went none -> csm -> cluster_csm: two names met, each split once however many ask */
  int bad = 0;
  for (int k = 0; k < 50; k++)
    for (int i = 0; i < N; i++)
      bad += !cw_shading_has(m[i], "csm") || !cw_shading_has(m[i], "cluster") || cw_shading_has(m[i], "gi") ||
             cw_shading_has(m[i], "clu") || cw_shading_has(m[i], "");
  CHECK_EQ_INT(bad, 0);
  unsigned long splits = cw__shading_split_count() - s0;
  cw_info("shading_cache: %lu splits for %d materials asked %d times", splits, N, 50 * 5);
  CHECK(splits <= 4);
  /* removed, set from scratch, cleared: the answers follow the new names */
  for (int i = 0; i < N; i++) cw_shading_remove(m[i], "csm");
  for (int i = 0; i < N; i++) CHECK(cw_shading_has(m[i], "cluster") && !cw_shading_has(m[i], "csm"));
  const char *three[] = { "gi", "csm", "cluster" };
  CHECK(cw_shading_set(m[0], three, 3));
  CHECK(cw_shading_has(m[0], "gi") && cw_shading_has(m[0], "csm") && cw_shading_has(m[0], "cluster"));
  CHECK(cw_shading_set(m[0], NULL, 0));
  CHECK(!cw_shading_has(m[0], "gi") && !cw_shading_has(m[0], "cluster") && !t3_material_get_extension(m[0]));
  CHECK(!cw_shading_has(NULL, "gi"));
  for (int i = 0; i < N; i++) t3_release(m[i]);
}

static void test_gi_tag(void) {
  cw_tree *t = cw_tree_new();
  gi_tree *g = cw__gi_tree(t);
  t3_scene *sc = t3_scene_new();
  t3_material *plain = t3_mesh_standard_material_new(0x808080), *lit = t3_mesh_physical_material_new(0x808080),
              *terrain = t3_mesh_standard_material_new(0x808080), *lambert = t3_mesh_lambert_material_new(0x808080),
              *late = t3_mesh_standard_material_new(0x808080), *both = t3_mesh_standard_material_new(0x808080);
  CHECK(cw_shading_add(lit, "cluster"));
  CHECK(cw_shading_add(terrain, "terrain"));
  CHECK(cw_shading_add(late, "terrain"));
  const char *bc[] = { "cluster", "csm" };
  CHECK(cw_shading_set(both, bc, 2));
  t3_material *mats[] = { plain, lit, terrain, lambert, late, both };
  t3_geometry *geo = t3_box_geometry_new(1, 1, 1, 1, 1, 1);
  for (int i = 0; i < 4000; i++) {
    t3_object *grp = i % 8 ? NULL : t3_group_new();
    t3_mesh *mesh = t3_mesh_new(geo, mats[i % 6]);
    if (grp) {
      t3_object_add(grp, mesh);
      t3_object_add(&sc->base, grp);
      t3_release(grp);
    } else t3_object_add(&sc->base, mesh);
    t3_release(mesh);
  }
  unsigned long d0 = cw__gi_tag_decisions();
  for (int f = 0; f < 20; f++) cw__gi_tag(g, &sc->base);
  unsigned long d = cw__gi_tag_decisions() - d0;
  cw_info("shading_cache: %lu gi verdicts over 20 frames of 4000 meshes", d);
  CHECK(cw_shading_has(plain, "gi"));
  CHECK(cw_shading_has(lit, "gi") && cw_shading_has(lit, "cluster"));
  CHECK(cw_shading_has(both, "gi") && cw_shading_has(both, "csm"));
  CHECK(!cw_shading_has(terrain, "gi") && !cw_shading_has(late, "gi"));
  CHECK(!cw_shading_has(lambert, "gi"));
  /* six materials, and each newly tagged one's new name met once more: at most a dozen, never one a mesh a frame */
  CHECK(d <= 12);
  /* the late one's terrain taken off: decided again and tagged on the next walk */
  cw_shading_remove(late, "terrain");
  cw__gi_tag(g, &sc->base);
  CHECK(cw_shading_has(late, "gi"));
  /* a mesh's material swapped by a plain write is tagged on the next walk */
  t3_material *swapped = t3_mesh_standard_material_new(0x123456);
  t3_mesh *first = (t3_mesh *)sc->base.children[1];
  t3_release(first->materials[0]);
  first->materials[0] = swapped;
  cw__gi_tag(g, &sc->base);
  CHECK(cw_shading_has(swapped, "gi"));
  t3_release(sc);
  t3_release(geo);
  cw_tree_free(t); /* (the gi part comes off what it was put on) */
  CHECK(!cw_shading_has(plain, "gi"));
  for (size_t i = 0; i < CW_ARRAY_LEN(mats); i++) t3_release(mats[i]);
}

/* An engine water material keeps its own lighting on every preset.
 * Exercise the same material switching quality while a probe is live. */
static void test_gi_water(void) {
  cw_tree *t = cw_tree_new();
  gi_tree *g = cw__gi_tree(t);
  cw_node_add_child(cw_tree_root(t), cw_node_new("ReflectionProbe3D", "Probe"));
  CHECK(g->probes.count == 1);
  t3_material *mat = t3_mesh_standard_material_new(0x808080);
  t3_geometry *geo = t3_box_geometry_new(1, 1, 1, 1, 1, 1);
  t3_mesh *mesh = t3_mesh_new(geo, mat);
  const char *parts[] = { "water", "waterlow", "water" };
  for (size_t i = 0; i < CW_ARRAY_LEN(parts); i++) {
    t3_material_set_extension(mat, parts[i]);
    cw__gi_tag(g, &mesh->base);
    CHECK(cw_shading_has(mat, parts[i]) && !cw_shading_has(mat, "gi"));
    CHECK(g->warned_mats == 0);
  }
  t3_release(mesh);
  t3_release(geo);
  t3_release(mat);
  cw_tree_free(t);
}

static void test_gi_index(void) {
  cw_tree *t = cw_tree_new();
  gi_tree *g = cw__gi_tree(t);
  t3_scene *sc = t3_scene_new();
  t3_material *a = t3_mesh_standard_material_new(0x808080), *b = t3_mesh_standard_material_new(0x808080);
  CHECK(cw_shading_add(b, "terrain"));
  t3_geometry *geo = t3_box_geometry_new(1, 1, 1, 1, 1, 1);
  enum { N = 3000 };
  for (int i = 0; i < N; i++) {
    t3_object *grp = t3_group_new();
    t3_mesh *mesh = t3_mesh_new(geo, i % 2 ? a : b);
    t3_object_add(grp, mesh);
    t3_object_add(&sc->base, grp);
    t3_release(mesh);
    t3_release(grp);
  }
  unsigned long m0 = cw__gi_meshes_tagged();
  for (int f = 0; f < 20; f++) cw__gi_tag_indexed(g, sc);
  unsigned long looked = cw__gi_meshes_tagged() - m0;
  cw_info("shading_cache: %lu meshes looked at over 20 indexed frames of %d", looked, N);
  CHECK(cw_shading_has(a, "gi") && !cw_shading_has(b, "gi"));
  /* once each when listed, and once more each mesh whose material the first tagging renamed (a: half of them) */
  CHECK(looked <= (unsigned long)N * 2);
  /* a material swapped in by a plain write: tagged on the next frame */
  t3_material *c = t3_mesh_standard_material_new(0x445566);
  t3_mesh *m1 = (t3_mesh *)sc->base.children[1]->children[0];
  t3_release(m1->materials[0]);
  m1->materials[0] = c;
  cw__gi_tag_indexed(g, sc);
  CHECK(cw_shading_has(c, "gi"));
  /* b's terrain taken off: its meshes are looked at again and it takes the part */
  cw_shading_remove(b, "terrain");
  cw__gi_tag_indexed(g, sc);
  CHECK(cw_shading_has(b, "gi"));
  /* a mesh added with a new material: listed again (the structure moved) and tagged */
  t3_material *d = t3_mesh_physical_material_new(0x112233);
  t3_mesh *late = t3_mesh_new(geo, d);
  t3_object_add(sc->base.children[7], late);
  t3_release(late);
  cw__gi_tag_indexed(g, sc);
  CHECK(cw_shading_has(d, "gi"));
  t3_release(sc);
  t3_release(geo);
  cw_tree_free(t);
  t3_release(a), t3_release(b), t3_release(d);
}

static void test_emission(void) {
  t3_object *group = t3_group_new();
  t3_geometry *geo = t3_plane_geometry_new(1, 1, 1, 1);
  t3_material *a = t3_mesh_standard_material_new(0xffffff);
  t3_material *b = t3_mesh_standard_material_new(0xffffff);
  t3_mesh *mesh = t3_mesh_new_multi(geo, (t3_material *[]){ a, b }, 2);
  t3_object_add(group, mesh);
  uint64_t dark = cw__gi_emission_key(group);
  b->emissive = (t3_color){ 1, 0, 0 };
  uint64_t red = cw__gi_emission_key(group);
  CHECK(red != dark);
  b->roughness = 0.2f;
  b->version++;
  CHECK(cw__gi_emission_key(group) == red);
  b->emissive_intensity = 0.5f;
  uint64_t dim = cw__gi_emission_key(group);
  CHECK(dim != red);
  t3_texture *map = t3_data_texture_new(1, 1, (uint8_t[]){ 255, 255, 255, 255 });
  t3_material_set_texture(b, T3_EMISSIVE_MAP, map);
  uint64_t mapped = cw__gi_emission_key(group);
  CHECK(mapped != dim);
  map->version++;
  uint64_t uploaded = cw__gi_emission_key(group);
  CHECK(uploaded != mapped);
  map->offset.x = 0.25f;
  CHECK(cw__gi_emission_key(group) != uploaded);
  b->emissive_intensity = 0;
  CHECK(cw__gi_emission_key(group) == dark);
  map->version++;
  CHECK(cw__gi_emission_key(group) == dark);
  t3_release(map);
  t3_release(mesh);
  t3_release(group);
  t3_release(geo);
  t3_release(a);
  t3_release(b);
}

CW_TEST_SUITE("shading_cache", { "emission", test_emission }, { "parts", test_parts }, { "gi_tag", test_gi_tag }, { "gi_index", test_gi_index }, { "gi_water", test_gi_water })
