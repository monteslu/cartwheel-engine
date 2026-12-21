#pragma once
#include <stdint.h>

/* Reading GL timers in batches avoids synchronizing with the driver every
 * frame. Consume the resulting totals in order at a fixed delay. A query
 * first eligible just after a batch is polled at age LAG + EVERY - 1,
 * and the controller can use its result before drawing the following frame. */
enum { CW_TIMER_LAG = 3, CW_TIMER_EVERY = 8, CW_RES_DELAY = CW_TIMER_LAG + CW_TIMER_EVERY };
typedef struct {
  uint64_t tag;
  unsigned epoch;
  int pending;
  float ms;
} cw_res_total;
typedef struct {
  cw_res_total slots[CW_RES_DELAY + 1];
} cw_res_queue;

static inline cw_res_total *cw__res_slot(cw_res_queue *queue, uint64_t frame) {
  return &queue->slots[frame % (CW_RES_DELAY + 1)];
}

/* Arm only frames requested by the controller. Each view of a split pass
 * increments pending separately. Missing queries leave an incomplete sum. */
static inline void cw__res_arm(cw_res_queue *queue, uint64_t frame, unsigned epoch) {
  cw_res_total *s = cw__res_slot(queue, frame);
  if (s->tag != frame + 1) *s = (cw_res_total){ .tag = frame + 1, .epoch = epoch };
}

static inline void cw__res_submit(cw_res_queue *queue, uint64_t frame) {
  cw_res_total *s = cw__res_slot(queue, frame);
  if (s->tag == frame + 1) s->pending++;
}

static inline void cw__res_arrive(cw_res_queue *queue, uint64_t frame, float ms) {
  cw_res_total *s = cw__res_slot(queue, frame);
  if (s->tag != frame + 1) return;
  s->ms += ms;
  s->pending--;
}

static inline float cw__res_take(cw_res_queue *queue, uint64_t frame, unsigned epoch) {
  if (frame < CW_RES_DELAY) return 0;
  uint64_t source = frame - CW_RES_DELAY;
  cw_res_total *s = cw__res_slot(queue, source);
  if (s->tag != source + 1) return 0;
  s->tag = 0;
  return s->epoch == epoch && !s->pending ? s->ms : 0;
}
