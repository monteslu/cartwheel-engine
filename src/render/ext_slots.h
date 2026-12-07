/* The engine's extension hooks set their values by slot (three.c's t3_extension_slot): each name is resolved to its
 * number once, on its first use, and every draw after sets the value by that number, with no name lookup or string
 * comparison on the draw. The by-name calls do the same (same answers, same reports of a value a program lacks).
 *   cw_ext_uniform(c, "name", v, n) / cw_ext_texture(c, "name", tex): a literal name, its slot kept at the call site;
 *   cw_ext_slot(&slot, name): a name built at run time, its slot kept where the caller keeps it (0: not yet resolved).
 * CW_TEST_EXT_BY_NAME=1 (read once): every value set by name, as before (the timing control and the reference the
 * gate ext-slots compares with); CW_TEST_EXT_SLOT_SHIFT=1: every uniform set by the slot after its own (the gate's
 * control: values land on the wrong uniforms and the picture must change). */
#ifndef CW_EXT_SLOTS_H
#define CW_EXT_SLOTS_H

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#include "three.h"

#ifdef T3_EXTENSION_SLOTS
static inline bool cw__ext_by_name(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_EXT_BY_NAME"); v = e && atoi(e); }
  return v;
}
static inline int cw_ext_slot(int *slot, const char *name) {
  if (!*slot) *slot = t3_extension_slot(name);
  return *slot;
}
static inline int cw__ext_shift(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_EXT_SLOT_SHIFT"); v = e && atoi(e); }
  return v;
}
static inline bool cw__ext_uniform(t3_extension_ctx *c, int *slot, const char *name, const float *v, int n) {
  if (cw__ext_by_name()) return t3_extension_set_uniform(c, name, v, n);
  return t3_extension_set_uniform_slot(c, cw_ext_slot(slot, name) + cw__ext_shift(), v, n);
}
static inline bool cw__ext_texture(t3_extension_ctx *c, int *slot, const char *name, t3_texture *t) {
  if (cw__ext_by_name()) return t3_extension_set_texture(c, name, t);
  return t3_extension_set_texture_slot(c, cw_ext_slot(slot, name), t);
}
#define cw_ext_uniform(c, name, v, n) ({ static int cw__slot_; cw__ext_uniform((c), &cw__slot_, (name), (v), (n)); })
#define cw_ext_texture(c, name, t) ({ static int cw__slot_; cw__ext_texture((c), &cw__slot_, (name), (t)); })
#define cw_ext_uniform_at(c, slot, name, v, n) cw__ext_uniform((c), (slot), (name), (v), (n))
#define cw_ext_texture_at(c, slot, name, t) cw__ext_texture((c), (slot), (name), (t))
#endif

/* A draw hook whose values for a program are a function of a key it can name (the material, a flag of the object) and of
 * state that holds for a whole render (the frame's clock, its wind) sets them once for each key a program meets in a
 * render: cw__fill_memo_hit says the program's last fill in this render had this key (the program keeps what was set,
 * so there is nothing to set again) and records it otherwise. A table of FILL_MEMO entries a part, by program. Only
 * for values that no other draw hook writes and that are not textures (a draw hook's textures are cleared between draws
 * unless its part has a render hook). CW_TEST_FILL_MEMO_OFF=1: every value set on every draw (a reference). */
#ifdef T3_EXTENSION_PROGRAM
enum { CW_FILL_MEMO = 256 };
typedef struct cw__fill_memo { const void *prog; const t3_renderer *r; uint32_t stamp; uint64_t key; } cw__fill_memo;
static inline bool cw__fill_memo_off(void) {
  static int v = -1;
  if (v < 0) { const char *e = getenv("CW_TEST_FILL_MEMO_OFF"); v = e && atoi(e); }
  return v;
}
static inline bool cw__fill_memo_hit(cw__fill_memo *tab, t3_extension_ctx *c, uint64_t key) {
  if (cw__fill_memo_off()) return false;
  const void *prog = t3_extension_program(c);
  const t3_renderer *r = t3_extension_renderer(c);
  uint32_t stamp = t3_extension_render_stamp(c);
  cw__fill_memo *m = &tab[((uintptr_t)prog >> 4 ^ (uintptr_t)prog >> 12) & (CW_FILL_MEMO - 1)];
  if (m->prog == prog && m->r == r && m->stamp == stamp && m->key == key) return true;
  *m = (cw__fill_memo){ prog, r, stamp, key };
  return false;
}
#else
typedef int cw__fill_memo;
enum { CW_FILL_MEMO = 1 };
static inline bool cw__fill_memo_hit(cw__fill_memo *tab, t3_extension_ctx *c, uint64_t key) { (void)tab, (void)c, (void)key; return false; }
#endif

#ifndef T3_EXTENSION_SLOTS
#define cw_ext_uniform(c, name, v, n) t3_extension_set_uniform((c), (name), (v), (n))
#define cw_ext_texture(c, name, t) t3_extension_set_texture((c), (name), (t))
#define cw_ext_uniform_at(c, slot, name, v, n) ((void)(slot), t3_extension_set_uniform((c), (name), (v), (n)))
#define cw_ext_texture_at(c, slot, name, t) ((void)(slot), t3_extension_set_texture((c), (name), (t)))
#endif

#endif
