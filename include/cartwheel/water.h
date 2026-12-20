/* Water: a wavy surface that reflects, refracts and flows, and things that
 * float on it. A port of three.js r187's Water / Water2 / WaterMesh add-ons
 * (planar reflection and refraction rendered from mirrored and clipped
 * cameras, scrolling normal maps, flow maps) with Gerstner waves (GPU Gems
 * 1, chapter 1) and an optional seeded FFT ocean moving the surface itself.
 *
 * ── node types ─────────────────────────────────────────────────────────
 *   Water3D      (Node3D) a rectangle of water of `size` (x by z metres)
 *                in the node's XZ plane, its rest level at the node's y,
 *                facing +Y. Properties:
 *     size, subdivisions   the grid the waves move (quads along the longer
 *                          side; quality scales it: Low 1/4, Medium 1/2)
 *     grid                 RECT (the default) or VIEW: rings around the camera out
 *                          to horizon_distance, subdivisions quads around each
 *                          ring, grid_min_cell metres at the least between them;
 *                          for water much larger than its detail. Each wave fades
 *                          out past five to eight wavelengths from the camera,
 *                          where the rings can no longer draw it
 *     wave_shelter         vec4, how much cw_water_set_wave_mask holds each wave down
 *     wave_count, wave0..wave3   up to four Gerstner waves, each a vec4:
 *                          direction (degrees, 0 = +X, 90 = +Z), wavelength
 *                          (m), amplitude (m), steepness (0..1: 0 round
 *                          swells, 1 sharp crests; the waves' steepness is
 *                          shared so crests never loop over)
 *     ocean_height         significant height (m), 0 disables the FFT layer
 *     ocean_wavelength     dominant wavelength (m, default 24)
 *     ocean_heading        degrees from local +X toward +Z
 *     ocean_seed           integer seed for the three spectral bands
 *     wave_speed, time_offset   multiplies deep-water speed (sqrt(g / k));
 *                          seconds added to the waves' clock
 *     color                tint of what is seen through the water (linear)
 *     deep_color           the water body's colour where no refraction is
 *                          drawn (Low, Medium)
 *     murk                 share of the refraction lost into deep_color
 *                          (0.7; 0 = clear as glass)
 *     detail, roughness    the normal map ripples' strength; the surface
 *                          roughness the lights' glints see
 *     reflectivity         Fresnel F0 (0.02, water)
 *     distortion           how far the normal maps bend reflection and
 *                          refraction
 *     swell_reflect        how far the swell's own tilt moves the reflection (0)
 *     normal_map           a tangent-space normal map image (empty: a
 *                          seamless gen://noise normal map), scrolled twice
 *                          along the flow (Water2's two-phase flow); one
 *                          that does not load (or is still loading) draws
 *                          as a flat normal map, logged once, never no water
 *     normal_scale         normal map repeats per metre
 *     flow_direction       vec2, the flow without a flow map
 *     flow_speed           how fast the normal maps scroll (Water2's 0.03)
 *     flow_map             optional image: RG = the flow direction at each
 *                          point (Water2's flowMap, 0.5 = still), over the
 *                          whole rectangle
 *     reflection, refraction   draw them (quality may turn them down or off)
 *     keep_refraction      retain enabled refraction below High (default false).
 *                          PLANAR limits the scale to 1/4, 3/8 and 1/2 on
 *                          Very Low, Low and Medium, subject to the reflection
 *                          minimum. SCREEN still copies the full scene.
 *                          Very Low uses the full water shader when enabled.
 *     resolution_scale     of the reflection target (0.5), and the refraction's
 *                          where that is larger than refraction_scale's
 *     debug_view           NONE, or HEIGHT: the surface's height as colour
 *                          (tests read it back: R, G = height's 16 bits
 *                          over debug_range, B = 1)
 *     debug_range          vec2 (min, max) heights for debug_view HEIGHT
 *
 *     floor_map_size       cells along the longer side of the baked floor depth
 *                          map (128; 0 = no map, no shore shading). The map is
 *                          made once, from the tree's static physics shapes: a
 *                          static shape holding the point at the rest level is
 *                          land (depth 0); else the highest static hit of a ray
 *                          down from the rest level is the floor, a miss is deep
 *     floor_range          metres under the rest level the rays probe (40)
 *     shallow_color        colour of the water over a shallow floor (linear);
 *                          it blends to deep_color as the depth grows
 *     clarity              metres of water over which the shallow colour has
 *                          become deep_color (5)
 *     see_through          metres of water over which a submerged object (a hull, legs) fades out of
 *                          sight through the surface, blurred and tinted (0.4; 0 = off): the
 *                          scattering length, over the light's two-way path down to it and back up
 *                          the refracted view ray. Unchanged at the line, so the contact has no step.
 *                          About 0.07 for a murky harbour, 0.2 coastal, 0.5 clear tropical water (the
 *                          water guide). Needs the floor map and the refraction (High and up by default)
 *     see_night            the share of that visibility that stays at night (0.05)
 *     shore_foam           width in metres of the foam where the water meets
 *                          the floor (0.7; 0 = none)
 *     crest_foam           0..1: foam on the wave crests where the surface
 *                          bunches up (0.35; 0 = none)
 *     foam_scale           how much finer the foam's pattern is (1)
 *     crest_light          0..1: light through the top of a wave, and foam on it (0)
 *     foam_lace            how much of that pattern cuts holes in the foam (1.4)
 *     foam_soft            0..1: foam by thickness, thinning through soft patches (0)
 *     foam_spread          m/s a wake's foam spreads as it fades (0)
 *
 *     scatter, glint       the turquoise light the sun sends through crests
 *                          toward the eye; the fine sparkle of the sun on
 *                          small ripples
 *     sun                  the DirectionalLight3D that is the sun without a
 *                          ProceduralSky (empty: the tree's first): its
 *                          colour x energy and direction give the glint, the
 *                          crest light, the body's light, caustics and what
 *                          shows through (a moon over a night sea). With a
 *                          ProceduralSky the sky's sun is used, as before
 *     ripple_cells, ripple_size, ripple_center, ripple_speed, ripple_damping,
 *     ripple_strength, foam_fade, rain, rain_size, rain_strength, splash_fx,
 *     splash_fx_min        the interactive ripple layer (see cw_water_splash)
 *     collar_cells, collar_size   the collar layer near the player (256
 *                          cells over 10 m: 4 cm; 0 = none; off at effects
 *                          Low): cw_water_collar's rings of bubbles
 *     collar_glow          the light through a collar's piled-up water (1)
 *     refraction_mode      PLANAR (default) or SCREEN: where what shows
 *                          through the surface comes from (High and up by default).
 *                          PLANAR: a render of the scene of its own, clipped
 *                          under the waves, at refraction_scale. SCREEN: a
 *                          copy of the scene pass's colour and depth at the
 *                          view's own size, the surface drawn after the scene,
 *                          over it (and the transparent queue after the
 *                          surface): a submerged outline follows the object
 *                          instead of the target's texels; everything under
 *                          the water is then shaded at the view's size, as
 *                          PLANAR at refraction_scale 1 shades it, plus the
 *                          copy (measured costs: the water guide). SCREEN
 *                          takes PLANAR for a camera under the water, with
 *                          cw_water_refraction_hide, in split screen drawn in
 *                          one pass, and for a multisampled scene on a
 *                          compatibility-mode WebGPU device (its depth cannot
 *                          be read)
 *     refraction_sharp     PLANAR under the view's size (High): the meshes
 *                          that cross the surface (their bounding sphere
 *                          reaching from the swell's lowest to its highest)
 *                          with a bounding radius up to this many metres (8;
 *                          meshes and skinned meshes, their children with
 *                          them) are left out of the refraction target and
 *                          drawn into one of their own at the view's size:
 *                          an outline under the line follows the object
 *                          while the floor stays at refraction_scale. 0: none.
 *                          Not in split screen drawn in one pass
 *     refraction_scale     PLANAR: the refraction target's share of the view
 *                          at High (0.5; Ultra 2 x, at most full size: the
 *                          whole view; never under the reflection's
 *                          resolution_scale share)
 *
 *   Buoyancy3D   (Node3D) child of a RigidBody3D: pushes it up where its
 *                probes are under the water and drags it where they are
 *                wet. Properties:
 *     water                the Water3D (empty = the tree's first)
 *     probes               "x y z, x y z, ..." in the body's space (empty:
 *                          the eight corners of its first BOX shape, or a
 *                          sphere's / capsule's bounding box, at 90%)
 *     volume               m^3 the body displaces when fully under (0: the
 *                          box's volume); shared out equally over probes
 *     probe_depth          metres over which a probe goes from dry to fully
 *                          under (0: a quarter of the box's height)
 *     fluid_density        1000 (kg/m^3)
 *     linear_drag          N per m/s per fully wet probe, against the probe
 *                          point's velocity relative to the water's
 *     drag_area            quadratic drag coefficient times projected
 *                          area (m^2) per local axis, total over all probes.
 *                          Zero or negative components disable that axis.
 *     angular_drag         N*m per rad/s, scaled by the wet share
 *     splash, wake         how much of a splash entering the water and of a
 *                          wake moving through it the body makes (1; 0: none)
 *     submerged            read-only: the wet share of the probes, 0..1
 *
 * ── time and determinism ────────────────────────────────────────────────
 * The waves run on the tree's fixed clock: their time is cw_tree_tick x the
 * fixed dt (plus time_offset), never a wall clock. Every wave phase is
 * reduced into [0, 2 pi) in double precision (fmod is exact) and the sums
 * use cw_sin / cw_cos, so cw_water_height_at and Buoyancy3D are the same
 * bits on every host. The GPU evaluates the same sums from the same reduced
 * phases (native sin / cos, so to float rounding) at the grid's vertices;
 * between vertices the drawn surface is flat, so it is within the grid's
 * sag of cw_water_height_at (a few millimetres at the default grid).
 *
 * Drawing renders the scene twice more before the main pass, as r187's
 * Reflector and Refractor do: mirrored about the drawn surface where the view
 * looks (an oblique near plane clips what is below it; each pixel reads it
 * moved by its own height over that) at resolution_scale, and clipped to below
 * the waves' highest at refraction_scale, with the water hidden (Low draws neither: the
 * environment's specular stands in for the reflection, deep_color for the
 * refraction; Medium draws the reflection only). Costs: the water guide;
 * on the 890M the water_boat frame is 1.0 ms (Low) to 2.1 ms (Ultra) of GPU
 * time on GL at 1080p, a height query 0.25 us on the CPU.
 */
