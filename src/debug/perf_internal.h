#pragma once
#include <stdbool.h>

struct cw_visibility_stats;
void cw__perf_draw(unsigned calls, unsigned triangles);
void cw__perf_gi(int captures, int updates, int deferred);
void cw__perf_visibility(const struct cw_visibility_stats *stats);
void cw__perf_render_end(bool rendered);
