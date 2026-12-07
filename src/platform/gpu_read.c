/* Window reads and GPU waits on either backend (cartwheel/gpu.h):
 * cw_gpu_read_window, cw_gpu_read_result, cw_gpu_finish.
 *
 * A read is queued when asked for and taken at the end of the frame
 * (cw__gpu_reads_frame_end, after pixel.c composed the picture into the
 * window), so it sees everything the frame put in the window whatever drew
 * it. GL reads at once (glReadPixels, rows flipped to top-down). WebGPU
 * copies the region of the frame's texture into a mappable buffer in an
 * encoder of its own, submitted after the frame's work, and maps it: the
 * pixels arrive when the map completes (natively at the next frame's events,
 * in a cart between frames; a cart never waits). */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "internal.h"
#include "cartwheel/core.h"
#include "cartwheel/gl.h"
#include "cartwheel/gpu.h"
#include "cartwheel/pipeline.h"
#undef glBindFramebuffer /* reads the real window (0), after pixel.c's composite */
#if CW_WGPU
#include "wgpu.h"
#endif

enum { R_FREE, R_QUEUED, R_MAPPING, R_DONE, R_FAILED };
#define NREADS 8

typedef struct gpu_read {
  int state;
  uint32_t ticket;
  int x, y, w, h;
  uint8_t *px; /* top-down RGBA8, w * h * 4 */
  const cw_rt *rt; /* cw_gpu_read_rt: the target (rows bottom-up on both APIs), else the window */
#if CW_WGPU
  WGPUBuffer buf;
  uint32_t row; /* bytes per buffer row (256-aligned) */
  int texel;    /* bytes a texel in the buffer */
  WGPUTextureFormat fmt;
  bool bgra, flip;
#endif
  bool dropped; /* cw_gpu_read_drop while it was on its way: released when it lands */
} gpu_read;

static gpu_read reads[NREADS];
static uint32_t next_ticket = 1;

static gpu_read *find(uint32_t ticket) {
  if (!ticket) return NULL;
  for (int i = 0; i < NREADS; i++)
    if (reads[i].state != R_FREE && reads[i].ticket == ticket) return &reads[i];
  return NULL;
}

/* A float channel as an RGBA8 read holds it, on both APIs: clamped to 0..1, times 255, rounded to nearest even (a NaN
 * is 0). A float target is read as floats and converted with this, so GL and WebGPU give the same bytes. */
static uint8_t unorm8(float v) {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  return (uint8_t)rintf(v * 255.0f);
}
#if CW_WGPU
static float half_to_float(uint16_t h) {
  int e = (h >> 10) & 31, m = h & 1023;
  float v = e == 0 ? ldexpf((float)m, -24) : e == 31 ? (m ? NAN : INFINITY) : ldexpf((float)(m | 1024), e - 25);
  return (h & 0x8000) ? -v : v;
}
/* an unsigned float of the packed RG11B10 format: 5 exponent bits over mbits mantissa bits */
static float ufloat_to_float(uint32_t u, int mbits) {
  int e = (int)(u >> mbits) & 31, m = (int)(u & ((1u << mbits) - 1));
  return e == 0 ? ldexpf((float)m, -14 - mbits) : e == 31 ? (m ? NAN : INFINITY) : ldexpf((float)(m | 1 << mbits), e - 15 - mbits);
}
#endif

/* CW_TEST_READ_RT_RAW=1 (native test runs): a float target is read as before v0.117.4 (WebGPU copied its first 4 bytes a
 * texel, GL asked for RGBA8 bytes a float target does not give): tests/gpu-read-now.mjs's control */
static bool read_rt_raw_test(void) {
#if CW_CART
  return false;
#else
  static int v = -1;
  if (v < 0) {
    const char *e = getenv("CW_TEST_READ_RT_RAW");
    v = e && atoi(e);
  }
  return v;
#endif
}

static void release(gpu_read *r) {
#if CW_WGPU
  if (r->buf) wgpuBufferRelease(r->buf);
  r->buf = NULL;
#endif
  free(r->px);
  r->px = NULL;
  r->state = R_FREE;
  r->ticket = 0;
  r->rt = NULL;
  r->dropped = false;
}

uint32_t cw_gpu_read_window(int x, int y, int w, int h) {
  if (w <= 0 || h <= 0 || x < 0 || y < 0) return 0;
  for (int i = 0; i < NREADS; i++) {
    gpu_read *r = &reads[i];
    if (r->state != R_FREE) continue;
    r->px = malloc((size_t)w * (size_t)h * 4);
    if (!r->px) return 0;
    r->state = R_QUEUED;
    r->ticket = next_ticket++;
    if (!next_ticket) next_ticket = 1;
    r->x = x, r->y = y, r->w = w, r->h = h;
    return r->ticket;
  }
  return 0; /* eight reads already waiting: the reader is behind */
}

