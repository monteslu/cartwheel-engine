/* Engine-made copies of a game's material follow it (material_follow.h). */
#include <stddef.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/platform.h"
#include "material_follow.h"

/* the retained textures, by offset */
static const size_t TEX[] = {
  offsetof(t3_material, map), offsetof(t3_material, normal_map), offsetof(t3_material, ao_map),
  offsetof(t3_material, emissive_map), offsetof(t3_material, roughness_map), offsetof(t3_material, metalness_map),
  offsetof(t3_material, alpha_map), offsetof(t3_material, env_map), offsetof(t3_material, light_map),
  offsetof(t3_material, clearcoat_normal_map), offsetof(t3_material, gradient_map),
};
#define NTEX (sizeof TEX / sizeof TEX[0])
static t3_texture **tex_at(t3_material *m, size_t i) { return (t3_texture **)((char *)m + TEX[i]); }

bool cw__material_follow(t3_material *copy, const t3_material *src, const cw__material_override *o) {
  if (!copy || !src || copy == src) return false;
  /* CW_TEST_MATERIAL_NO_FOLLOW=1: the copy keeps what it was made with but the overrides, as before (the gate's control) */
  static int no_follow = -1;
  if (no_follow < 0 && cw_frame_index() > 0) no_follow = cw_test_env("CW_TEST_MATERIAL_NO_FOLLOW") != NULL;
  if (no_follow > 0) {
    float op = o ? src->opacity * o->opacity : copy->opacity;
    bool tr = o && o->transparent && !copy->transparent;
    copy->opacity = op;
    if (tr) copy->transparent = true, copy->version++;
    return tr;
  }
  t3_material before = *copy;
  /* everything the source holds, but the copy's own identity, reference count, version and the renderer's signature */
  memcpy(copy, src, sizeof *copy);
  copy->_kind = before._kind, copy->_refs = before._refs, copy->id = before.id;
  copy->version = before.version, copy->_sig_epoch = before._sig_epoch, copy->_sig = before._sig;
  /* its shading parts are its own: the engine's lighting walk gives the drawn copy the cluster, cascade and probe parts
   * (the source, out of the scene while the copy stands in, has not had them), a Surface node's copy carries its
   * surface */
  copy->extension = before.extension;
  if (o) {
    copy->opacity = src->opacity * o->opacity;
    if (o->transparent) copy->transparent = true;
    if (o->shadow_dither) copy->shadow_dither = true;
    if (o->no_depth_write) copy->depth_write = false;
  }
  for (size_t i = 0; i < NTEX; i++) {
    t3_texture *now = *tex_at(copy, i), *was = *tex_at(&before, i);
    if (now != was) {
      t3_retain(now);
      t3_release(was);
    }
  }
  /* a change the copy did not have: its version moves, as the source's did (three.js's needsUpdate) */
  bool changed = memcmp(&before, copy, sizeof *copy) != 0;
  if (changed) copy->version++;
  return changed;
}
