/* The debug field table is bounded (src/debug/fields.c): an app that registers more fields than the table holds gets
 * the first ones and one error, and nothing past the table is written. Until v0.126.5 a release build (CW_ASSERT
 * compiled out) wrote on past its 512 entries into the statics after it: Sky Fighter's 520-odd fields overwrote
 * fx_gl.c's uniform location cache (natively a SIGSEGV in cw_map_get, a memory trap in carts). Here 1,100 more fields
 * are registered at frame 2 (cw_test_late, where a cart host's env request has arrived), with a guard on each side of
 * a probe the registry must leave alone. Control: CW_TEST_DEBUG_FIELDS_UNBOUNDED=1, no bound as before (into spare room past the table, so it fails its
 * checks instead of corrupting the statics after it). */
#include <string.h>

#include "test.h"

int cw__debug_field_count(void);
int cw__debug_field_cap(void);
int cw__debug_fields_refused(void);

#define EXTRA 1100
static char names[EXTRA][24];
static int32_t values[EXTRA];
static int32_t probe = 7;

static void test_registered_first(void) {
  CHECK(cw__debug_field_cap() >= 1024); /* wasmcart hosts read 1024 */
  CHECK(cw__debug_field_count() < cw__debug_field_cap());
}

CW_TEST_SUITE("debug_fields", { "registered_first", test_registered_first })

void cw_test_late(void) {
  int before = cw__debug_field_count(), cap = cw__debug_field_cap();
  cw_debug_i32("unit.debug_probe", &probe);
  for (int i = 0; i < EXTRA; i++) {
    snprintf(names[i], sizeof names[i], "fill.%04d", i);
    values[i] = i;
    cw_debug_i32(names[i], &values[i]);
  }
  CHECK_EQ_INT(cw__debug_field_count(), cap);                       /* the table full, not past it */
  CHECK_EQ_INT(cw__debug_fields_refused(), before + 1 + EXTRA - cap); /* each field past it refused */
  /* a field already in the table is still re-pointed when the table is full */
  static int32_t probe2 = 9;
  cw_debug_i32("unit.debug_probe", &probe2);
  CHECK_EQ_INT(cw__debug_field_count(), cap);
  CHECK_EQ_INT(probe, 7);
  probe = 8; /* (the dump reads probe2 now: 9) */
}