#ifndef CW_WATER_H
#define CW_WATER_H

#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

#define CW_WATER_MAX_WAVES 4

/* One Gerstner wave (what Water3D's wave0..wave3 hold). */
typedef struct cw_water_wave {
  float direction_deg; /* 0 = +X, 90 = +Z */
  float wavelength;    /* metres, > 0 */
  float amplitude;     /* metres */
  float steepness;     /* 0..1 */
} cw_water_wave;

/* A set of waves, the pure-function form of a Water3D's (local space: x, z
 * on the rest plane, y up from the rest level). */
typedef struct cw_waves {
  int count;
  cw_water_wave wave[CW_WATER_MAX_WAVES];
  float speed; /* multiplies the deep-water speed; 1 */
} cw_waves;

/* Depth-averaged river, local +Z downstream. The grid spans the Water3D size
 * at attachment. Depths in metres at cell centres, X fastest, row zero at -Z.
 * A zero is rock or dry ground. Every section needs an open channel. */
#define CW_WATER_RIVER 1
typedef struct cw_river_desc {
  int nx, nz;
  const float *depth;
  float discharge; /* cubic metres per second, zero for standing water */
  float erosion;   /* bed clock multiplier, zero freezes all sediment */
  float wind;      /* m/s, zero retains the node's authored waves */
  float heading;   /* degrees, 0 along X, 90 along Z */
  float fetch;     /* metres of open water for wind waves, positive with wind */
} cw_river_desc;