static void take(gpu_read *r);

uint32_t cw_gpu_read_window_now(int x, int y, int w, int h) {
  uint32_t t = cw_gpu_read_window(x, y, w, h);
  if (t) take(find(t));
  return t;
}

uint32_t cw_gpu_read_rt(const cw_rt *rt, int x, int y, int w, int h) {
  if (!rt) return 0;
  uint32_t t = cw_gpu_read_window(x, y, w, h);
  if (!t) return 0;
  gpu_read *r = find(t);
  r->rt = rt;
  take(r);
  r->rt = NULL; /* taken: the target may go now */
  return t;
}

int cw_gpu_read_result(uint32_t ticket, void *rgba) {
  gpu_read *r = find(ticket);
  if (!r) return -1;
  if (r->state == R_FAILED) {
    release(r);
    return -1;
  }
  if (r->state != R_DONE) return 0;
  if (rgba) memcpy(rgba, r->px, (size_t)r->w * (size_t)r->h * 4);
  release(r);
  return 1;
}

void cw_gpu_read_drop(uint32_t ticket) {
  gpu_read *r = find(ticket);
  if (!r) return;
  if (r->state == R_MAPPING) r->dropped = true;
  else release(r);
}

#if CW_WGPU
static void on_map(WGPUMapAsyncStatus st, WGPUStringView msg, void *u1, void *u2) {
  (void)msg;
  gpu_read *r = u1;
  uint32_t ticket = (uint32_t)(uintptr_t)u2;
  if (r->ticket != ticket || r->state != R_MAPPING) return;
  if (r->dropped) {
    if (st == WGPUMapAsyncStatus_Success) wgpuBufferUnmap(r->buf);
    release(r);
    return;
  }
  if (st != WGPUMapAsyncStatus_Success) {
    r->state = R_FAILED;
    return;
  }
  const uint8_t *p = wgpuBufferGetConstMappedRange(r->buf, 0, (size_t)r->row * (size_t)r->h);
  if (!p) {
    wgpuBufferUnmap(r->buf);
    r->state = R_FAILED;
    return;
  }
  for (int yy = 0; yy < r->h; yy++) {
    const uint8_t *s = p + (size_t)(r->flip ? r->h - 1 - yy : yy) * r->row;
    uint8_t *d = r->px + (size_t)yy * (size_t)r->w * 4;
    if (r->fmt != WGPUTextureFormat_RGBA8Unorm && r->fmt != WGPUTextureFormat_RGBA8UnormSrgb && !r->bgra)
      for (int xx = 0; xx < r->w; xx++) { /* a float or one-channel target: RGBA8 as GL reads it (missing green and blue 0, alpha 1) */
        const uint8_t *t = s + (size_t)xx * (size_t)r->texel;
        float c[4] = { 0, 0, 0, 1 };
        uint16_t hv[4];
        uint32_t pk;
        switch (r->fmt) {
        case WGPUTextureFormat_RGBA16Float: memcpy(hv, t, 8); for (int k = 0; k < 4; k++) c[k] = half_to_float(hv[k]); break;
        case WGPUTextureFormat_RG16Float: memcpy(hv, t, 4); c[0] = half_to_float(hv[0]), c[1] = half_to_float(hv[1]); break;
        case WGPUTextureFormat_R16Float: memcpy(hv, t, 2); c[0] = half_to_float(hv[0]); break;
        case WGPUTextureFormat_R32Float: memcpy(&c[0], t, 4); break;
        case WGPUTextureFormat_R8Unorm: c[0] = (float)t[0] / 255.0f; break;
        case WGPUTextureFormat_RG8Unorm: c[0] = (float)t[0] / 255.0f, c[1] = (float)t[1] / 255.0f; break;
        case WGPUTextureFormat_RG11B10Ufloat:
          memcpy(&pk, t, 4);
          c[0] = ufloat_to_float(pk & 2047, 6), c[1] = ufloat_to_float(pk >> 11 & 2047, 6), c[2] = ufloat_to_float(pk >> 22, 5);
          break;
        default: break;
        }
        for (int k = 0; k < 4; k++) d[4 * xx + k] = unorm8(c[k]);
      }
    else if (!r->bgra) memcpy(d, s, (size_t)r->w * 4);
    else
      for (int xx = 0; xx < r->w; xx++) {
        d[4 * xx + 0] = s[4 * xx + 2];
        d[4 * xx + 1] = s[4 * xx + 1];
        d[4 * xx + 2] = s[4 * xx + 0];
        d[4 * xx + 3] = s[4 * xx + 3];
      }
  }
  wgpuBufferUnmap(r->buf);
  r->state = R_DONE;
}

