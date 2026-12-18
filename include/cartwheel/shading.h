/* cartwheel/shading.h: shading parts, three.c generator extensions that
 * stack on one material.
 *
 * three.c gives a material one generator extension (t3_material_set_extension,
 * state x<name>): r187 TSL captured into a program, filled at run time by a C
 * hook. Several engine features change how every surface shades (terrain or
 * water decide the surface, clustered lights add direct light, the GI module
 * adds reflections and bounce light), so one material often needs more than
 * one. A part is one such extension; a material carries a list of parts, and
 * its extension is the composed name: the parts in the fixed order below,
 * joined by '_' ("terrain_gi", "cluster_gi"). Nothing is written by hand per
 * combination:
 *
 *   - the generator side: a part is a module src/<module>/extensions/<part>.mjs
 *     (export name, apply()), as any extension. tools/programs.mjs writes, for
 *     every composed state a manifest names (standard+senv+xcluster_gi), a
 *     module that applies the parts in that order to the capture's material,
 *     and hands it to three.c's generator. Surface parts set colorNode,
 *     normalNode, positionNode; lighting parts add an r187 LightingNode to the
 *     material's lights; the GI part sets envNode (reflections) and adds a
 *     LightingNode (the probe grid's irradiance). So parts compose without
 *     knowing each other, as long as each names its uniforms and textures
 *     "ext.<unique name>" and its shared uniform groups uniquely.
 *   - the run-time side: each part registers its fill hook on a renderer
 *     (cw_shading_part); a composed extension's hook calls every part's hook
 *     in order on the same draw.
 *
 * Order (fixed, global): the engine's surface parts (terrain, terrainlow, terrainfx,
 * terrainfar, water), then lighting (cluster), then indirect light (gi, and
 * gibuf for the screen-space passes' G-buffer); any other part, a game's own
 * surfaces among them (cartwheel/surface.h), between lighting and indirect,
 * by name. A material takes up to CW_SHADING_MAX_PARTS parts and a composed
 * name of up to 63 characters.
 *
 * A game's part. cw_shading_part with a fill hook of the game's own composes
 * with the lighting parts (cluster, csm, plain). Say what the part is with
 * cw_shading_part_traits and the rest of the engine takes it too:
 * CW_PART_SURFACE lets the probes (gi), the G-buffer and mesh decals compose
 * with it. cartwheel/surface.h does all of that for a surface written as a
 * module with named parameters, with no hook to write.
 *
 * Cost: none per part beyond its own hook. three.c does not auto-instance a
 * mesh whose material carries an extension (each such mesh is its own draw)
 * unless every part of it says its hook reads nothing of the object
 * (cw_shading_part_batching): then meshes sharing geometry and material are
 * one instanced draw, as plain ones are. */
#ifndef CW_SHADING_H
#define CW_SHADING_H

#include "base.h"
#include "three.h"