/* An elliptical obstruction in Water3D local XZ metres. The yaw rotates
 * the half axes about +Y in radians. Blockage is the fraction of the
 * water column displaced inside its footprint, from 0 to 1. */
typedef struct cw_river_obstacle {
  float x, z, half_x, half_z, yaw, blockage;
} cw_river_obstacle;

typedef struct cw_river_sample {
  float depth, bed_change; /* metres, positive change means deposition */
  t3_vec3 current;         /* world metres per second, excludes orbital velocity */
  float suspended[3];     /* equivalent thickness in metres, silt, sand, gravel */
  float blockage;        /* cell-averaged fractional obstruction */
} cw_river_sample;

typedef struct cw_river_stats {
  uint64_t steps;                 /* completed 8 Hz hydraulic updates */
  double bed[3], suspended[3], exported[3]; /* cubic metres per grain */
  float max_speed, max_flux_error, turbidity;
  uint32_t hash;                  /* field fingerprint for replay comparisons */
} cw_river_stats;

/* Attach a new field, copying the depths, or pass NULL to restore authored water.
 * Invalid input leaves the old field intact. The tree advances it at fixed ticks. */
bool cw_water_set_river(cw_node water, const cw_river_desc *desc);
/* Change the discharge without resetting the bed. Returns false on invalid input. */
bool cw_water_set_discharge(cw_node water, float cubic_metres_per_second);
/* Replace the full obstacle set and reroute discharge immediately. A count
 * of zero clears it. Rejects invalid inputs or a fully closed section
 * without changing the field. Keeps bed geometry and sediment inventory. */
