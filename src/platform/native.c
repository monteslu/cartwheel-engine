/* Native loop owner: main(), the frame loop, SDL audio, asset files.
 *
 * Test hooks (environment):
 *   CW_FRAMES=N        run exactly N frames on a fixed 1/60 s clock (CW_FRAME_HZ), then exit
 *                      (the same virtual clock a deterministic cart run uses)
 *   CW_SIMULATE=1      fixed-clock CPU simulation only, without a window, render callback or presentation
 *   CW_PLAYER_TIMING=1 with CW_FRAMES: not a deterministic run (cw_is_deterministic_run false):
 *                      loads finish when their decode is done, under the millisecond budget, as
 *                      in a player's game, so frame times measure what a player gets
 *   CW_SCREENSHOT=f    with CW_FRAMES: write the last frame to f (PNG)
 *   CW_CAPTURE_AT=3,9  also write PNGs, state and command replies at selected earlier frames
 *   CW_FRAME_DUMP=f    with CW_FRAMES: append every frame from CW_FRAME_DUMP_FROM (default 1) to f,
 *                      box-filtered down by CW_FRAME_DUMP_SCALE (default 8; averaged in linear light,
 *                      stored as sRGB bytes): a 16-byte header ("CWFD", u32 width, u32 height, u32 0,
 *                      little-endian), then width * height * 3 bytes (RGB, top row first) per frame.
 *                      What tools/flash-check.mjs reads (tools/lib/flash.mjs)
 *   CW_EVENT_STREAM=f with CW_EVENT_TRACE, stream intervening decisions as JSON lines
 *   CW_EVENT_TRACE=f   supplement why recent 64 with the first 4096 decisions on longer histories
 *   CW_TRACE_RENDER=1 include perf render in each CW_STATE_TRACE record alongside gameplay state
 *   CW_DEBUG_DUMP=f    write the debug fields as JSON at the end of a CW_FRAMES run,
 *                      or when the game quits (cw_quit)
 *   CW_DEBUG_CMDS="a;b" with CW_FRAMES only: after the last frame, run each debug
 *                      command and print one JSON reply per line (before CW_DEBUG_DUMP)
 *   CW_ASSETS=dir      asset root for loose files (default ./assets)
 *   CW_PAK=file        asset pack (default <executable>.cwpak when present)
 *   CW_SEED=n          the seed cw_host_seed() reports (default 0)
 *   CW_REMOTE=fd:N | tcp:HOST:PORT   serve the debug channel on a socket (what
 *                      cartwheel/remote.h launches games with); turns the
 *                      channel on even without .debug; EOF on it quits
 *   CW_START_PAUSED=1  the debugger's pause after frame 1 (cartwheel/debug.h) */
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "internal.h"
#include "cartwheel/jobs.h"
#include "cartwheel/profile.h"
#include "cartwheel/plugin.h"
#include "cartwheel/gl.h"
#include "cartwheel/core.h"
#include "debug/channel_internal.h"
#include "remote/internal.h"
#include "cartwheel/vfs.h"
#include "cartwheel/resource.h" /* cw_decompress_block */
#include "resource/cwpak.h"

#if !defined(_WIN32)
#include <dirent.h>
#include <sys/stat.h>
#endif

#if defined(__linux__)
#include <unistd.h>
#if !defined(__ANDROID__)
#include <sys/prctl.h>
#include <sys/wait.h>
#include <errno.h>
#include <signal.h>
#endif
#elif defined(__APPLE__)
#include <mach-o/dyld.h>
#elif defined(_WIN32)
#include <windows.h>
#endif
#if defined(__ANDROID__)
#include <android/log.h>
#endif

/* stb_image's inflate (compiled into three.c) */
int stbi_zlib_decode_noheader_buffer(char *obuffer, int olen, const char *ibuffer, int ilen);

#include "stb_image_write.h" /* compiled once, in src/debug/png.c */

static void gl_frame_latency(void); /* GL frames in flight, after a swap (below) */

void cw__profile_thread_name(const char *name); /* debug/profile.c */
static void audio_cb(void *user, Uint8 *stream, int len) {
  (void)user;
  cw__profile_thread_name("audio");
  cw_platform *p = &cw__plat;
  int frames = len / (int)(2 * sizeof(float));
  if (p->audio_fill) p->audio_fill(p->audio_user, (float *)stream, frames);
  else memset(stream, 0, (size_t)len);
}

bool cw_audio_open(int rate, cw_audio_fill_fn fill, void *user) {
  cw_platform *p = &cw__plat;
  if (p->simulation) return false; /* no playback device */
  SDL_AudioSpec want = { 0 }, have;
  want.freq = rate;
  want.format = AUDIO_F32SYS;
  want.channels = 2;
  want.samples = 512;
  want.callback = audio_cb;
  if (p->audio_dev) { /* open: swap the callback under the device lock */
    SDL_LockAudioDevice(p->audio_dev);
    p->audio_fill = fill;
    p->audio_user = user;
    SDL_UnlockAudioDevice(p->audio_dev);
    return true;
  }
  p->audio_fill = fill; /* not open: no callback thread can be reading these */
  p->audio_user = user;
  p->audio_dev = SDL_OpenAudioDevice(NULL, 0, &want, &have, 0);
  if (!p->audio_dev) {
    cw_warn("no audio device (%s): running silent", SDL_GetError());
    p->audio_rate = rate;
    return false;
  }
  p->audio_rate = have.freq;
  SDL_PauseAudioDevice(p->audio_dev, 0);
  return true;
}
int cw_audio_rate(void) { return cw__plat.audio_rate; }
void cw_audio_close(void) {
  if (cw__plat.audio_dev) SDL_CloseAudioDevice(cw__plat.audio_dev);
  cw__plat.audio_dev = 0;
  cw__plat.audio_fill = NULL; /* as the cart platform: a later open starts with no stale callback */
  cw__plat.audio_user = NULL;
}

