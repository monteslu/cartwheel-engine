/* Native GLES program binaries. Each lookup checks the current context and
 * the actual GLSL supplied to the driver. Only read trusted local files. */
#include "gl_cache.h"
#include "cartwheel/core.h"
#include "cartwheel/gl.h"
#include "cartwheel/gpu.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { int32_t hits, misses, writes, rejected, skipped; } counters;
static counters materials, passes;

#if !CW_CART && !defined(__wasm__)
#ifdef _WIN32
#include <windows.h>
#else
#include <unistd.h>
#endif

/* Four slots per bucket. Even continually changing generated shaders can
 * occupy at most 128 MiB of payload. A collision costs a source link. */
enum { BUCKETS = 64, WAYS = 4, MAX_BINARY = 512 * 1024, PATH_CAP = 4096 };
typedef struct {
  uint64_t key, check, checksum;
  uint32_t format, length;
} record;

static uint64_t append(uint64_t seed, const char *s) {
  size_t n = strlen(s);
  return cw_hash_bytes(s, n, cw_hash_bytes(&n, sizeof n, seed));
}

static record identify(const char *vs, const char *fs) {
  uint64_t driver = cw_hash_str("cw-gl-binary-v1");
  const GLenum props[] = { GL_VENDOR, GL_RENDERER, GL_VERSION, GL_SHADING_LANGUAGE_VERSION };
  for (int i = 0; i < 4; i++) {
    const char *s = (const char *)glGetString(props[i]);
    driver = append(driver, s ? s : "");
  }
  return (record){ .key = append(append(driver, vs), fs), .check = append(append(~driver, fs), vs) };
}

static bool path_for(char path[PATH_CAP], record id, int way) {
  const char *dir = getenv("CW_GL_PROGRAM_CACHE");
  if (!dir || !*dir) return false;
  int n = snprintf(path, PATH_CAP, "%s/cw-gl-v1-%02x-%d.bin", dir, (unsigned)(id.key % BUCKETS), way);
  return n > 0 && n < PATH_CAP - 32;
}

static bool same(record a, record b) { return a.key == b.key && a.check == b.check; }

static bool supported(uint32_t format) {
  GLint count = 0, formats[64];
  glGetIntegerv(GL_NUM_PROGRAM_BINARY_FORMATS, &count);
  if (count < 1 || count > 64) return false;
  glGetIntegerv(GL_PROGRAM_BINARY_FORMATS, formats);
  for (int i = 0; i < count; i++) if ((uint32_t)formats[i] == format) return true;
  return false;
}

static uint64_t checksum(record r, const void *data) {
  return cw_hash_bytes(data, r.length, r.key ^ r.check ^ r.format);
}

static unsigned load(void *user, const char *vs, const char *fs) {
  counters *c = user;
  record id = identify(vs, fs);
  char path[PATH_CAP];
  for (int way = 0; way < WAYS && path_for(path, id, way); way++) {
    FILE *f = fopen(path, "rb");
    if (!f) continue;
    record r;
    if (fread(&r, sizeof r, 1, f) != 1 || !same(r, id)) { fclose(f); continue; }
    bool ok = r.length && r.length <= MAX_BINARY && supported(r.format);
    void *data = ok ? malloc(r.length) : NULL;
    ok = data && fread(data, 1, r.length, f) == r.length && fgetc(f) == EOF && !ferror(f) && checksum(r, data) == r.checksum;
    fclose(f);
    if (ok) {
      GLuint p = glCreateProgram();
      if (p) {
        glProgramBinary(p, r.format, data, (GLsizei)r.length);
        GLint linked = 0;
        glGetProgramiv(p, GL_LINK_STATUS, &linked);
        if (linked) { free(data); c->hits++; return p; }
        glDeleteProgram(p);
      }
    }
    free(data);
    c->rejected++;
    break;
  }
  c->misses++;
  return 0;
}

static void prepare(void *user, unsigned program) {
  (void)user;
  glProgramParameteri(program, GL_PROGRAM_BINARY_RETRIEVABLE_HINT, GL_TRUE);
}