bool cw_water_river_obstacles(cw_node water, const cw_river_obstacle *obstacles, int count);
/* Sample the current field in world coordinates. False outside, over dry
 * cells or in fully obstructed cells. Depth always measures to the bed. */
bool cw_water_river_at(cw_node water, float x, float z, cw_river_sample *out);
/* Relax a swimmer's horizontal world velocity toward the current plus the
 * desired stroke (world axes, m/s relative to water). Response is the time
 * constant in seconds. Leaves Y and dry swimmers alone. Returns true in water
 * for positive finite response and dt. Use a zero stroke to drift. */
bool cw_water_swim_velocity(cw_node water, float x, float z, t3_vec3 stroke,
                            float response, float dt, t3_vec3 *velocity);
/* Read the most recent sediment budget, flux error and replay fingerprint. */
bool cw_water_river_stats(cw_node water, cw_river_stats *out);
/* Four directional bands of a fetch-limited wind spectrum. Returns calm water
 * for zero wind or invalid parameters. Uses the same CPU and GPU wave basis. */
cw_waves cw_water_wind_spectrum(float wind, float heading, float fetch);

/* Where the surface point that rests at (x0, z0) is at time t: out[0..2] =
 * its displaced local position (x, height, z). out_normal (may be NULL):
 * the surface's unit normal there. Deterministic (cw_sin / cw_cos, phases
 * reduced in double). */
void cw_waves_displace(const cw_waves *w, float x0, float z0, double t, float out[3], float out_normal[3]);
/* The surface's height above the rest level over the local point (x, z) at
 * time t. Gerstner waves move points sideways too, so this finds the rest
 * point that lands on (x, z) first (four fixed-point steps, converged to
 * well under a millimetre for steepness below 1). Deterministic. */
float cw_waves_height(const cw_waves *w, float x, float z, double t);

/* What the water is doing at a world point. */
typedef struct cw_water_sample {
  float height;      /* world y of the surface over (x, z) */
  t3_vec3 normal;    /* world, unit */
  t3_vec3 velocity;  /* the water's own velocity there (m/s, world): wave orbit plus river current */
} cw_water_sample;

