#ifndef CW_GL_CACHE_H
#define CW_GL_CACHE_H
#include "three.h"
#include "cartwheel/debug.h"

void cw__gl_cache_renderer(t3_renderer *renderer);
const t3_gl_program_cache *cw__gl_cache_pass(void);
void cw__gl_cache_debug(void);
void cw__gl_cache_report(cw_reply *reply);
#endif