#ifdef __cplusplus
extern "C" {
#endif

enum { CW_SHADING_MAX_PARTS = 8 };

/* What the engine may assume of a part (cw_shading_part_traits). A part with
 * no traits is composed with the lighting parts only, as before. */
typedef enum cw_part_traits {
  /* a surface of the game's own (cartwheel/surface.h): it decides what the
   * lighting shades (colour, normal, roughness, emissive, cut-outs, vertex
   * positions) and leaves the lighting to the engine. Reflection probes and
   * the light probe grid compose with it (gi), the screen-space passes'
   * G-buffer keeps it, and a mesh decal is clipped from its meshes. */
  CW_PART_SURFACE = 1 << 0,
  /* it moves vertices on the GPU: the CPU cannot see where the surface is,
   * so no mesh decal is clipped from it (a screen decal still lands on it) */
  CW_PART_MOVES_VERTICES = 1 << 1,
} cw_part_traits;

/* The renderer's hook for part `name` ([a-z0-9], up to 15 characters): it
 * fills that part's "ext." values for each draw of any material carrying the
 * part, alone or composed. fill NULL removes it. Also installs every composed
 * extension that includes the part. */
void cw_shading_part(t3_renderer *r, const char *name, t3_extension_fill fill, void *user);
/* The same for every renderer there is and every one made later (a part a
 * game registers once at start, before or after its trees exist). */
void cw_shading_part_everywhere(const char *name, t3_extension_fill fill, void *user, bool batching);
/* Part `name`'s hook on r reads nothing of the object it fills for (only
 * per-frame values, or ones a batch keeps equal: receive_shadow, render
 * order), so meshes whose material carries it may be auto-instanced. A
 * composed extension batches when all of its parts do. Off by default. */
void cw_shading_part_batching(t3_renderer *r, const char *name, bool on);
/* A part named `name` was registered (cw_shading_part) on some renderer: the
 * engine's lighting composes its own parts (cluster, csm) with it. */
bool cw_shading_part_known(const char *name);
/* Part `name`'s traits (cw_part_traits, or'ed), for every renderer. */
void cw_shading_part_traits(const char *name, unsigned traits);
/* The traits given to part `name` (0 for none, or an unknown part). */
unsigned cw_shading_part_traits_of(const char *name);
/* The part names the engine owns (its modules' src/<module>/extensions/<part>.mjs): cluster, clusteries, clusterns, csm, plain,
 * hfog, gi, gibuf, giproj, givis, foliage, folalpha, rim, cwfiber, cwhair, cwlayers, cwoptics, cwweather, cwvirtual, skinshade, skinsss, meshdecal, velbuf, terrain, terrainlow, terrainmin,
 * terrainfx, terrainfxlow, terrainfxmin, terrainfxuv, terrainfxlowuv, terrainfxminuv, terrainfar, water, waterlow,
 * waterline. A game's cw_shading_part, cw_shading_part_everywhere, cw_shading_part_traits or cw_shading_part_batching
 * with one of them (or a surface, cartwheel/surface.h, of that name) is refused with an error naming the part and its
 * engine module: two parts of one name share one program state and one hook, so the engine's or the game's shading
 * silently replaced the other. Name the game's part something else. */
bool cw_shading_part_engine_owned(const char *name);
/* Forget a renderer (before t3_renderer_destroy). */
void cw_shading_forget(t3_renderer *r);

/* Add part `name` to material m (no-op when it has it): m's extension becomes
 * the composed name. false when m would carry more than CW_SHADING_MAX_PARTS
 * parts or the composed name would pass 63 characters (said once in the log,
 * naming the material's parts: the material keeps what it had). */
bool cw_shading_add(t3_material *m, const char *name);
/* Remove part `name` from m (no-op when it lacks it). */
void cw_shading_remove(t3_material *m, const char *name);
/* m carries part `name`. */
bool cw_shading_has(const t3_material *m, const char *name);
/* Replace m's parts by the composed name of `parts` (n of them, any order):
 * what cw_shading_add gives, from scratch. */
bool cw_shading_set(t3_material *m, const char *const *parts, int n);

/* (the engine's own sources register its parts through these, which skip the guard: CW_ENGINE_SOURCE is set for
 * the engine library only, CMakeLists.txt) */
void cw__shading_part_own(t3_renderer *r, const char *name, t3_extension_fill fill, void *user);
void cw__shading_part_batching_own(t3_renderer *r, const char *name, bool on);
void cw__shading_part_everywhere_own(const char *name, t3_extension_fill fill, void *user, bool batching);
void cw__shading_part_traits_own(const char *name, unsigned traits);
/* (engine internals) moves whenever a part's traits change; extension names split so far (each id once) */
unsigned cw__shading_traits_epoch(void);
unsigned long cw__shading_split_count(void);
/* (engine internals) the engine part named by name[0..len) lights the surface and leaves it as it is (cluster,
 * clusteries, clusterns, csm, plain, skinshade, skinsss, meshdecal; src/render/shading.c ENGINE_PARTS): gi composes with it, a mesh decal is
 * clipped from its meshes */
bool cw__shading_part_lights(const char *name, size_t len);
#if defined(CW_ENGINE_SOURCE) && !defined(CW_SHADING_GUARDED)
#define cw_shading_part cw__shading_part_own
#define cw_shading_part_batching cw__shading_part_batching_own
#define cw_shading_part_traits cw__shading_part_traits_own
#endif

#ifdef __cplusplus
}
#endif
#endif
