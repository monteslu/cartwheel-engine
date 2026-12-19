/* Shared inside src/resource: the built-in types and the registry. */
#ifndef CW_RESOURCE_INTERNAL_H
#define CW_RESOURCE_INTERNAL_H

#include "cartwheel/core.h"
#include "cartwheel/resource.h"

#define CW_RES_PATH_MAX 1024

/* Main thread only. Charge complete payloads to their owner, never to
 * borrowed sub-resources, external references or scene instances. */
typedef struct { int64_t textures, geometry; } cw_asset_footprint;
void cw__res_account_assets(int64_t textures, int64_t geometry);
cw_asset_footprint cw__res_asset_footprint(void);
enum { CW_ASSET_LEADERS = 4 };
typedef struct {
  const char *path; /* interned, valid even after the slot is gone */
  int64_t bytes, textures;
} cw_asset_owner;
typedef struct {
  int count; /* all owners with a nonzero charge */
  cw_asset_owner top[CW_ASSET_LEADERS];
} cw_asset_owners;
const cw_asset_owners *cw__res_asset_owners(void);
int64_t cw__gltf_texture_bytes(const void *payload);

/* "res://a/./b.png" -> "a/b.png"; false for "..", empty or too long. */
bool cw__res_canon(const char *in, char *out, size_t cap);

/* built-in type descriptors (types registered in CW_RES_* order) */
extern const cw_res_type_desc cw__res_texture_type, cw__res_mesh_type, cw__res_material_type, cw__res_gltf_type,
    cw__res_audio_type, cw__res_font_type, cw__res_json_type, cw__res_text_type, cw__res_binary_type;

/* textures (texture.c): CPU-side decoded image, worker-safe to produce */
typedef struct cw_tex_level { uint8_t *data; size_t size; int w, h; } cw_tex_level;
typedef struct cw_tex_cpu {
  int width, height, levels;
  uint32_t gl_format;      /* internal format; GL_RGBA8 for uncompressed */
  bool compressed, from_ktx2, gen_mips;
  bool srgb;               /* a KTX2 whose DFD transfer function is sRGB (cwpack texture.color = srgb) */
  const char *format;      /* "rgba8", "bc7", ... */
  cw_tex_level level[16];
} cw_tex_cpu;
bool cw__tex_decode(const char *path, const uint8_t *bytes, size_t len, cw_tex_cpu *out);
void cw__tex_cpu_free(cw_tex_cpu *t);
/* Upload into a three.c texture (main thread): its GL texture is created,
 * filled and handed to three.c; pixels freed; sampler state and colour space
 * (an sRGB internal format for T3_SRGB_COLOR_SPACE) from t's fields, so set
 * them first. On WebGPU three.c uploads the texels (level 0) itself. Returns
 * GPU bytes. */
size_t cw__tex_upload(struct t3_texture *t, cw_tex_cpu *cpu);
/* Choose the KTX2 transcode target for the current GL context (main
 * thread, once, before any KTX2 decode job). */
void cw__tex_pick_ktx2_target(void);
/* GL: the context samples BC7 (EXT/ARB_texture_compression_bptc listed and proven by a draw, as the KTX2 targets are);
 * false on WebGPU (three.c asks the device there). Once per process. */
bool cw__tex_bc7_ok(void);
/* The device rasterises in software (a CPU WebGPU adapter: lavapipe, SwiftShader; a software GL renderer: llvmpipe,
 * softpipe, swrast, SwiftShader): it samples BC7 by decoding blocks per fetch, which costs far more than reading RGBA8,
 * so block-compressed arrays are no gain there. Once per process. */
bool cw__gpu_software(void);
/* A glTF shows the image file at path (its texture resource) as colour
 * (srgb) or data, before it asks for that resource: true when the resource
 * is, or will load, in that colour space (the first claim before it loads
 * decides); false when it is not, and the glTF needs its own upload. */
bool cw__tex_res_claim(const char *path, bool srgb);
/* Move b's GL texture and size into a (hot reload in place); b keeps a's. */
void cw__tex_swap(struct t3_texture *a, struct t3_texture *b);
/* Free a three.c texture whose GL texture we created, even with no renderer. */
void cw__tex_release(struct t3_texture *t);
/* GL: re-upload the resource textures whose color_space the game changed after the load (texture.c), each frame */
void cw__tex_follow_color(void);

/* a texture resource's payload (also what glTF texture sub-resources hold) */
typedef struct cw_tex_payload { struct t3_texture *tex; cw_texture_info info; } cw_tex_payload;

/* KTX2 / Basis Universal transcoder (basis_glue.cpp) */
enum { CW_KTX2_RGBA32, CW_KTX2_BC7, CW_KTX2_ASTC4x4, CW_KTX2_ETC2, CW_KTX2_BC3, CW_KTX2_WEBGPU_BC7 };
bool cw__ktx2_is(const uint8_t *bytes, size_t len);
bool cw__ktx2_transcode(const uint8_t *bytes, size_t len, int target, cw_tex_cpu *out, char *err, size_t err_cap);
void cw__ktx2_init(void);

/* glTF (gltf.c): hot reload in place re-links instances */
void cw__gltf_shutdown(void);
void cw__skin_shading_shutdown(void); /* src/render/skin_shading.c */
void cw__rim_light_shutdown(void);     /* src/render/rim_light.c */
void cw__waterline_shutdown(void);     /* src/waterline/waterline.c */
void cw__foliage_shutdown(void);       /* src/render/foliage.c */
void cw__surface_shutdown(void);       /* src/render/surface.c */

uint64_t cw__res_frame_index(void);
/* cw_res_shutdown is freeing everything: what the app still holds (a reference to a sub-resource, an instance of a
 * glTF scene) is let go with it, since a game that ends has no duty to release first. An unload that finds something
 * of its own still held asks this before it calls that an error. */
bool cw__res_shutting_down(void);
/* CW_TEST_RES_SHUTDOWN=strict (native; tests/res-shutdown-live.mjs' control): what the app still holds at shutdown
 * stops the program, as a debug build did */
bool cw__res_shutdown_strict(void);
/* payload when READY and of type t */
void *cw__res_get_typed(cw_res h, cw_res_type t);

/* hot reload (hotreload.c), called from cw_res_frame */
void cw__res_hotreload_tick(void);
int cw__res_reload_changed(void);

#endif
