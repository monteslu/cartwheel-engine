/* The scene's upscale into the output (the Resolution setting, cartwheel/quality.h): which filter, and FSR 1's
 * passes (pipeline_fsr1.c). src/platform/pixel.c calls them when the scene renders at a share of the output. */
#ifndef CW_RENDER_FSR1_INTERNAL_H
#define CW_RENDER_FSR1_INTERNAL_H

#include <stdbool.h>

/* Spatial filters used by pixel.c when the pipeline has not resolved at output size. */
typedef enum {
  CW_UPSCALE_BICUBIC, /* Catmull-Rom, pixel.c's own */
  CW_UPSCALE_FSR1,    /* EASU then RCAS (pipeline_fsr1.c) */
  CW_UPSCALE_COUNT
} cw_upscaler;

/* what a test may ask to see (quality fsr_stage): the full chain, EASU alone, or the scene's own pixels copied
 * 1:1 into the output's top-left corner (the input a CPU reference starts from) */
enum { CW_FSR1_STAGE_FULL, CW_FSR1_STAGE_EASU, CW_FSR1_STAGE_INPUT };

typedef struct {
  float sharpness; /* RCAS, in stops: 0 the most, 2 a quarter of it */
  bool denoise;    /* RCAS eases off where the neighbourhood is noise */
  int stage;       /* CW_FSR1_STAGE_* */
} cw_fsr1_params;

/* quality.c: the upscaler drawn now (FSR 1 only when the Resolution setting scales the scene, never on a game's own
 * cw_quality_scene_scale look), and FSR 1's parameters */
cw_upscaler cw__quality_upscaler(void);
const cw_fsr1_params *cw__quality_fsr1(void);
/* src_tex (GL texture, the scene) up to w x h into framebuffer dst_fbo at (x, y_gl); false: not drawn (the caller
 * falls back to its own filter) */
bool cw__fsr1_gl(unsigned src_tex, unsigned dst_fbo, int x, int y_gl, int w, int h, const cw_fsr1_params *p);
void cw__fsr1_gl_shutdown(void);
/* WebGPU: texture views (WGPUTextureView), (x, y) top-left */
bool cw__fsr1_wgpu(void *src_view, void *dst_view, int x, int y, int w, int h, const cw_fsr1_params *p);
void cw__fsr1_wgpu_shutdown(void);

#endif