/* ── assets: a .cwpak when there is one, else loose files ───────────
 * The pack is CW_PAK, else <executable>.cwpak beside the binary (cwpack
 * writes it there for apps built with cw_add_app(... PACK manifest)). A
 * path the pack does not hold falls back to <asset root>/<path>, so a dev
 * build can override single files. The pack stays open; reads take a mutex
 * (assets may be read from job threads). Files open through SDL_RWops, so on
 * Android a relative path reads the APK's assets/ (where an export puts the
 * pack as game.cwpak). */
static char asset_root[1024] = "assets";
static char exe_path[1024];

typedef struct {
  SDL_RWops *f;
  cwpak_entry *index;
  char *strings;
  uint32_t count;
  char path[1024];
  SDL_mutex *lock;
  bool tried;
} cw_pak;
static cw_pak pak;

/* the running executable's path (for the default <exe>.cwpak) */
static void find_exe(const char *argv0) {
#if defined(__ANDROID__)
  (void)argv0;
  snprintf(exe_path, sizeof exe_path, "game"); /* the APK's assets/game.cwpak */
  return;
#elif defined(__linux__)
  ssize_t n = readlink("/proc/self/exe", exe_path, sizeof exe_path - 1);
  if (n > 0) { exe_path[n] = 0; return; }
#elif defined(__APPLE__)
  uint32_t cap = sizeof exe_path;
  if (_NSGetExecutablePath(exe_path, &cap) == 0) return;
#elif defined(_WIN32)
  DWORD n = GetModuleFileNameA(NULL, exe_path, sizeof exe_path);
  if (n > 0 && n < sizeof exe_path) {
    /* <name>.exe -> <name>, so the pack is <name>.cwpak on every OS */
    if (n > 4 && !_stricmp(exe_path + n - 4, ".exe")) exe_path[n - 4] = 0;
    return;
  }
#endif
  snprintf(exe_path, sizeof exe_path, "%s", argv0 ? argv0 : "");
}

static void pak_close(void) {
  if (pak.f) SDL_RWclose(pak.f);
  free(pak.index);
  free(pak.strings);
  pak.f = NULL;
  pak.index = NULL;
  pak.strings = NULL;
  pak.count = 0;
}

static bool rw_at(SDL_RWops *f, uint64_t off, void *dst, size_t n) {
  return SDL_RWseek(f, (Sint64)off, RW_SEEK_SET) == (Sint64)off && SDL_RWread(f, dst, 1, n) == n;
}

static bool pak_open(const char *path) {
  SDL_RWops *f = SDL_RWFromFile(path, "rb");
  if (!f) return false;
  cwpak_header h;
  if (!rw_at(f, 0, &h, sizeof h) || memcmp(h.magic, CWPAK_MAGIC, 8) || h.version < CWPAK_VERSION_MIN ||
      h.version > CWPAK_VERSION) {
    cw_error("%s is not a cwpak v%u..%u: rebuild it with cwpack", path, CWPAK_VERSION_MIN, CWPAK_VERSION);
    SDL_RWclose(f);
    return false;
  }
  pak.index = malloc((size_t)h.count * sizeof *pak.index + 1);
  pak.strings = malloc((size_t)h.strings_size + 1);
  if (!rw_at(f, h.index_offset, pak.index, (size_t)h.count * sizeof *pak.index) ||
      !rw_at(f, h.strings_offset, pak.strings, (size_t)h.strings_size)) {
    cw_error("%s: truncated pack (index or strings unreadable): rebuild it with cwpack", path);
    SDL_RWclose(f);
    free(pak.index);
    free(pak.strings);
    pak.index = NULL;
    pak.strings = NULL;
    return false;
  }
  pak.f = f;
  pak.count = h.count;
  snprintf(pak.path, sizeof pak.path, "%s", path);
  cw_log(CW_LOG_DEBUG, "assets: %s (%u entries)", path, h.count);
  return true;
}

static void pak_mount(void) {
  if (pak.tried) return;
  pak.tried = true;
  if (!pak.lock) pak.lock = SDL_CreateMutex();
  const char *env = getenv("CW_PAK");
  if (env && *env) {
    if (!pak_open(env)) cw_error("CW_PAK=%s: cannot open it; reading loose files from %s", env, asset_root);
    return;
  }
  char p[1100];
  snprintf(p, sizeof p, "%s.cwpak", exe_path);
  if (pak_open(p)) return;
#if defined(__APPLE__)
  /* an app bundle keeps it in Contents/Resources (iOS: the bundle root),
   * which is what SDL_GetBasePath answers inside a bundle */
  char *base = SDL_GetBasePath();
  const char *name = strrchr(exe_path, '/');
  if (base && name) {
    snprintf(p, sizeof p, "%s%s.cwpak", base, name + 1);
    pak_open(p);
  }
  SDL_free(base);
#endif
}

void cw_asset_remount(void) {
  if (pak.lock) SDL_LockMutex(pak.lock);
  pak_close();
  pak.tried = false;
  pak_mount();
  if (pak.lock) SDL_UnlockMutex(pak.lock);
}

bool cw_asset_set_root(const char *dir) {
  if (!dir || !*dir) return false;
  if (pak.lock) SDL_LockMutex(pak.lock);
  snprintf(asset_root, sizeof asset_root, "%s", dir);
  if (pak.lock) SDL_UnlockMutex(pak.lock);
  cw_vfs_rescan(); /* the asset layer's listing changed */
  return true;
}