WGPUTexture cw__pw_texture(unsigned id); /* render/pipeline_wgpu.c: a cw_rt's texture */
void cw__pw_flush(void);                  /* render/pipeline_wgpu.c: submits the pipeline's pending commands */
/* CW_TEST_READ_RT_NO_FLUSH=1 (native test runs): a target's copy goes ahead of the pipeline's pending commands, as before
 * v0.117.4 (it read the target as the last submit left it, a frame old): tests/gpu-read-now.mjs's control */
static bool read_rt_no_flush_test(void) {
#if CW_CART
  return false;
#else
  static int v = -1;
  if (v < 0) {
    const char *e = getenv("CW_TEST_READ_RT_NO_FLUSH");
    v = e && atoi(e);
  }
  return v;
#endif
}
static void wgpu_take(gpu_read *r) {
  /* a target is read as it is now: the passes recorded into the pipeline's encoder so far (the one that drew into it,
   * say) are submitted first, so the copy's own submit comes after them in the queue (the window is read at the end of
   * the frame, after everything has been submitted) */
  if (r->rt && !read_rt_no_flush_test()) cw__pw_flush();
  WGPUTexture tex = r->rt ? cw__pw_texture(r->rt->tex) : cw__wgpu_frame_texture();
  if (!tex) {
    if (r->rt) cw_error("cw_gpu_read_rt: the target has no texture to read (a cw_rt_new target can be read)");
    r->state = R_FAILED;
    return;
  }
  int tw = (int)wgpuTextureGetWidth(tex), th = (int)wgpuTextureGetHeight(tex);
  if (r->x + r->w > tw || r->y + r->h > th) {
    cw_error("%s: %d x %d at (%d, %d) is outside the %d x %d %s", r->rt ? "cw_gpu_read_rt" : "cw_gpu_read_window", r->w, r->h, r->x,
             r->y, tw, th, r->rt ? "target" : "window");
    r->state = R_FAILED;
    return;
  }
  /* a target keeps its rows bottom-up (GL's order): read the rows under the region, flipped */
  r->flip = r->rt != NULL;
  uint32_t oy = (uint32_t)(r->flip ? th - r->y - r->h : r->y);
  WGPUTextureFormat f = wgpuTextureGetFormat(tex);
  r->bgra = f == WGPUTextureFormat_BGRA8Unorm || f == WGPUTextureFormat_BGRA8UnormSrgb;
  r->fmt = f;
  switch (f) {
  case WGPUTextureFormat_RGBA16Float: r->texel = 8; break;
  case WGPUTextureFormat_R16Float: case WGPUTextureFormat_RG8Unorm: r->texel = 2; break;
  case WGPUTextureFormat_R8Unorm: r->texel = 1; break;
  case WGPUTextureFormat_RGBA8Unorm: case WGPUTextureFormat_RGBA8UnormSrgb: case WGPUTextureFormat_BGRA8Unorm: case WGPUTextureFormat_BGRA8UnormSrgb:
  case WGPUTextureFormat_RG16Float: case WGPUTextureFormat_R32Float: case WGPUTextureFormat_RG11B10Ufloat: r->texel = 4; break;
  default:
    cw_error("%s: a target of WebGPU format %d cannot be read", r->rt ? "cw_gpu_read_rt" : "cw_gpu_read_window", (int)f);
    r->state = R_FAILED;
    return;
  }
  if (read_rt_raw_test()) r->texel = 4, r->fmt = WGPUTextureFormat_RGBA8Unorm;
  r->row = ((uint32_t)r->w * (uint32_t)r->texel + 255) & ~255u;
  WGPUDevice dev = cw__wgpu_device();
  r->buf = wgpuDeviceCreateBuffer(dev, &(WGPUBufferDescriptor){ .label = CW_WGPU_SV("cw_gpu_read_window"),
                                                              .usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst,
                                                              .size = (uint64_t)r->row * (uint64_t)r->h });
  WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(dev, NULL);
  WGPUTexelCopyTextureInfo src = { .texture = tex,
                                   .origin = { (uint32_t)r->x, oy, 0 },
                                   .aspect = WGPUTextureAspect_All };
  WGPUTexelCopyBufferInfo dst = { .buffer = r->buf,
                                  .layout = { .bytesPerRow = r->row, .rowsPerImage = (uint32_t)r->h } };
  WGPUExtent3D ext = { (uint32_t)r->w, (uint32_t)r->h, 1 };
  wgpuCommandEncoderCopyTextureToBuffer(enc, &src, &dst, &ext);
  WGPUCommandBuffer cb = wgpuCommandEncoderFinish(enc, NULL);
  wgpuQueueSubmit(cw__wgpu_queue(), 1, &cb);
  wgpuCommandBufferRelease(cb);
  wgpuCommandEncoderRelease(enc);
  r->state = R_MAPPING;
  WGPUBufferMapCallbackInfo ci = {
#if CW_CART
    .mode = WGPUCallbackMode_AllowSpontaneous,
#else
    .mode = WGPUCallbackMode_AllowProcessEvents,
#endif
    .callback = on_map, .userdata1 = r, .userdata2 = (void *)(uintptr_t)r->ticket };
  wgpuBufferMapAsync(r->buf, WGPUMapMode_Read, 0, (size_t)r->row * (size_t)r->h, ci);
}
#endif

