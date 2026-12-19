/* cartwheel world streaming: a big world cut into square cells that load,
 * activate, deactivate and unload around the player while the game runs,
 * with no loading screen.
 *
 * ── cells ──────────────────────────────────────────────────────────────
 * The world is a cells_x x cells_z grid of cell_size metre squares on the XZ
 * plane, cell (0, 0)'s min corner at `origin`. Cell (cx, cz) has id
 * cz * cells_x + cx and, when path_format is set, one file of its own
 * (snprintf(path, path_format, cx, cz)): one file per cell, so a lazily
 * loaded web cart waits on one cell at most. A ".zst" / ".lz4" suffix
 * decompresses on the job pool (cartwheel/resource.h). Only enabled cells need files.
 * A cell_enabled callback can omit empty areas.
 *
 * A cell moves through:
 *   NONE      not wanted
 *   LOADING   its file is loading (cw_res_load_async_ex, nearest first)
 *   LOADED    on_load ran (on the main thread, from cw_stream_frame, at
 *             most prepare_per_frame cells a frame): what is only drawn
 *             (meshes, terrain, scatter) exists and shows
 *   ACTIVE    on_activate ran (from cw_stream_tick): what the simulation
 *             sees (bodies, navmesh tiles, entities) exists
 * and back down: on_deactivate (tick) then on_unload (tick), after which
 * the file is released (cw_res_set_residency_budget can keep it cached).
 *
 * ── sources and radii ──────────────────────────────────────────────────
 * Sources (the player, the camera, a remote player) say where cells are
 * needed. A cell is wanted LOADED while its square comes within
 * load_radius of a source (horizontal distance, the nearest point of the
 * square), and ACTIVE within active_radius of a simulation source. Hysteresis: a
 * cell leaves a set only once it is farther than radius + hysteresis, so a
 * player on a border does not make cells thrash. Loads start nearest first
 * (source priority, then distance, then id), at most max_requests_per_tick
 * a tick plus mandatory activations.
 *
 * ── determinism ────────────────────────────────────────────────────────
 * What the simulation sees changes only in cw_stream_tick (call it from
 * fixed_update), from sources and the partition filter. Cells activate and
 * deactivate in cell id order on the tick their distance says, whatever the
 * disk, the network or the job pool did. When a cell must activate and its
 * file has not arrived (or on_load has not run), the tick waits for it: a
 * STALL, counted in the stats (stalls, stall_ms). That keeps every host
 * identical; size load_radius from your IO so stalls never happen
 * (load_radius - active_radius is the distance the source travels while a
 * cell loads). activation_hash folds every (tick, cell, on/off) event: equal
 * hashes mean equal activation histories.
 *
 * ── large worlds: the floating origin ──────────────────────────────────
 * Positions far from the origin lose float precision (at 8 km a float
 * steps 1 mm; at 100 km, 8 mm, and the camera shakes). The stream keeps a
 * LOCAL origin in double precision: everything the game simulates and draws
 * lives in local float coordinates near it, and world positions are
 * cw_dvec3. When the first simulation source gets farther than rebase_distance from
 * the local origin (horizontally), cw_stream_tick moves the origin by whole
 * cells toward it (shift = a whole number of cells, so a power-of-two
 * cell_size keeps every shifted coordinate exact where precision allows),
 * then calls on_rebase with the shift: move your bodies
 * (cw_world3d_shift_origin) and objects by -shift. Cells get on_cell_rebase
 * with their new local origin. It happens on a tick the sources decide, so
 * it is deterministic. Rendering is camera-relative as a result: the camera
 * and everything near it are near the local origin.
 *
 * Threads: main thread only. Callbacks run on the main thread.
 * Memory: CW_MEM_GAME for the live set and candidate scratch space. */
#ifndef CW_STREAM_H
#define CW_STREAM_H

#include "base.h"
#include "resource.h"
#include "three.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct cw_dvec3 { double x, y, z; } cw_dvec3;

typedef struct cw_stream cw_stream;

/* A world position kept as a grid address and metres from that cell's
 * minimum corner. offset.y is relative to the grid's fixed origin.y.
 * Cell coordinates may be outside the playable rectangle. */
typedef struct cw_stream_position {
  int32_t cx, cz;
  cw_dvec3 offset;
} cw_stream_position;

typedef enum {
  CW_CELL_NONE,
  CW_CELL_LOADING,
  CW_CELL_LOADED,
  CW_CELL_ACTIVE,
} cw_cell_state;

/* What a callback gets about a cell. */
typedef struct cw_stream_cell {
  int cx, cz;
  int id;              /* cz * cells_x + cx */
  cw_dvec3 origin;     /* world position of the cell's min corner (y = the stream's origin.y) */
  t3_vec3 local;       /* the same in local coordinates (cw_stream_to_local) */
  cw_res res;          /* its file: READY (or FAILED: the log says why); null without path_format */
  void *data;          /* what on_load returned */
} cw_stream_cell;

