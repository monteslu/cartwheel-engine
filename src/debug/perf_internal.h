#pragma once
#include <stdbool.h>

struct cw_visibility_stats;
struct cw_lighting_stats;
void cw__perf_lighting(const struct cw_lighting_stats *stats);
void cw__perf_targets(double bytes, double excess, double reclaimed);
void cw__perf_draw(unsigned calls, unsigned triangles);
void cw__perf_gi(int captures, int updates, int deferred);
void cw__perf_visibility(const struct cw_visibility_stats *stats);
void cw__perf_render_end(bool rendered);