const char *cw_asset_pack_path(void) {
  pak_mount();
  return pak.f ? pak.path : NULL;
}

static const cwpak_entry *pak_find(const char *path) {
  uint32_t lo = 0, hi = pak.count;
  size_t n = strlen(path);
  while (lo < hi) {
    uint32_t mid = (lo + hi) / 2;
    const cwpak_entry *e = &pak.index[mid];
    size_t m = e->path_len < n ? e->path_len : n;
    int c = memcmp(pak.strings + e->path_offset, path, m);
    if (!c) c = e->path_len < n ? -1 : e->path_len > n ? 1 : 0;
    if (!c) return e;
    if (c < 0) lo = mid + 1;
    else hi = mid;
  }
  return NULL;
}

/* -2 when not in the pack (or no pack); -1 on a read or decode error; else
 * bytes copied (min(raw, cap)). The lock covers the index lookup and the
 * file read only: decompression runs outside it, so resource jobs reading
 * several entries at once decompress in parallel. */
static long pak_read(const char *path, void *dst, size_t cap, long *size_only) {
  pak_mount();
  if (!pak.f) return -2;
  SDL_LockMutex(pak.lock);
  const cwpak_entry *e = pak.f ? pak_find(path) : NULL;
  if (!e) { SDL_UnlockMutex(pak.lock); return -2; }
  cwpak_entry ent = *e;
  if (size_only) { *size_only = (long)ent.raw_size; SDL_UnlockMutex(pak.lock); return 0; }
  if (!(ent.flags & (CWPAK_DEFLATE | CWPAK_ZSTD | CWPAK_LZ4))) {
    size_t n = ent.size < cap ? (size_t)ent.size : cap;
    long r = rw_at(pak.f, ent.offset, dst, n) ? (long)n : -1;
    SDL_UnlockMutex(pak.lock);
    return r;
  }
  char *z = malloc((size_t)ent.size + 1);
  bool ok = z && rw_at(pak.f, ent.offset, z, (size_t)ent.size);
  SDL_UnlockMutex(pak.lock);
  long r = -1;
  if (ok) {
    /* straight into dst when it holds the whole entry, else through a copy */
    char *out = cap >= ent.raw_size ? dst : malloc((size_t)ent.raw_size + 1);
    bool dec = false;
    if (!out) dec = false;
    else if (ent.flags & CWPAK_DEFLATE)
      dec = stbi_zlib_decode_noheader_buffer(out, (int)ent.raw_size, z, (int)ent.size) == (int)ent.raw_size;
    else
      dec = cw_decompress_block(ent.flags & CWPAK_ZSTD ? CW_COMPRESS_ZSTD : CW_COMPRESS_LZ4, z, (size_t)ent.size, out,
                                (size_t)ent.raw_size);
    if (dec) {
      r = (long)(cap < ent.raw_size ? cap : ent.raw_size);
      if (out != dst) memcpy(dst, out, (size_t)r);
    }
    if (out != dst) free(out);
  }
  free(z);
  if (r < 0) cw_error("%s: entry %s does not decompress: the pack is corrupt, rebuild it", pak.path, path);
  return r;
}

static SDL_RWops *open_asset(const char *path) {
  char full[2048];
  if (!path || strstr(path, "..")) return NULL; /* same rule a cart bundle enforces */
  snprintf(full, sizeof full, "%s/%s", asset_root, path);
  return SDL_RWFromFile(full, "rb");
}
long cw_asset_size(const char *path) {
  if (!path || strstr(path, "..")) return -1;
  long sz;
  if (pak_read(path, NULL, 0, &sz) == 0) return sz;
  SDL_RWops *f = open_asset(path);
  if (!f) return -1;
  long n = (long)SDL_RWsize(f);
  SDL_RWclose(f);
  return n;
}
long cw_asset_read(const char *path, void *dst, size_t cap) {
  if (!path || strstr(path, "..")) return -1;
  long r = pak_read(path, dst, cap, NULL);
  if (r != -2) return r;
  SDL_RWops *f = open_asset(path);
  if (!f) return -1;
  long n = (long)SDL_RWread(f, dst, 1, cap);
  SDL_RWclose(f);
  return n;
}

/* Every asset path (pack entries, then the loose files under the asset
 * root), for cw_vfs_list_dir. Dotfiles and dot-directories are skipped, as
 * wasmcart-pack skips them in a cart bundle. */
static void list_loose(char *rel, size_t rl, int depth, void (*cb)(const char *, int64_t, void *), void *user, int *count) {
  if (depth > 16 || *count > 50000) return;
  char full[2048];
  snprintf(full, sizeof full, "%s%s%s", asset_root, rl ? "/" : "", rel);
#if defined(_WIN32)
  (void)cb, (void)user;
#else
  DIR *d = opendir(full);
  if (!d) return;
  struct dirent *e;
  while ((e = readdir(d))) {
    if (e->d_name[0] == '.') continue;
    size_t nl = strlen(e->d_name);
    if (rl + nl + 2 >= 1024) continue;
    if (rl) rel[rl] = '/';
    memcpy(rel + rl + (rl ? 1 : 0), e->d_name, nl + 1);
    size_t sub = rl + (rl ? 1 : 0) + nl;
    snprintf(full, sizeof full, "%s/%s", asset_root, rel);
    struct stat st;
    if (!stat(full, &st)) {
      if (S_ISDIR(st.st_mode)) list_loose(rel, sub, depth + 1, cb, user, count);
      else if (S_ISREG(st.st_mode)) { cb(rel, (int64_t)st.st_size, user); (*count)++; }
    }
    rel[rl] = 0;
  }
  closedir(d);
#endif
}
int cw__asset_list_all(void (*cb)(const char *path, int64_t size, void *user), void *user);
int cw__asset_list_all(void (*cb)(const char *path, int64_t size, void *user), void *user) {
  pak_mount();
  int count = 0;
  if (pak.f) {
    SDL_LockMutex(pak.lock);
    char p[1024];
    for (uint32_t i = 0; i < pak.count; i++) {
      const cwpak_entry *e = &pak.index[i];
      if (e->path_len >= sizeof p) continue;
      memcpy(p, pak.strings + e->path_offset, e->path_len);
      p[e->path_len] = 0;
      if (!strchr(p, '#')) { cb(p, (int64_t)e->raw_size, user); count++; }
    }
    SDL_UnlockMutex(pak.lock);
  }
  char rel[1024] = "";
  list_loose(rel, 0, 0, cb, user, &count);
  return count;
}