typedef struct cw_stream_desc {
  int cells_x, cells_z;      /* positive dimensions, at most INT32_MAX cells in total */
  double cell_size;          /* metres; a power of two keeps origin shifts exact: 512 */
  cw_dvec3 origin;           /* world position of cell (0, 0)'s min corner */
  const char *path_format;   /* "world/c_%d_%d.cell.zst" (cx, cz); NULL = cells without files */
  cw_res_type cell_type;     /* 0 = from the path's extension */
  float load_radius;         /* metres: 1500 */
  float active_radius;       /* metres (<= load_radius): 600 */
  float hysteresis;          /* metres: 0 = cell_size / 4 */
  int max_requests_per_tick; /* 0 = 8 */
  int prepare_per_frame;     /* on_load calls per cw_stream_frame: 0 = 1 */
  int res_lane;              /* cw_res lane of cell files: 0 */
  double rebase_distance;    /* metres: 0 = never move the origin */
  /* callbacks (main thread; any may be NULL) */
  void *(*on_load)(cw_stream *s, const cw_stream_cell *c, void *user);   /* returns the cell's data */
  void (*on_unload)(cw_stream *s, const cw_stream_cell *c, void *user);
  void (*on_activate)(cw_stream *s, const cw_stream_cell *c, void *user);
  void (*on_deactivate)(cw_stream *s, const cw_stream_cell *c, void *user);
  void (*on_rebase)(cw_stream *s, t3_vec3 shift, void *user);            /* before the cells' on_cell_rebase */
  void (*on_cell_rebase)(cw_stream *s, const cw_stream_cell *c, void *user); /* every LOADED / ACTIVE cell, id order */
  /* optional: is on_load's work done (a terrain set's background build: cw_terrain_set_ready)?
   * With wait, finish it now and return true. A cell counts as LOADED only once this says so, and a
   * cell that must activate while still preparing makes the tick wait (a stall). Polled each frame. */
  bool (*cell_ready)(cw_stream *s, const cw_stream_cell *c, bool wait, void *user);
  void *user;
  /* Optional deterministic partition filter. Evaluate from fixed-tick
   * state only. False drops even an active cell on the next tick. */
  bool (*cell_enabled)(int cx, int cz, void *user);
  int max_prefetch_cells; /* total speculative cells across all sources, 0 = 8 */
} cw_stream_desc;
/* The defaults noted above (grid and callbacks empty). */
cw_stream_desc cw_stream_default_desc(void);

/* NULL (logged) for an empty or oversized grid or radii out of order. */
cw_stream *cw_stream_create(const cw_stream_desc *d);
/* Deactivates and unloads every cell (id order), releases their files. */
void cw_stream_destroy(cw_stream *s);

/* ── sources ────────────────────────────────────────────────────────── */
/* A source at world position p; returns its index. Higher priority loads
 * first. The oldest simulation source drives the origin. At most 8. */
int cw_stream_source_add(cw_stream *s, cw_dvec3 p, int priority);
/* Moves source src to world position p (call before cw_stream_tick). */
void cw_stream_source_move(cw_stream *s, int src, cw_dvec3 p);
/* The same from local coordinates (what physics and the scene use). */
void cw_stream_source_move_local(cw_stream *s, int src, t3_vec3 p);

/* Like source_add and source_move, without forming an absolute world
 * coordinate. Invalid input returns -1 or false and leaves sources alone. */
int cw_stream_source_add_position(cw_stream *s, cw_stream_position p, int priority);
/* Move a live source by cell address. False leaves the position unchanged. */
bool cw_stream_source_move_position(cw_stream *s, int src, cw_stream_position p);
/* Carry offsets across cell boundaries. On failure (non-finite offset or
 * address outside int32 range) the original is unchanged. */
bool cw_stream_normalize(const cw_stream *s, cw_stream_position *p);
/* Convert local floats to a persistent cell address without adding the
 * large world origin. Returns false when the address cannot be represented. */
bool cw_stream_position_from_local(const cw_stream *s, t3_vec3 local, cw_stream_position *out);
/* Subtract integer cell addresses before rounding the result to floats. */
t3_vec3 cw_stream_position_to_local(const cw_stream *s, cw_stream_position p);
/* A visual-only source loads and prepares cells without activating them
 * or driving the floating origin. Default false. Changes take effect on
 * the next tick. Returns false for an invalid or removed source. */