static bool publish(const char *path, record r, const void *bytes) {
  char tmp[PATH_CAP + 32];
#ifdef _WIN32
  snprintf(tmp, sizeof tmp, "%s.%lu.tmp", path, (unsigned long)GetCurrentProcessId());
  FILE *f = fopen(tmp, "wbx");
#else
  snprintf(tmp, sizeof tmp, "%s.XXXXXX", path);
  int fd = mkstemp(tmp);
  if (fd < 0) return false;
  FILE *f = fdopen(fd, "wb");
  if (!f) { close(fd); remove(tmp); }
#endif
  if (!f) return false;
  bool ok = fwrite(&r, sizeof r, 1, f) == 1 && fwrite(bytes, 1, r.length, f) == r.length;
  if (fclose(f)) ok = false;
#ifdef _WIN32
  if (ok && MoveFileExA(tmp, path, MOVEFILE_REPLACE_EXISTING)) return true;
#else
  if (ok && !rename(tmp, path)) return true;
#endif
  remove(tmp);
  return false;
}

static bool save(record id, GLuint p) {
  char path[PATH_CAP];
  int slot = (int)(id.check % WAYS);
  for (int i = 0; i < WAYS; i++) {
    if (!path_for(path, id, i)) return false;
    FILE *f = fopen(path, "rb");
    if (!f) { slot = i; break; }
    record r;
    bool reuse = fread(&r, sizeof r, 1, f) != 1 || same(id, r);
    fclose(f);
    if (reuse) { slot = i; break; }
  }
  if (!path_for(path, id, slot)) return false;
  GLint size = 0;
  glGetProgramiv(p, GL_PROGRAM_BINARY_LENGTH, &size);
  if (size <= 0 || size > MAX_BINARY) return false;
  void *bytes = malloc((size_t)size);
  if (!bytes) return false;
  GLsizei n = 0;
  GLenum format = 0;
  glGetProgramBinary(p, size, &n, &format, bytes);
  bool ok = n > 0 && n <= size;
  if (ok) {
    id.format = format;
    id.length = (uint32_t)n;
    id.checksum = checksum(id, bytes);
    ok = publish(path, id, bytes);
  }
  free(bytes);
  return ok;
}

static void store(void *user, const char *vs, const char *fs, unsigned p) {
  counters *c = user;
  if (save(identify(vs, fs), p)) c->writes++;
  else c->skipped++;
}

static const t3_gl_program_cache *callbacks(bool material) {
  const char *dir = getenv("CW_GL_PROGRAM_CACHE");
  if (!dir || !*dir || cw_gpu_backend() != CW_GPU_GL) return NULL;
  GLint count = 0;
  glGetIntegerv(GL_NUM_PROGRAM_BINARY_FORMATS, &count);
  if (count <= 0 || count > 64) return NULL;
  static const t3_gl_program_cache m = { &materials, load, prepare, store }, p = { &passes, load, prepare, store };
  return material ? &m : &p;
}
#else
static const t3_gl_program_cache *callbacks(bool material) { (void)material; return NULL; }
#endif

void cw__gl_cache_renderer(t3_renderer *r) {
  if (r) t3_renderer_set_gl_program_cache(r, callbacks(true));
}
const t3_gl_program_cache *cw__gl_cache_pass(void) { return callbacks(false); }

void cw__gl_cache_debug(void) {
  cw_debug_i32("cw.gpu.material_hits", &materials.hits);
  cw_debug_i32("cw.gpu.material_misses", &materials.misses);
  cw_debug_i32("cw.gpu.pass_hits", &passes.hits);
  cw_debug_i32("cw.gpu.pass_misses", &passes.misses);
  cw_debug_i32("cw.gpu.material_rejected", &materials.rejected);
  cw_debug_i32("cw.gpu.pass_rejected", &passes.rejected);
}

static void report(cw_reply *r, counters c) {
  cw_reply_printf(r, "{\"hits\":%d,\"misses\":%d,\"writes\":%d,\"rejected\":%d,\"skipped\":%d}",
                  c.hits, c.misses, c.writes, c.rejected, c.skipped);
}
void cw__gl_cache_report(cw_reply *r) {
  cw_reply_raw(r, "{\"materials\":");
  report(r, materials);
  cw_reply_raw(r, ",\"passes\":");
  report(r, passes);
  cw_reply_raw(r, "}");
}