void cw_debug_mark(uint32_t id) { cw_log(CW_LOG_DEBUG, "mark %u at frame %llu", id, (unsigned long long)cw__plat.frame); }

/* A failed load can still yield a complete trace of an empty scene.
 * Publish the first diagnostic before a timeline returns any affected row. */
static bool strict_simulation;
static int simulation_error;
static char simulation_message[1024];

void cw__platform_log(cw_log_level level, const char *msg) {
  int expected = 0;
  if (level == CW_LOG_ERROR && strict_simulation &&
      __atomic_compare_exchange_n(&simulation_error, &expected, 1, false, __ATOMIC_RELAXED, __ATOMIC_RELAXED)) {
    snprintf(simulation_message, sizeof simulation_message, "%s", msg);
    __atomic_store_n(&simulation_error, 2, __ATOMIC_RELEASE);
  }
  static const char *names[] = { "debug", "info", "warn", "error" };
  if (level == CW_LOG_DEBUG && !getenv("CW_DEBUG")) return;
#if defined(__ANDROID__) /* logcat, tag "cartwheel" */
  static const int prio[] = { ANDROID_LOG_DEBUG, ANDROID_LOG_INFO, ANDROID_LOG_WARN, ANDROID_LOG_ERROR };
  __android_log_print(prio[level], "cartwheel", "[%s] %s", names[level], msg);
#else
  fprintf(stderr, "[%s] %s\n", names[level], msg);
#endif
}

static void write_screenshot(const char *path) {
  int w, h;
  if (cw_gpu_backend() == CW_GPU_WEBGPU) { /* the frame texture, read back (top-down) */
    unsigned char *px = NULL;
    if (!cw__wgpu_readback(&px, &w, &h)) { cw_error("screenshot: WebGPU readback failed; %s not written", path); return; }
    stbi_flip_vertically_on_write(0);
    if (!stbi_write_png(path, w, h, 4, px, w * 4)) cw_error("screenshot: could not write %s", path);
    free(px);
    return;
  }
  cw_drawable_size(&w, &h);
  unsigned char *px = malloc((size_t)w * h * 4);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, 0);
  glPixelStorei(GL_PACK_ALIGNMENT, 1);
  glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px);
  stbi_flip_vertically_on_write(1);
  if (!stbi_write_png(path, w, h, 4, px, w * 4)) cw_error("screenshot: could not write %s", path);
  free(px);
}

static bool write_replies(FILE *out) {
  const char *cmds = getenv("CW_DEBUG_CMDS");
  if (!cmds) return true;
  char *all = strdup(cmds), *save = NULL;
  if (!all) return false;
  for (char *c = strtok_r(all, ";", &save); c; c = strtok_r(NULL, ";", &save)) {
    char *rep = cw_debug_run(c);
    fprintf(out, "%s\n", rep);
    cw_free(rep);
  }
  free(all);
  return fflush(out) == 0;
}

/* Save the mesh index and pass data while this frame still owns them.
 * The host moves these siblings into each selected frame's directory. */
static bool capture_sample(long frame) {
  const char *shot = getenv("CW_SCREENSHOT");
  size_t cap = strlen(shot) + 64;
  char *path = malloc(cap);
  if (!path) return false;
  snprintf(path, cap, "%s.%ld.passes.jsonl", shot, frame);
  FILE *out = fopen(path, "w");
  bool ok = out && write_replies(out);
  if (out && fclose(out)) ok = false;
  if (ok) {
    snprintf(path, cap, "%s.%ld.json", shot, frame);
    cw_debug_dump_json(path);
    snprintf(path, cap, "%s.%ld.png", shot, frame);
    write_screenshot(path);
  }
  free(path);
  return ok;
}