bool cw_stream_source_set_visual_only(cw_stream *s, int src, bool visual_only);
/* Extrapolate this source by at most one load radius using its last
 * fixed-tick displacement. Zero disables prediction. Extra cells use
 * spare requests only and never activate until a real source approaches. */
bool cw_stream_source_predict(cw_stream *s, int src, int ticks);
/* Retire a player or camera. The next tick recomputes coverage. The
 * oldest simulation source drives rebasing. Removed indices can be reused. */
bool cw_stream_source_remove(cw_stream *s, int src);

/* ── per tick and per frame ─────────────────────────────────────────── */
/* fixed_update: rebase when due, then decide the wanted sets from the
 * sources, deactivate and unload what left them, start loads, and activate
 * (in id order) what entered the active set, waiting for any cell not loaded
 * yet. Cost: O(cells within the radii) plus the callbacks. */
void cw_stream_tick(cw_stream *s);
/* Every frame (before drawing): on_load for cells whose file is ready, at
 * most prepare_per_frame, nearest first. */
void cw_stream_frame(cw_stream *s);

/* ── queries ────────────────────────────────────────────────────────── */
cw_cell_state cw_stream_cell_state(const cw_stream *s, int cx, int cz); /* NONE outside the grid */
void *cw_stream_cell_data(const cw_stream *s, int cx, int cz);          /* on_load's result, NULL when not LOADED */
/* The cell containing a world position (false outside the grid). */
bool cw_stream_cell_at(const cw_stream *s, cw_dvec3 p, int *cx, int *cz);
/* The desc it was made with, defaults filled in (hysteresis, request and prepare limits). */
const cw_stream_desc *cw_stream_get_desc(const cw_stream *s);

/* ── coordinates ────────────────────────────────────────────────────── */
cw_dvec3 cw_stream_origin(const cw_stream *s); /* world position of local (0, 0, 0) */
/* World (double) to local (float, relative to the local origin): what physics and three.c use. */
t3_vec3 cw_stream_to_local(const cw_stream *s, cw_dvec3 world);
/* Local to absolute world. For offsets smaller than the precision of a
 * double at that origin, use cw_stream_position_from_local. */
cw_dvec3 cw_stream_to_world(const cw_stream *s, t3_vec3 local);

typedef struct cw_stream_stats {
  int prefetching; /* current cells ahead of all actual sources */
  uint64_t prefetched, prefetch_hits, prefetch_ready, prefetch_dropped;
  int peak_cells;                    /* most simultaneous cell records */
  int loading, loaded, active;      /* cells now (active cells are loaded too) */
  uint64_t loads, activations, deactivations, unloads; /* so far */
  int start_cells;                  /* cells the first tick activated (waiting for them: the start position's load) */
  double start_ms;                  /* how long that took (wall clock) */
  int stalls;                       /* later activations that had to wait for their cell (should stay 0) */
  double stall_ms, stall_ms_max;    /* wall clock spent waiting (reported, never fed back) */
  double prepare_ms_max;            /* the longest on_load so far (wall clock) */
  int rebases;
  uint64_t activation_hash;         /* FNV-1a 64 over (tick, cell id, on/off) events */
  uint64_t ticks;
} cw_stream_stats;
/* The counters now (zero for NULL). Cost: O(live cells). */
void cw_stream_get_stats(const cw_stream *s, cw_stream_stats *out);


/* Paged static meshes produced by tools/geometry-pages.mjs. The root has
 * a coarse fallback per region. Refinements use lane 1 of the resource
 * loader. Update once on the main thread before drawing all views. */
typedef struct cw_geometry_stream cw_geometry_stream;
typedef struct cw_geometry_stream_stats {
  int regions, visible, refined, pending, limited;
  size_t root_bytes, detail_bytes, pending_bytes;
  uint64_t requests, installs, evictions, cancelled, failures;
  float peak_error_px;
  int ahead;          /* refined regions visible only to forecast cameras */
  int pending_ahead;  /* forecast reads included in pending */
  int placements;      /* region copies, including repeated scene nodes */
  int batches;         /* spatially grouped instanced meshes */
  uint64_t batch_tests, placement_tests; /* sphere tests across all views this update */
} cw_geometry_stream_stats;

/* Synchronously open the root and retain the material. NULL on an invalid
 * root. detail_budget counts encoded bytes for both resident and pending
 * detail pages, separate from roots, resource cache and GPU driver overhead.
 * Zero keeps only the roots. max_pending bounds parallel reads (1..256). */
cw_geometry_stream *cw_geometry_stream_open(const char *path, t3_material *material, size_t detail_budget, int max_pending);
/* Open a packed scene with a borrowed table indexed by GLB material index.
 * Meshes retain selected materials. Missing entries and unassigned primitives
 * use fallback. A missing material without a fallback fails the entire open.
 * The single-material open also accepts scenes and overrides every material. */