/* The tree's first Water3D (null when it has none). O(1) after the first call per tree. */
cw_node cw_water_find(cw_tree *t);
/* The time the waves of a Water3D are at now, in seconds: its tree's fixed
 * ticks x the fixed dt + time_offset. 0 for a null node. */
double cw_water_time(cw_node water);
/* The surface's world height over world (x, z) at time t (cw_water_time
 * for now). Outside the rectangle the waves continue (open sea). The rest
 * level when water is not a Water3D. Deterministic. */
float cw_water_height_at(cw_node water, float x, float z, double t);
/* Height, normal and water velocity at world (x, z), time t. False (out
 * zeroed but for a flat normal) when water is not a Water3D. Deterministic. */
bool cw_water_sample_at(cw_node water, float x, float z, double t, cw_water_sample *out);
/* Gerstner waves only. Use cw_water_sample_at for the full ocean surface. */
bool cw_water_get_waves(cw_node water, cw_waves *out);

/* The caustics the surface draws on the floor, for a part that draws the same light on what is under the water
 * (a hull, legs). tile: the caustic tile, RGBA8, repeating, mipmapped (R the sharp web, G a soft copy, each stored
 * as a quarter: multiply by 4); tile_metres: one tile's size; clock: the surface's foam clock (s, mod 1000), which
 * scrolls the two copies; strength: the caustics property, 0 under Medium; sun: the world direction toward the
 * light the water takes as its sun. The floor's recipe, at a point P under the surface by depth (m):
 *   q = (P.xz + sun.xz / max(sun.y, 0.3) * depth * 0.75) / tile_metres
 *   k1 = tile(q + (0.013, 0.007) * clock).rg, k2 = tile(q * 1.31 + (0.41, 0.17) - (0.006, 0.011) * clock).rg
 *   soft = smoothstep(0.5, 4, depth), kc = dot(min(k1, k2), (1 - soft, soft)) * 4
 *   fade = smoothstep(0.02, 0.5, depth) * exp(-depth * 1.6 / clarity) * smoothstep(0, 0.25, sun.y)
 *   light = 1 + strength * fade * (kc * 2.2 - 1)
 * False (out zeroed) for a node that is not a Water3D or before its first draw made the tile. The texture is the
 * water's: do not release it. */
typedef struct cw_water_caustics_info {
  struct t3_texture *tile;
  float tile_metres;
  float clock;
  float strength;
  t3_vec3 sun;
} cw_water_caustics_info;
/* Fills out with the caustics of a Water3D (above): false and zeroed for a non-Water3D or before its first draw. */
bool cw_water_caustics(cw_node water, cw_water_caustics_info *out);

/* A map of how free the waves are (0..1, nx x nz floats, row z, col x, over
 * the node's rectangle, clamped at its edge): each wave's height there is
 * multiplied by 1 + (mask - 1) * wave_shelter[i]. So the same swell can be
 * full height on the open sea and gone inside a harbour, with the local chop
 * untouched. The drawn surface and cw_water_height_at / cw_water_sample_at /
 * Buoyancy3D read the same bilinear map: deterministic, and they agree. Keep
 * it smooth: the normal ignores its slope. The map is copied. NULL removes it. */
void cw_water_set_wave_mask(cw_node water, const float *mask, int nx, int nz);

/* Leave a node's tree out of the water's refraction (at most 16 nodes): for what
 * must not show through the surface at all. Floating craft and riders belong IN the
 * refraction: it is clipped at the highest the waves reach, so their part under the
 * moving surface shows through it (a point above the surface is never shown as under
 * it), and hiding them cuts them off at the line. The reflection still has them. */
void cw_water_refraction_hide(cw_node water, cw_node n);

/* Supply a procedural lakebed instead of baking static shapes. Copies metres
 * below rest level (0 for land, maximum 65504), +X fastest from the -X,-Z
 * corner, sampled at cell centres. The longer axis has floor_map_size cells
 * (2..512), the other ceil(size ratio times that), minimum two. Invalid
 * dimensions, depths or a river leave the floor unchanged and return false.
 * cw_water_rebake_floor replaces this map with the next physics bake. */