/* CW_FRAME_DUMP: every frame from CW_FRAME_DUMP_FROM on, box-filtered down, appended raw (see the header) */
static FILE *dump_file;
static int dump_w, dump_h;
static float dump_lin[256];
static void dump_frame(const char *path, int scale) {
  int w, h;
  unsigned char *px = NULL;
  bool top_down = true;
  if (cw_gpu_backend() == CW_GPU_WEBGPU) {
    if (!cw__wgpu_readback(&px, &w, &h)) { cw_error("frame dump: WebGPU readback failed"); return; }
  } else {
    cw_drawable_size(&w, &h);
    px = malloc((size_t)w * h * 4);
    glBindFramebuffer(GL_READ_FRAMEBUFFER, 0);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px);
    top_down = false;
  }
  if (scale < 1) scale = 1;
  int ow = w / scale, oh = h / scale;
  if (!dump_file) {
    dump_file = fopen(path, "wb");
    if (!dump_file) { cw_error("frame dump: cannot open %s", path); free(px); return; }
    for (int i = 0; i < 256; i++) {
      float c = i / 255.0f;
      dump_lin[i] = c <= 0.04045f ? c / 12.92f : powf((c + 0.055f) / 1.055f, 2.4f);
    }
    dump_w = ow, dump_h = oh;
    uint32_t head[4] = { 0x44465743u /* "CWFD" */, (uint32_t)ow, (uint32_t)oh, 0 };
    fwrite(head, 4, 4, dump_file);
  }
  if (ow != dump_w || oh != dump_h) { cw_error("frame dump: the frame size changed (%dx%d)", w, h); free(px); return; }
  unsigned char *row = malloc((size_t)ow * 3);
  for (int oy = 0; oy < oh; oy++) {
    for (int ox = 0; ox < ow; ox++) {
      float acc[3] = { 0, 0, 0 };
      for (int y = 0; y < scale; y++) {
        int sy = oy * scale + y;
        const unsigned char *src = px + ((size_t)(top_down ? sy : h - 1 - sy) * w + (size_t)ox * scale) * 4;
        for (int x = 0; x < scale; x++, src += 4)
          for (int c = 0; c < 3; c++) acc[c] += dump_lin[src[c]];
      }
      for (int c = 0; c < 3; c++) {
        float v = acc[c] / (float)(scale * scale);
        v = v <= 0.0031308f ? v * 12.92f : 1.055f * powf(v, 1 / 2.4f) - 0.055f;
        int b = (int)lroundf(v * 255.0f);
        row[ox * 3 + c] = (unsigned char)(b < 0 ? 0 : b > 255 ? 255 : b);
      }
    }
    fwrite(row, 1, (size_t)ow * 3, dump_file);
  }
  free(row);
  free(px);
}

/* Called once per frame before the frame runs (the hot-reload host checks
 * for new code here). */
void (*cw__native_frame_hook)(void);

void cw__programs_register(void); /* src/render/programs.c */
/* ── save data (cw_app_desc.save) ───────────────────────────────────── */

static char save_path[1024];

static const char *save_file(void) {
  if (save_path[0]) return save_path;
  const char *env = getenv("CW_SAVE_FILE");
  if (env && env[0]) {
    snprintf(save_path, sizeof save_path, "%s", env);
    return save_path;
  }
  char *dir = SDL_GetPrefPath("cartwheel", cw__plat.app.title ? cw__plat.app.title : "app");
  if (!dir) return NULL;
  snprintf(save_path, sizeof save_path, "%ssave.dat", dir);
  SDL_free(dir);
  return save_path;
}

/* CW_START_CMDS="cmd1;cmd2": debug-channel requests a test host posts at load
 * (run-cart --start-cmds): request i runs at the start of frame i + 2, where
 * a cart host's mailbox delivers it (the host runs frame 1 on load). A
 * request written "@N cmd" runs at the start of frame N instead (N >= 2): a
 * test that changes something mid-run (a graphics preset) */
static char *start_all, *start_list[32];
static uint64_t start_at[32];
static int start_n;
static void start_cmds_load(void) {
  const char *env = getenv("CW_START_CMDS");
  if (!env || !*env) return;
  start_all = strdup(env);
  char *save = NULL;
  for (char *c = strtok_r(start_all, ";", &save); c && start_n < 32; c = strtok_r(NULL, ";", &save)) {
    uint64_t at = (uint64_t)start_n + 1;
    if (c[0] == '@') {
      char *end;
      at = strtoull(c + 1, &end, 10) - 1;
      while (*end == ' ') end++;
      c = end;
    }
    start_at[start_n] = at;
    start_list[start_n++] = c;
  }
}
static void start_cmd(uint64_t frame) {
  for (int i = 0; i < start_n; i++) {
    if (start_at[i] != frame) continue;
    char *rep = cw_debug_run(start_list[i]);
    fprintf(stderr, "start cmd: %s -> %s\n", start_list[i], rep);
    cw_free(rep);
  }
}

#if defined(__linux__) && !defined(__ANDROID__)
/* The controller keeps one request in flight. A parent waits without
 * touching the command pipe while its child runs. Process-private memory
 * (including game globals and allocator state) is copied only on write.
 * External effects such as file writes cannot be rolled back. */
void cw__input_script_reload(void);

static bool single_thread(void) {
  DIR *d = opendir("/proc/self/task");
  if (!d) return false;
  int n = 0;
  struct dirent *e;
  while ((e = readdir(d))) if (e->d_name[0] != '.') n++;
  closedir(d);
  return n == 1;
}