cw_geometry_stream *cw_geometry_stream_open_scene(const char *path, t3_material *const *materials, int material_count,
                                                 t3_material *fallback, size_t detail_budget, int max_pending);
/* Like open_scene, grouping nearby static copies into instanced meshes.
 * max_instances (2..1024) bounds each batch. Include instanced shader
 * variants. Transparent materials and regions with mirrored, singular or
 * sheared placements keep individual meshes. Child order may change. */
cw_geometry_stream *cw_geometry_stream_open_batched(const char *path, t3_material *const *materials, int material_count,
                                                   t3_material *fallback, size_t detail_budget, int max_pending,
                                                   int max_instances);
/* Borrowed scene group. Attach it once and apply transforms to the group.
 * The stream owns its children and detaches the group at destruction. */
t3_object *cw_geometry_stream_group(cw_geometry_stream *s);
/* Triangle count of the currently selected pages across all placements,
 * before culling. Includes offscreen regions, counts each instance and
 * excludes hidden fallback pages. Constant time. Returns zero for NULL. */
uint64_t cw_geometry_stream_triangles(const cw_geometry_stream *s);
/* Delay coarsening a visible region until the coarser error is at most
 * (1 - margin) times the pixel target. Retain resident or pending detail
 * only from spare budget. Zero disables this (default). Returns false for
 * NULL or a margin outside [0,1), leaving the previous setting unchanged. */
bool cw_geometry_stream_set_hysteresis(cw_geometry_stream *s, float margin);
/* Request detail for visible regions in projected error order. A miss draws
 * a resident fallback. Failed pages are skipped until the stream reopens.
 * Returns the latest snapshot, or zeros on invalid arguments. */
cw_geometry_stream_stats cw_geometry_stream_update(cw_geometry_stream *s, t3_camera *camera, int viewport_height, float error_px);
typedef struct cw_geometry_view {
  t3_camera *camera;
  int viewport_height; /* pixels in this view */
  bool prefetch;       /* prepare offscreen regions with spare capacity */
} cw_geometry_view;
/* Update all views together under one detail budget and read limit. Regions
 * count once, using the largest projected error among views that see them.
 * Forecast views never raise the detail requested by a live camera. Their
 * reads and detail count against the same limits. visible, refined, limited
 * and peak_error_px describe live views only.
 * A missing view, nonpositive count or height, or invalid error returns
 * zeros without changing requests. The array is borrowed for this call. */
cw_geometry_stream_stats cw_geometry_stream_update_views(cw_geometry_stream *s, const cw_geometry_view *views,
                                                        int count, float error_px);
/* Drop pending requests, detach the group and release all owned geometry. */
void cw_geometry_stream_close(cw_geometry_stream *s);

/* An opaque sRGB texture from tools/texture-pages.mjs. A fixed square
 * atlas reserves slot zero for a complete low-resolution image. */
typedef struct cw_virtual_texture cw_virtual_texture;
typedef struct cw_virtual_texture_stats {
  int level, wanted, ready, pending;
  size_t atlas_bytes, table_bytes;
  uint64_t requests, installs, evictions, cancelled, failures;
  int ahead, pending_ahead; /* ready and pending tiles used only by forecasts */
  int retained;             /* resident parents kept during refinement */
} cw_virtual_texture_stats;
/* Apply cwvirtual to a lit material until close. Use 1..32 slots per
 * atlas side (maximum width 4096 texels) and 1..16 concurrent reads. */
cw_virtual_texture *cw_virtual_texture_open(const char *path, t3_material *material, int side, int max_pending);
/* Call before drawing. Pass the visible UV rectangle in [0,1] and its
 * pixel dimensions. Level zero is finest. Invalid input returns zeros. */
cw_virtual_texture_stats cw_virtual_texture_update(cw_virtual_texture *vt, float u0, float v0, float u1, float v1, int width, int height);
typedef struct cw_texture_view {
  float u0, v0, u1, v1;
  int width, height; /* projected pixel dimensions of this UV rectangle */
  bool prefetch;     /* request offscreen tiles only with spare capacity */
} cw_texture_view;
/* Submit all UV rectangles for one atlas before drawing. Overlaps share
 * tiles. A finer resident tile overrides its parent. level is the finest
 * requested live mip, wanted and ready exclude forecasts, pending includes
 * all reads. Invalid inputs return zeros without changing residency. */
cw_virtual_texture_stats cw_virtual_texture_update_views(cw_virtual_texture *vt, const cw_texture_view *views, int count);
/* Release requests and remove the surface from the material. */
void cw_virtual_texture_close(cw_virtual_texture *vt);

#ifdef __cplusplus
}
#endif
#endif
