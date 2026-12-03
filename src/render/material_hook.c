/* Shading parts put on the materials as three.c draws them (three.c's material hook, t3_renderer_set_material_hook):
 * the lighting parts (src/render/lighting.c: cluster, csm, plain, IES) and the gi parts (src/gi/reflection_probe.c: gi
 * and the G-buffer's MRT part) used to be put on by a walk of every mesh of the scene each frame, to catch a material
 * newly on a mesh or one whose extension changed: a city of 21,600 meshes paid two such walks a frame, one for each.
 * Now three.c hands over each draw's material before it picks the draw's program, and each system marks it there; both
 * remember their verdict by the material's extension, so a draw costs a table read. The walks still run when the
 * scene's structure changes (they list the lights and say which materials the gi part cannot join).
 * Only an object's own materials are marked (an override material is the pass's). A pass that swaps the materials'
 * extensions for a draw of its own (the G-buffer, src/gi/ssr.c) holds the hook while it draws (cw__material_hook_hold).
 * CW_TEST_MATERIAL_SCAN=1 (read once): no hook, the walks every frame as before (the reference and the timing's A);
 * CW_TEST_MATERIAL_HOOK_DROP=1: the hook on but marking nothing (gate material-hook's control: a material that appears
 * after the first frame draws without its parts). */
#include <stdlib.h>

#include "cartwheel/core.h"
#include "cartwheel/debug.h"
#include "pipeline_internal.h"

#ifdef T3_MATERIAL_HOOK
typedef struct mh_slot { t3_renderer *r; void *lighting, *gi; } mh_slot;
static mh_slot slots[8];
static int hold;
static uint32_t calls; /* (debug field render.material_hook_calls: draws whose material was looked at) */

void cw__lighting_material(void *L, t3_material *m); /* src/render/lighting.c */
void cw__gi_material(void *g, t3_material *m);       /* src/gi/reflection_probe.c */

static bool scan(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_MATERIAL_SCAN"); v = e && atoi(e); }
  return v;
}

static void hook(t3_material *m, t3_object *o, t3_material_pass pass, void *user) {
  (void)pass;
  mh_slot *s = user;
  if (hold || !m || !o) return;
  if (o->type != T3_MESH && o->type != T3_INSTANCED_MESH && o->type != T3_SKINNED_MESH && o->type != T3_BATCHED_MESH) return;
  const t3_mesh *me = (const t3_mesh *)o;
  bool own = false;
  for (int i = 0; i < me->material_count && !own; i++) own = me->materials[i] == m;
  if (!own) return;
  calls++;
  static int drop = -1;
  if (drop < 0) { const char *e = getenv("CW_TEST_MATERIAL_HOOK_DROP"); drop = e && atoi(e); }
  if (drop) return;
  uint16_t ext = m->extension;
  if (s->lighting) cw__lighting_material(s->lighting, m);
  if (s->gi) cw__gi_material(s->gi, m);
  /* (the gi part changed the extension: the lighting parts are looked at for the new one; both settle by extension) */
  if (s->lighting && m->extension != ext) cw__lighting_material(s->lighting, m);
}

static mh_slot *slot_of(t3_renderer *r, bool make) {
  for (int i = 0; i < 8; i++)
    if (slots[i].r == r) return &slots[i];
  if (!make) return NULL;
  for (int i = 0; i < 8; i++)
    if (!slots[i].r) {
      slots[i].r = r;
      t3_renderer_set_material_hook(r, hook, &slots[i]);
      return &slots[i];
    }
  return NULL;
}

bool cw__material_hook_bind(t3_renderer *r, int kind, void *who) {
  if (!r || scan()) return false;
  static bool field;
  if (!field) field = true, cw_debug_u32("render.material_hook_calls", &calls);
  mh_slot *s = slot_of(r, who != NULL);
  if (!s) return false;
  if (kind == CW__MH_LIGHTING) s->lighting = who;
  else s->gi = who;
  return true;
}

void cw__material_hook_forget(t3_renderer *r) {
  mh_slot *s = slot_of(r, false);
  if (s) *s = (mh_slot){ 0 };
}

void cw__material_hook_hold(bool on) { hold += on ? 1 : -1; }
unsigned long cw__material_hook_calls(void) { return calls; }
#else
bool cw__material_hook_bind(t3_renderer *r, int kind, void *who) { (void)r, (void)kind, (void)who; return false; }
void cw__material_hook_forget(t3_renderer *r) { (void)r; }
void cw__material_hook_hold(bool on) { (void)on; }
unsigned long cw__material_hook_calls(void) { return 0; }
#endif