static void timeline_wait(FILE *reply, cw_platform *p, const char *request) {
  static unsigned depth;
  static uint64_t until;
  for (;;) {
    char *state = p->frame ? cw_debug_run(request) : NULL;
    if (__atomic_load_n(&simulation_error, __ATOMIC_ACQUIRE) == 2) {
      char *message = cw__json_escape(simulation_message);
      fprintf(reply, "{\"frame\":%llu,\"runtimeError\":%s}\n", (unsigned long long)p->frame, message);
      fflush(reply);
      _exit(1);
    }
    fprintf(reply, "{\"frame\":%llu,\"tick\":%llu,\"depth\":%u,\"state\":%s%s}\n",
            (unsigned long long)p->frame, (unsigned long long)p->tick, depth, state ? state : "{}", p->quit ? ",\"quit\":true" : "");
    if (state) cw_free(state);
    if (!p->quit && p->frame < until) return;
    if (fflush(reply)) _exit(1);
    char line[128];
    if (!fgets(line, sizeof line, stdin)) _exit(0);
    if (!strcmp(line, "pop\n") && depth) _exit(42);
    unsigned long long target;
    /* Keep the root available for rewind. The active child can move
     * forward without another fork or touching its sleeping parent. */
    if (depth && !p->quit && sscanf(line, "advance %llu", &target) == 1 && target > p->frame) {
      cw__input_script_reload();
      until = target;
      return;
    }
    if (p->quit || sscanf(line, "push %llu", &target) != 1 || target <= p->frame || depth >= 16 || !single_thread()) {
      fprintf(stderr, "timeline: need a later frame, fewer than 16 checkpoints and one thread\n");
      _exit(1);
    }
    fflush(NULL);
    pid_t parent = getpid(), child = fork();
    if (child < 0) _exit(1);
    if (child == 0) {
      if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) _exit(1);
      depth++;
      cw__input_script_reload();
      until = target;
      return;
    }
    int status;
    pid_t result;
    do { result = waitpid(child, &status, 0); } while (result < 0 && errno == EINTR);
    if (result < 0 || !WIFEXITED(status)) _exit(1);
    if (WEXITSTATUS(status) != 42) _exit(WEXITSTATUS(status));
  }
}
#endif

/* before init: the app's save buffer from its file (zeros in a test run) */
static void save_load(void) {
  cw_platform *p = &cw__plat;
  if (!p->app.save || !p->app.save_size) return;
  memset(p->app.save, 0, p->app.save_size);
  if (p->deterministic_run) return;
  const char *f = save_file();
  FILE *fp = f ? fopen(f, "rb") : NULL;
  if (!fp) return;
  size_t n = fread(p->app.save, 1, p->app.save_size, fp);
  fclose(fp);
  cw_info("save data: %zu bytes from %s", n, f);
}

void cw_save_commit(void) {
  cw_platform *p = &cw__plat;
  if (!p->app.save || !p->app.save_size || p->deterministic_run) return;
  const char *f = save_file();
  FILE *fp = f ? fopen(f, "wb") : NULL;
  if (!fp) {
    cw_warn("save data: cannot write %s", f ? f : "(no preference directory)");
    return;
  }
  fwrite(p->app.save, 1, p->app.save_size, fp);
  fclose(fp);
}