bool cw_water_set_floor_depth(cw_node water, const float *metres, int nx, int nz);

/* The water's baked floor: metres of water over the floor at world (x, z)
 * at rest (0 where the floor is land or above the rest level; a large value
 * where the map has no floor or the point is outside it). Deterministic: it
 * comes from physics ray casts, never from the GPU. 1e6 for a null or
 * unbaked water. */
float cw_water_floor_depth_at(cw_node water, float x, float z);
/* Bake the floor map again (the static shapes changed). Done on the next
 * frame. */
void cw_water_rebake_floor(cw_node water);

/* ── interactive ripples ──────────────────────────────────────────────────
 * Water3D keeps a height field of small ripples (ripple_cells, ripple_size,
 * ripple_center) that is drawn as a bent normal and foam. A splash, a wake or
 * rain writes into it, it spreads and fades on the fixed clock. All + - * and
 * integer hashes in a fixed order: the same bits on every host. It is a look,
 * not a gameplay height: bodies float on the Gerstner and optional spectral waves. */
/* A round dent of "depth" metres at the centre and "radius" metres wide at
 * world (x, z), with "foam" (0..1) left on it; it spreads out as a ring. A
 * deep enough one (splash_fx_min) also restarts the next particle emitter of
 * the splash_fx pool at the surface. No-op without a ripple grid. */
void cw_water_splash(cw_node water, float x, float z, float radius, float depth, float foam);
/* Pass world velocity (vx, vz) once per fixed tick to place the trough
 * and foam along the body path. The caller sets depth and foam directly.
 * Buoyancy3D scales its automatic wake by speed relative to the river. */
void cw_water_wake(cw_node water, float x, float z, float vx, float vz, float radius, float depth, float foam);
/* Horizontal sheet leaving a lip above a flat pool. Positions are world
 * metres, horizontal speed 0.01..200 m/s, drop 0..1000 m (positive),
 * width 0.01..100 m, discharge 0..10000 m^3/s. Wind is in world m/s. */
typedef struct cw_waterfall {
  t3_vec3 lip;
  float vx, vz, pool_y, width, discharge;
  float wind_x, wind_z;
  uint32_t seed;
} cw_waterfall;
typedef struct cw_waterfall_impact {
  t3_vec3 center, velocity; /* ballistic impact and incoming m/s */
  float flight, thickness; /* seconds to pool and sheet thickness there in metres */
  float spray_speed, mist_speed; /* upper launch speeds, m/s */
} cw_waterfall_impact;
/* Evaluate the sheet without a scene or ripple grid. Invalid descriptors
 * return false without changing out. Zero discharge gives a dry trajectory. */
bool cw_waterfall_evaluate(const cw_waterfall *fall, cw_waterfall_impact *out);
/* Apply once per fixed tick. Moves water within the ripple grid without
 * adding river discharge. Optional spray and mist are upright GPUParticles3D
 * in world coordinates, with spherical emission and local_coords off.
 * Zero flow stops new emission. Invalid descriptors have no effect. */
void cw_waterfall_step(cw_node water, const cw_waterfall *fall, cw_node spray, cw_node mist);

/* Horizontal propeller wash. Position is world XZ, depth below the
 * resting surface in metres, radius 0.01..100 m. The velocity is the
 * water jet (opposite thrust), up to 200 m/s. Swirl ranges from -1 to 1. */
typedef struct cw_propeller_jet {
  float x, z, depth, radius;
  float vx, vz, swirl;
  uint32_t seed; /* surface turbulence only */
} cw_propeller_jet;
/* Local velocity induced at a world XZ point and depth in metres. Returns
 * zero outside the jet or for invalid inputs. Independent of ripple LOD. */