static void gl_take(gpu_read *r) {
  int ww, wh;
  if (r->rt) ww = r->rt->w, wh = r->rt->h;
  else cw_drawable_size(&ww, &wh);
  if (r->x + r->w > ww || r->y + r->h > wh) {
    cw_error("%s: %d x %d at (%d, %d) is outside the %d x %d %s", r->rt ? "cw_gpu_read_rt" : "cw_gpu_read_window", r->w, r->h, r->x, r->y,
             ww, wh, r->rt ? "target" : "window");
    r->state = R_FAILED;
    return;
  }
  uint8_t *tmp = malloc((size_t)r->w * (size_t)r->h * 4);
  if (!tmp) {
    r->state = R_FAILED;
    return;
  }
  glBindFramebuffer(GL_FRAMEBUFFER, r->rt ? r->rt->fbo : 0);
  glPixelStorei(GL_PACK_ALIGNMENT, 1);
  /* a float target reads only as floats (GL ES: RGBA / UNSIGNED_BYTE is for normalized ones): converted as WebGPU's are */
  bool fl = r->rt && r->rt->format != CW_RT_RGBA8 && r->rt->format != CW_RT_R8 && (int)r->rt->format != (int)CW_RT_FORMAT_COUNT + 1 /* (the engine's RG8) */ &&
            !read_rt_raw_test();
  if (fl) {
    float *ft = malloc((size_t)r->w * (size_t)r->h * 16);
    if (!ft) {
      free(tmp);
      r->state = R_FAILED;
      return;
    }
    glReadPixels(r->x, wh - r->y - r->h, r->w, r->h, GL_RGBA, GL_FLOAT, ft);
    for (size_t i = 0; i < (size_t)r->w * (size_t)r->h * 4; i++) tmp[i] = unorm8(ft[i]);
    free(ft);
  } else glReadPixels(r->x, wh - r->y - r->h, r->w, r->h, GL_RGBA, GL_UNSIGNED_BYTE, tmp); /* GL rows are bottom-up */
  if (r->rt) glBindFramebuffer(GL_FRAMEBUFFER, 0);
  size_t row = (size_t)r->w * 4;
  for (int yy = 0; yy < r->h; yy++) memcpy(r->px + (size_t)yy * row, tmp + (size_t)(r->h - 1 - yy) * row, row);
  free(tmp);
  r->state = R_DONE;
}

static void take(gpu_read *r) {
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
    wgpu_take(r);
    return;
  }
#endif
  gl_take(r);
}

void cw__gpu_reads_frame_end(void) {
  for (int i = 0; i < NREADS; i++)
    if (reads[i].state == R_QUEUED) take(&reads[i]);
}

void cw__wgpu_process_events(void); /* gpu.c */
int cw_gpu_read_wait(uint32_t ticket, void *rgba) {
  gpu_read *r = find(ticket);
  if (!r) return -1;
#if CW_WGPU && !CW_CART
  /* natively the GPU may be waited for: deliver the map (10 s at most) */
  for (int i = 0; i < 10000 && r->state == R_MAPPING; i++) {
    cw__wgpu_process_events();
    if (r->state == R_MAPPING) SDL_Delay(1);
  }
#endif
  return cw_gpu_read_result(ticket, rgba);
}

bool cw_gpu_finish(void) {
#if CW_WGPU
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
#if CW_CART
    return false; /* a cart never waits for the GPU */
#else
    cw__wgpu_wait_idle();
    return true;
#endif
  }
#endif
  uint8_t px[4];
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, px); /* waits for everything before it */
  return true;
}