int cw_native_main(int argc, char **argv, cw_app_desc (*app_fn)(int, char **)) {
  cw_platform *p = &cw__plat;
  const char *strict = getenv("CW_SIM_STRICT"), *simulation = getenv("CW_SIMULATE");
  strict_simulation = strict && !strcmp(strict, "1") && simulation && !strcmp(simulation, "1");
  __atomic_store_n(&simulation_error, 0, __ATOMIC_RELAXED);
  /* CW_PROGRAMS_LOG_DIR=<dir> (tools/programs.mjs, the gates): the states no
   * program table has go to <dir>/<app>.log, one file per app */
  const char *plog = getenv("CW_PROGRAMS_LOG_DIR");
  if (plog && *plog && argc > 0 && !getenv("T3_MISSING_LOG")) {
    const char *base = strrchr(argv[0], '/');
    char path[1024];
    snprintf(path, sizeof path, "%s/%s.log", plog, base ? base + 1 : argv[0]);
#ifdef _WIN32
    _putenv_s("T3_MISSING_LOG", path);
#else
    setenv("T3_MISSING_LOG", path, 1);
#endif
  }
  cw__programs_register(); /* the app's three.c program tables, before any renderer */
  find_exe(argc > 0 ? argv[0] : NULL);
  const char *root = getenv("CW_ASSETS");
  if (root) snprintf(asset_root, sizeof asset_root, "%s", root);
  else if (argc > 0) { /* the build puts an app's assets beside it as <exe>.assets */
    char beside[1024];
    snprintf(beside, sizeof beside, "%s.assets", argv[0]);
    FILE *probe = fopen(beside, "r");
    if (probe) {
      fclose(probe);
      snprintf(asset_root, sizeof asset_root, "%s", beside);
    }
  }
  if (getenv("CW_SEED")) p->host_seed = (uint32_t)strtoul(getenv("CW_SEED"), NULL, 0);
  p->app = app_fn(argc, argv);
  if (p->app.width <= 0) p->app.width = 1280;
  if (p->app.height <= 0) p->app.height = 720;
  { /* CW_HOST_PREF=WxH: be a host that prefers that frame (a handheld's 640x480,
     * a Steam Deck's 1280x800): the window opens at the frame the cart would
     * hand such a host, the logical size under cw_app_desc.fit included */
    const char *pref = getenv("CW_HOST_PREF");
    int pw = 0, ph = 0;
    if (pref && sscanf(pref, "%dx%d", &pw, &ph) == 2 && pw > 0 && ph > 0) {
      p->host_pref_w = pw;
      p->host_pref_h = ph;
    }
  }
  { /* CW_HOST_QUALITY=0..5 (wasmcart's preferred_quality: 1 Very Low .. 5 Ultra) or a preset's name: be a host that
     * prefers that quality preset (a web player asking for Medium), for src/render/quality.c */
    const char *hq = getenv("CW_HOST_QUALITY");
    if (hq && *hq) {
      static const char *const NAMES[] = { "none", "verylow", "low", "medium", "high", "ultra" };
      char *end;
      long n = strtol(hq, &end, 10);
      p->host_quality = *end == 0 && n >= 0 && n <= 5 ? (int)n : -1;
      for (int i = 0; i < 6 && p->host_quality < 0; i++)
        if (!strcmp(hq, NAMES[i])) p->host_quality = i;
      if (p->host_quality < 0) {
        fprintf(stderr, "CW_HOST_QUALITY=%s: expected 0-5 or none|verylow|low|medium|high|ultra\n", hq);
        return 1;
      }
    }
  }
  cw__resolve_scale();
  p->fixed_dt = 1.0 / (p->app.fixed_hz > 0 ? p->app.fixed_hz : 60);
  long fixed_frames = getenv("CW_FRAMES") ? strtol(getenv("CW_FRAMES"), NULL, 0) : 0;
  /* CW_FRAME_HZ: the virtual render rate of a test run (default 60); the
   * simulation still ticks at fixed_hz */
  double frame_hz = getenv("CW_FRAME_HZ") ? strtod(getenv("CW_FRAME_HZ"), NULL) : 60.0;
  if (frame_hz <= 0) frame_hz = 60.0;
  if (fixed_frames > 0) {
    p->deterministic_run = !getenv("CW_PLAYER_TIMING");
    p->app.vsync_off = true;
  }
  p->simulation = getenv("CW_SIMULATE") && !strcmp(getenv("CW_SIMULATE"), "1");
  if (p->simulation && (!p->deterministic_run || getenv("CW_SCREENSHOT") || getenv("CW_FRAME_DUMP") ||
                        (getenv("CW_WARMUP_SPREAD") && atoi(getenv("CW_WARMUP_SPREAD"))))) {
    cw_error("CW_SIMULATE needs CW_FRAMES > 0, deterministic timing and no capture or spread warm-up");
    return 1;
  }
  const char *schedule = getenv("CW_CAPTURE_AT");
  long next_sample = 0;
  if (schedule && *schedule) {
    if (!getenv("CW_SCREENSHOT") || fixed_frames <= 0) { cw_error("CW_CAPTURE_AT requires a screenshot run"); return 1; }
    long last = 0;
    for (const char *at = schedule; *at;) {
      char *end = NULL;
      long frame = strtol(at, &end, 10);
      if (frame <= last || frame >= fixed_frames || (*end && (*end != ',' || !end[1]))) {
        cw_error("CW_CAPTURE_AT requires increasing frames before CW_FRAMES");
        return 1;
      }
      last = frame;
      at = *end ? end + 1 : end;
    }
    next_sample = strtol(schedule, NULL, 10);
  }
  cw_jobs_init(p->app.workers == 0 ? -1 : p->app.workers < 0 ? 0 : p->app.workers);
  if (!p->simulation && !cw__gpu_select(p->app.gpu, false)) return 1;
  if (!cw__sdl_init()) return 1;
  cw_plugins_init(); /* the build's runtime plugins register before the app (and its scenes) start */
  save_load(); /* the app's init runs in the first frame (cw__frame) */
  start_cmds_load();
  /* Record a declared view of gameplay state after update. This uses the
   * same field serialization as a remote inspector and never reads pixels. */
  const char *trace_path = getenv("CW_STATE_TRACE"), *fields = getenv("CW_TRACE_FIELDS");
  FILE *trace = NULL;
  const char *render_flag = getenv("CW_TRACE_RENDER");
  bool trace_render = render_flag && !strcmp(render_flag, "1");
  char request[2048];
  if (trace_path) {
    if (fixed_frames <= 0 || !fields || !*fields ||
        snprintf(request, sizeof request, "fields %s", fields) >= (int)sizeof request ||
        !(trace = fopen(trace_path, "w"))) {
      cw_error("CW_STATE_TRACE needs CW_FRAMES, CW_TRACE_FIELDS and a writable path");
      return 1;
    }
  }
#if defined(__linux__) && !defined(__ANDROID__)
  FILE *timeline = NULL;
  if (getenv("CW_TIMELINE")) {
    if (!p->simulation || trace || !fields || !*fields || !getenv("CW_INPUT") ||
        snprintf(request, sizeof request, "fields %s", fields) >= (int)sizeof request ||
        !single_thread() || !(timeline = fdopen(3, "w"))) {
      cw_error("timeline requires single-threaded simulation, input, fields and fd 3");
      return 1;
    }
    setvbuf(stdin, NULL, _IONBF, 0);
  }
#endif
  Uint64 freq = SDL_GetPerformanceFrequency(), t0 = SDL_GetPerformanceCounter(), last_present = t0;
  const char *vd = SDL_GetCurrentVideoDriver();
  bool headless = vd && (!strcmp(vd, "offscreen") || !strcmp(vd, "dummy"));
  bool dumped = false;
  while (!p->quit) {
#if defined(__linux__) && !defined(__ANDROID__)
    if (timeline) timeline_wait(timeline, p, request);
#endif
    double now = fixed_frames > 0 ? (double)p->frame / frame_hz : (double)(SDL_GetPerformanceCounter() - t0) / (double)freq;
    if (cw__native_frame_hook) cw__native_frame_hook();
    start_cmd(p->frame);
    cw__frame(now);
#if defined(__linux__) && !defined(__ANDROID__)
    /* A game can choose Quit inside a branch. Expose its final state and
     * wait for pop so the parent checkpoint remains available. */
    if (timeline && p->quit) timeline_wait(timeline, p, request);
#endif
    if (trace) {
      char *snapshot = cw_debug_run(request);
      char *work = trace_render ? cw_debug_run("perf render") : NULL;
      int written = fprintf(trace, "{\"frame\":%llu,\"tick\":%llu,\"state\":%s%s%s%s}\n",
                            (unsigned long long)p->frame, (unsigned long long)p->tick, snapshot,
                            work ? ",\"work\":" : "", work ? work : "", p->quit ? ",\"quit\":true" : "");
      if (work) cw_free(work);
      cw_free(snapshot);
      if (written < 0) { cw_error("state trace write failed"); return 1; }
    }
    /* CW_START_PAUSED: the debugger's pause after the first frame, the frame a
     * cart's host runs on load, so play-in-editor starts at tick 1 everywhere */
    if (p->frame == 1 && getenv("CW_START_PAUSED") && atoi(getenv("CW_START_PAUSED"))) cw_debug_pause(true);
    if (fixed_frames > 0 && getenv("CW_FRAME_DUMP")) {
      const char *from = getenv("CW_FRAME_DUMP_FROM"), *sc = getenv("CW_FRAME_DUMP_SCALE");
      if ((long)p->frame >= (from ? strtol(from, NULL, 0) : 1)) dump_frame(getenv("CW_FRAME_DUMP"), sc ? atoi(sc) : 8);
    }
    if (next_sample && (long)p->frame == next_sample) {
      if (!capture_sample(next_sample)) { cw_error("capture failed at frame %ld", next_sample); return 1; }
      schedule = strchr(schedule, ',');
      if (schedule) schedule++;
      next_sample = schedule ? strtol(schedule, NULL, 10) : 0;
    }
    if (fixed_frames > 0 && (long)p->frame >= fixed_frames) {
      if (!write_replies(stdout)) { cw_error("debug command output failed"); return 1; }
      const char *dump = getenv("CW_DEBUG_DUMP");
      if (dump) cw_debug_dump_json(dump);
      dumped = true;
      const char *shot = getenv("CW_SCREENSHOT");
      if (shot) write_screenshot(shot);
      p->quit = true;
    }
    if (p->simulation) {
      cw__perf_mark(CW_PERF_PRESENT);
      if (cw_debug_paused() && !cw_debug_steps_left()) SDL_Delay(1);
      continue;
    }
    CW_PROFILE_BEGIN("present");
    if (cw_gpu_backend() == CW_GPU_WEBGPU) cw__wgpu_frame_end(true);
    else {
      SDL_GL_SwapWindow(p->window);
      gl_frame_latency();
    }
    CW_PROFILE_END();
    cw__perf_mark(CW_PERF_PRESENT);
    /* no spinning where nothing paces the loop: a frozen game (the
     * debugger's pause) and a game with no display (offscreen, under an
     * editor or a tool) run at most 60 frames a second; steps run flat out */
    if (fixed_frames <= 0 && !cw_debug_steps_left() && (cw_debug_paused() || headless)) {
      Uint64 now_c = SDL_GetPerformanceCounter();
      double spent = (double)(now_c - last_present) / (double)freq;
      if (spent < 1.0 / 60) SDL_Delay((Uint32)((1.0 / 60 - spent) * 1000));
    }
    last_present = SDL_GetPerformanceCounter();
  }
  /* a game that quit by itself (cw_quit) still leaves its state behind */
  if (!dumped && getenv("CW_DEBUG_DUMP")) cw_debug_dump_json(getenv("CW_DEBUG_DUMP"));
  if (!cw__debug_save_events()) { cw_error("event trace write failed"); return 1; }
  if (trace && fclose(trace)) { cw_error("state trace close failed"); return 1; }
  if (dump_file) fclose(dump_file), dump_file = NULL;
  cw__shutdown();
  cw_save_commit();
  return __atomic_load_n(&simulation_error, __ATOMIC_ACQUIRE) ? 1 : 0;
}

