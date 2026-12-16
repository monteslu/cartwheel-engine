/* Unit tests that run natively AND as carts: each suite is an app whose
 * init() runs every test and publishes the counts as debug fields
 * (unit.passed, unit.failed, unit.checksum), so tests/gate.mjs compares them
 * across hosts like any other state. A failing check logs file:line. */
#ifndef CW_TEST_H
#define CW_TEST_H

#include <stdio.h>
#include <stdlib.h>

#include "cartwheel/core.h"
#include "cartwheel/gpu.h"
#include "cartwheel/debug.h"
#include "cartwheel/platform.h"

extern int32_t cw_test_passed, cw_test_failed;
extern int32_t cw_test_failure_line;
extern char cw_test_failure[256];
extern uint32_t cw_test_checksum; /* results that must agree across hosts fold in here */

/* A cart host can inspect this even when it cannot read stderr. */
#define CW_TEST_FAILURE(expr) \
  do { \
    if (!cw_test_failed++) { \
      cw_test_failure_line = __LINE__; \
      snprintf(cw_test_failure, sizeof cw_test_failure, "%s: %s", __func__, expr); \
    } \
  } while (0)
#define CHECK(cond) \
  do { \
    if (cond) cw_test_passed++; \
    else { CW_TEST_FAILURE(#cond); cw_error("CHECK failed %s:%d: %s", __FILE__, __LINE__, #cond); } \
  } while (0)
#define CHECK_EQ_INT(a, b) \
  do { \
    long long _a = (long long)(a), _b = (long long)(b); \
    if (_a == _b) cw_test_passed++; \
    else { CW_TEST_FAILURE(#a " == " #b); cw_error("CHECK_EQ failed %s:%d: %s = %lld, expected %lld", __FILE__, __LINE__, #a, _a, _b); } \
  } while (0)
#define FOLD(v) (cw_test_checksum = cw_hash32(&(v), sizeof(v), cw_test_checksum))

/* a suite with save data (define both before including this header): its region, kept in CW_SAVE_FILE natively */
#ifndef CW_TEST_SAVE
#define CW_TEST_SAVE NULL
#define CW_TEST_SAVE_SIZE 0
#endif

typedef void (*cw_test_fn)(void);
typedef struct { const char *name; cw_test_fn fn; } cw_test_case;

/* Define the suite: CW_TEST_SUITE("core", {"pool", test_pool}, ...). The cases run in init. A case that reads a
 * gate's switch (cw_test_env, which a cart host delivers at frame 2) goes in the suite's cw_test_late() instead,
 * which runs once at frame 2; unit.done waits for it. */
void cw_test_late(void) __attribute__((weak));
#define CW_TEST_SUITE(suite_name, ...) \
  int32_t cw_test_passed, cw_test_failed; \
  int32_t cw_test_failure_line; \
  char cw_test_failure[256]; \
  uint32_t cw_test_checksum = CW_HASH32_INIT; \
  static const cw_test_case cw__cases[] = { __VA_ARGS__ }; \
  static int32_t cw__done; \
  static int32_t cw__injected; \
  static void cw__test_update(void *u, double a) { /* Late controls also run in device-free simulations. */ \
    (void)u; (void)a; \
    /* the gate control's injected failure, from the first frame every host can set it (cw_test_env: frame 2, a cart \
     * host's first request) */ \
    if (!cw__injected && cw_frame_index() >= 1) { \
      cw__injected = 1; \
      if (cw_test_late) cw_test_late(); \
      if (cw_test_env("CW_TEST_INJECT_FAIL")) CHECK(!"injected failure (the gate control)"); \
      cw__done = 1; \
    } \
  } \
  static void cw__test_render(void *u, double a) { /* green = passed, red = failed (GL or WebGPU) */ \
    (void)u; (void)a; \
    cw_gpu_clear_window(cw_test_failed ? 0.8f : 0.1f, cw_test_failed ? 0.1f : 0.7f, 0.2f, 1); \
  } \
  static void cw__test_init(void *u) { \
    (void)u; \
    cw_debug_i32("unit.passed", &cw_test_passed); \
    cw_debug_i32("unit.failed", &cw_test_failed); \
    cw_debug_i32("unit.failure_line", &cw_test_failure_line); \
    cw_debug_bytes("unit.first_failure", cw_test_failure, sizeof cw_test_failure); \
    cw_debug_u32("unit.checksum", &cw_test_checksum); \
    cw_debug_i32("unit.done", &cw__done); \
    /* read in init on purpose: the control of tests/env-romdev.mjs (a cart must refuse it as an env request) */ \
    if (getenv("CW_TEST_EARLY_READ")) cw_info("CW_TEST_EARLY_READ set (read in init)"); \
    for (size_t i = 0; i < CW_ARRAY_LEN(cw__cases); i++) { \
      int before = cw_test_failed; \
      cw__cases[i].fn(); \
      cw_info("%s.%s: %s", suite_name, cw__cases[i].name, cw_test_failed == before ? "ok" : "FAILED"); \
    } \
    cw_info("%s: %d passed, %d failed", suite_name, cw_test_passed, cw_test_failed); \
  } \
  cw_app_desc cw_main(int argc, char **argv) { \
    (void)argc; (void)argv; \
    return (cw_app_desc){ .title = suite_name " tests", .width = 64, .height = 64, .debug = true, \
                          .init = cw__test_init, .update = cw__test_update, .render = cw__test_render, .save = CW_TEST_SAVE, .save_size = CW_TEST_SAVE_SIZE }; \
  }

#endif