t3_vec3 cw_water_jet_velocity(const cw_propeller_jet *jet, float x, float z, float depth);
/* Apply a propeller's surface displacement and foam (0..1) to the active
 * ripple grid once per fixed tick. A deeply submerged jet leaves no trail. */
void cw_water_propeller(cw_node water, const cw_propeller_jet *jet, float foam);

/* Where something stands through the surface at world (x, z) (a leg, a hull,
 * a post; radius its half width at the line, metres), moving at (vx, vz) m/s:
 * call once per fixed tick while it does. Writes into the collar layer the collar
 * real water makes there: a thin ring of bubbles hugging its side (about 7 cm
 * round a leg, 13 to 20 cm round a hull, wider with speed), faint round a still
 * object (a meniscus), thick round a moving one and thickest ahead of it. foam
 * (0..1) is the bubbles' amount. A moving body's bow wave and trough are its
 * wake's (cw_water_wake). The ring is drawn on the water beside the
 * object only: over what shows through the surface in front of it the foam
 * stands back, so the line stays the water's own transparency. No-op without
 * the collar layer. */
void cw_water_collar(cw_node water, float x, float z, float radius, float vx, float vz, float foam);
/* Keep the ripple grid around world (x, z): the grid and what is on it move by
 * whole cells so the ripples stay where they are in the world, and cells
 * coming in are flat (the collar layer follows the same point by its own
 * cells, until cw_water_collar_follow places it). Call it from fixed_update with simulation values, so the
 * field stays the same bits on every host. This is how a small, sharp grid
 * covers a course much larger than itself. */
void cw_water_ripple_follow(cw_node water, float x, float z);
/* Keep the collar layer around world (x, z) instead (a grid that follows a
 * point ahead of a fast craft leaves the craft itself near the collar layer's
 * edge): call it each fixed tick with the player's own position. Once called,
 * cw_water_ripple_follow moves the grid only. */
void cw_water_collar_follow(cw_node water, float x, float z);
/* The ripple height in metres over world (x, z) (0 outside the grid). */
float cw_water_ripple_at(cw_node water, float x, float z);
/* A hash of the ripple field (heights and foam): the cross-host test. 0 without a grid. */
uint32_t cw_water_ripple_hash(cw_node water);

/* Last frame's numbers for a tree's water. */
typedef struct cw_water_stats {
  int surfaces;           /* Water3D nodes drawn */
  int reflection_w, reflection_h; /* reflection target (0 when off) */
  int refraction_w, refraction_h; /* refraction target (0 when off; SCREEN: the view, the copy's size) */
  int triangles;          /* of the surfaces' grids */
  int buoyant;            /* Buoyancy3D nodes that pushed last tick */
  int underwater;         /* 1 when the last frame was drawn from under a Water3D's surface (its fog, caustics, waterline) */
  float see_light;        /* 0..1: the light reaching the last surface drawn, which scales what shows through it (see_through) */
  int sun_light;          /* 1 when the last surface drawn was lit by a scene light (Water3D sun, else the first DirectionalLight3D): no ProceduralSky */
  int hidden;             /* Water3D nodes hidden by themselves or an ancestor: no surface, reflection, refraction, underwater pass or ripples */
  int flat_normal;        /* Water3D nodes drawn with a flat normal map: their normal_map is still loading or did not load (logged once) */
  int collar_cells;       /* the last surface drawn's collar layer: cells across (0: none) */
  int collar_awake;       /* 1 when that layer holds bubbles (something wrote into it and they have not faded) */
  float collar_foam;      /* the most bubbles on that layer (0..1, cw_water_collar) */
  int refraction_screen;  /* 1 when the last surface drawn read the SCREEN refraction (a copy of the scene pass), 0 PLANAR or off */
  int refraction_sharp;   /* the meshes crossing the last surface drawn that its PLANAR refraction drew at the view's size (refraction_sharp), 0 none */
} cw_water_stats;
/* Zeroed when t is NULL or has no water. */
void cw_water_get_stats(cw_tree *t, cw_water_stats *out);

#ifdef __cplusplus
}
#endif
#endif