/* ── GL frames in flight ────────────────────────────────────────────────
 * A swap paces the loop only where something waits on it: on a window with vsync, or a driver that holds a
 * few frames back. With no display (SDL's offscreen driver, every test and tool run) or a run with vsync off,
 * nothing does, and the CPU queued frames far ahead of the GPU: 100 and more on the 890M (Mesa), so a GPU
 * timer read back a hundred frames late, a pass that ran for less than that never reported a time, and every
 * input reached the screen that late. A fence after each swap holds the GPU at most GL_FRAMES_AHEAD frames
 * behind, as a swap chain does. CW_TEST_GL_FRAMES_AHEAD=0 (a gate's control) leaves the queue unbounded. */
#define GL_FRAMES_AHEAD 2
static GLsync gl_fences[GL_FRAMES_AHEAD];
static unsigned gl_fence_i;
static int gl_frames_ahead = -1;
static void gl_frame_latency(void) {
  if (gl_frames_ahead < 0) {
    const char *e = getenv("CW_TEST_GL_FRAMES_AHEAD");
    gl_frames_ahead = e && atoi(e) == 0 ? 0 : 1;
  }
  if (!gl_frames_ahead) return;
  GLsync *slot = &gl_fences[gl_fence_i++ % GL_FRAMES_AHEAD];
  if (*slot) {
    glClientWaitSync(*slot, GL_SYNC_FLUSH_COMMANDS_BIT, 2000000000ull); /* the frame GL_FRAMES_AHEAD back is done */
    glDeleteSync(*slot);
  }
  *slot = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
  /* Submit the fence with this frame. A swap may do nothing offscreen, and
   * waiting for this slot to come around again can batch several frames
   * into a single long present. Flush submits without waiting for completion. */
  glFlush();
}

/* ── text input ─────────────────────────────────────────────────────── */

static bool text_active;
void cw_text_input_start(void) {
  if (text_active) return;
  text_active = true;
  SDL_StartTextInput();
}
void cw_text_input_stop(void) {
  if (!text_active) return;
  text_active = false;
  SDL_StopTextInput();
}
bool cw_text_input_active(void) { return text_active; }
