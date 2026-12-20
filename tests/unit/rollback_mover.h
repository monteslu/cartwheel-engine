/* Shared deterministic input and movement for the rollback tests and benchmark. */
#pragma once
#include "cartwheel/net.h"

typedef struct rbm { cw_vec2 vel; int player; } rbm;
static const cw_prop rbm_props[] = {
  CW_PROP_FIELD(rbm, vel, CW_T_VEC2, CW_PROP_DEFAULT, "velocity"),
  CW_PROP_FIELD(rbm, player, CW_T_INT, CW_PROP_DEFAULT, "input slot"),
  CW_PROP_END,
};
static void rbm_fixed(cw_node n, void *data, double dt) {
  rbm *m = data;
  const uint8_t *in = cw_rollback_input(cw_node_tree(n), m->player);
  float ax = (float)((in[0] & 1) - ((in[0] >> 1) & 1)), ay = (float)(((in[0] >> 2) & 1) - ((in[0] >> 3) & 1));
  m->vel.x = m->vel.x * 0.95f + ax * 0.5f;
  m->vel.y = m->vel.y * 0.95f + ay * 0.5f;
  if (in[0] & 16) m->vel.x += cw_rng_float(cw_tree_rng(cw_node_tree(n))) - 0.5f; /* tree randomness rolls back too */
  cw_vec2 p = cw_node2d_position(n);
  cw_node2d_set_position(n, cw_v2(p.x + m->vel.x * (float)dt * 60, p.y + m->vel.y * (float)dt * 60));
}
static cw_node_type rbm_type = { .name = "TestRBMover", .parent = "Node2D", .data_size = sizeof(rbm), .props = rbm_props,
                                 .fixed_update = rbm_fixed };
static void rb_sample(cw_rollback *rb, int player, void *out, void *user) {
  (void)user;
  uint64_t t = cw_rollback_tick(rb);
  /* a bot that changes its mind every 7 + 12 * player ticks: plenty of mispredictions */
  uint32_t h = (uint32_t)((t / (uint64_t)(7 + player * 12)) * 2654435761u + (uint32_t)player * 40503u);
  ((uint8_t *)out)[0] = (uint8_t)((h >> 13) & 31);
}
