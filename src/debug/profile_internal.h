#pragma once

/* The frame records when the controller consumed a timing result. GPU
 * readback may lag and the producing frame is not inferred from this ID. */
typedef struct {
  float sample_ms, budget_ms, prior_ms, estimate_ms, scale, next_scale;
  int samples, over, under;
} cw_resolution_sample;

void cw__profile_resolution(cw_resolution_sample sample);
