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
#else
#define cw_ext_uniform(c, name, v, n) t3_extension_set_uniform((c), (name), (v), (n))
#define cw_ext_texture(c, name, t) t3_extension_set_texture((c), (name), (t))
#define cw_ext_uniform_at(c, slot, name, v, n) ((void)(slot), t3_extension_set_uniform((c), (name), (v), (n)))
#define cw_ext_texture_at(c, slot, name, t) ((void)(slot), t3_extension_set_texture((c), (name), (t)))
#endif

#endif
