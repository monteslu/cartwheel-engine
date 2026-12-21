/* gi_room: reflections and bounce light (cartwheel/gi.h). A room open at the
 * front: a red left wall, a green right wall, a polished dark floor running
 * out onto a porch, a chrome ball in the middle and a gold one on the porch,
 * a glowing cube circling the plinth. RoomProbe (box projected to the room's
 * walls, captured every other frame) makes the chrome and the floor reflect
 * the room as it is, the circling cube included; PorchProbe (captured once,
 * not box projected) covers the porch, and the two blend across the opening.
 * Bounce, a 5 x 3 x 5 LightProbeGrid3D baked at load with one bounce, lights
 * the room with what its walls throw back: the ceiling turns red by the red
 * wall and green by the green one. The PostProcess turns on screen-space
 * reflections (the floor mirrors the balls and the plinth standing on it) and
 * screen-space bounce light.
 *
 * GI_PROBES=0 turns both probes' intensity to 0 and GI_GRID=0 the grid's
 * (the gates' controls); GI_NONE=1 removes the probes and the grid and turns SSR
 * and SSGI off (the timing report's baseline). GI_SSGI=0 turns SSGI off (SSR stays on), GI_SSR=0 SSR, GI_SSAO=1 turns SSAO on, GI_AA=0 the FXAA off, GI_SSR_MASK=
 * "max,fade,near,far,edge" sets the reflection mask (ssr_max_roughness, ssr_rough_fade, ssr_fade_near,
 * ssr_fade_far, ssr_edge_fade). GI_SPLIT=1 duplicates the camera and GI_SPLIT=2 turns the right camera. GI_ONCE=1 captures RoomProbe
 * once, in the first frame, under CLUSTERED lighting with the sun's shadow in
 * three cascades and no sky: that one capture must see the room lit as GL's
 * does, cascades and atlas drawn (tests/gi-probe.mjs, GL against WebGPU).
 * GI_ONCE=every: the same lighting with RoomProbe left captured every other
 * frame. GI_ONCE=forward: the same with FORWARD lighting (the lamp three.c's
 * own light, the sun still in cascades), the reference a capture's lighting
 * is compared with. GI_SUN_CASCADES=n gives the sun
 * n cascades (30 m); GI_SUN_FIT=1 moves its one shadow map up the sun's ray and
 * widens it over the room (the default map starts at the light and leaves the
 * ceiling out); GI_MOVE_GOLD=1 slides the gold ball side to side (a moving caster in the sun's light); GI_NO_CEILING=1 takes the ceiling away so the sun reaches the
 * chrome ball's highlight point (tests/csm-specular.mjs). GI_SIGN=<n> lays an unlit mat (a MeshBasicMaterial, which
 * carries no gi part) on the polished floor in front of the chrome ball, drawn with render_order n against the floor's 0:
 * -1 before the floor, 1 after it (tests/gi-mrt-order.mjs: SSR's picture must not depend on it).
 *
 * Debug state: gi.tick, gi.probes, gi.captures (since the start), gi.bound
 * (the most probes one draw had bound last frame), gi.materials (materials
 * carrying the gi shading part); gi.ms_capture (GPU ms of the
 * "gi" pass: probe captures, grid updates and the G-buffer), gi.ms_ssr and
 * gi.ms_ssgi (those passes), and gi.ms_frame
 * (every pass), 16-frame averages (gi.ms_last: the gi pass's latest frame, not averaged), reported and never compared (natively,
 * with the timers on: CW_GPU_TIMERS=1). gi_room_perf is the same room at
 * 1280x720 for the timing report (tests/gi-perf.mjs).
 *
 * probe_filter_perf (GI_PROBE_PERF) is the room at 1920x1080 as a game with one polished steel ball would have it:
 * the porch probe, the grid, SSR and SSGI gone, RoomProbe at the ball (roughness 0.02) captured EVERY frame at 256
 * (tests/probe-filter-perf.mjs times its "gi" pass and its frame). Switches it reads every tick (the debug channel's
 * env request sets them on any host): PF_FILTER (GGX, FAST or MIRROR: the probe's filter), PF_EVERY (update_every),
 * PF_SPREAD (spread_filter 1/0), PF_SKY=1 (cull_mask 0: the faces draw only the sky, so the filter is most of the
 * capture), PF_RES (resolution). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/lighting.h"
#include "cartwheel/math.h"

#include "cartwheel/debug.h"
#include "cartwheel/gi.h"
#include "cartwheel/pipeline.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"

static int32_t tick, probes, captures, bound, materials;
static float ms_capture = -1, ms_ssr = -1, ms_ssgi = -1, ms_frame = -1, ms_gi_last = -1;
static bool move_gold;
static const char *filter_edit;
static int32_t atlas_draws, atlas_kept;
static t3_material *cutout; /* borrowed from the test plate */
static float camera_drift;
/* GI_ROOMS selects the two-room leakage check in tests/gi-rooms.mjs. */
static int rooms;
static const char *const grids[] = { "Room/Global", "Room/Left", "Room/Right" };
static int32_t face_allocations, face_total;
static int32_t blend_copies, reused, last_probe, peak_deferred, grid_budget, grid_counts[3];
static int32_t local_mode, queued, repeated, outside, remaining, refreshed, peak_refresh;
/* GI_WORLD_STATIC=1: the room is a static world (cw_render3d_set_world_static; 1, -1 refused): the engine's update of
 * the scene leaves it alone, and the moving spinner and gold ball (nodes) bring their own matrices up to date;
 * =2: eleven nodes inside the room are, each (the count taken) */
static int32_t world_static; /* GI_MOVE_GOLD: the gold ball slides side to side (a caster that moves under the sun) */

static cw_node node(const char *p) { return cw_node_get(cw_tree_root(cw_scene_app_tree()), p); }

#ifdef GI_PROBE_PERF
/* the probe's switches, applied when one changes */
static void probe_perf_switches(void) {
  static char last[160];
  char now[160];
  const char *f = cw_test_env("PF_FILTER"), *e = cw_test_env("PF_EVERY"), *sp = cw_test_env("PF_SPREAD"), *sky = cw_test_env("PF_SKY"),
             *res = cw_test_env("PF_RES");
  snprintf(now, sizeof now, "%s|%s|%s|%s|%s", f ? f : "", e ? e : "", sp ? sp : "", sky ? sky : "", res ? res : "");
  if (!strcmp(now, last)) return;
  memcpy(last, now, sizeof last);
  cw_node p = node("Room/RoomProbe");
  cw_node_set(p, "filter", cw_val_enum(f && *f ? f : "GGX"));
  cw_node_set(p, "update_every", cw_val_int(e && *e ? atoi(e) : 1));
  cw_node_set(p, "spread_filter", cw_val_bool(sp && !strcmp(sp, "1")));
  cw_node_set(p, "cull_mask", cw_val_int(sky && !strcmp(sky, "1") ? 0 : -1));
  cw_node_set(p, "resolution", cw_val_int(res && *res ? atoi(res) : 256));
}
#endif

/* Compare a local invalidation (1), manual refresh (2) and stale capture
 * (3). Lower the cap during spread jobs (4), or put the nearest probe
 * beyond the old 64-entry scheduling window (5). */
static cw_node layout_group, layout_region;
static int layout_mode;
static int32_t planar_views;
static int32_t first_capture = -1, peak_steps, peak_before, discarded;
static void count_capture(cw_node probe, bool before, void *user) {
  (void)user;
  if (layout_mode == 15 && !before && !queued && probe.id == cw_node_child(layout_group, 0).id) {
    cw_reflection_probe_update(probe);
    queued++;
  }
  if (!before || first_capture >= 0) return;
  for (int i = 0; i < cw_node_child_count(layout_group); i++)
    if (cw_node_child(layout_group, i).id == probe.id) first_capture = i;
}

static void setup_layout(void) {
  cw_node_free(node("Room/RoomProbe"));
  cw_node_free(node("Room/PorchProbe"));
  cw_node_free(node("Room/Bounce"));
  cw_reflection_layout l = { .size = {8,4,4}, .center = {0,2,1}, .spacing = 4, .blend_distance = 0.25f, .max_probes = 2 };
  if (layout_mode == 5)
    l = (cw_reflection_layout){ .size = {2,2,130}, .center = {0,2,-56}, .spacing = 2, .max_probes = 65 };
  layout_group = cw_reflection_probes_place(&l);
  for (int i = 0; i < cw_node_child_count(layout_group); i++) {
    cw_node p = cw_node_child(layout_group, i);
    cw_node_set(p, "resolution", cw_val_int(32));
    cw_node_set(p, "filter", cw_val_enum("FAST"));
    if (layout_mode == 4 || layout_mode == 12 || layout_mode == 13) {
      if (layout_mode == 13) cw_node_set(p, "spread_filter", cw_val_bool(true));
      cw_node_set(p, "update_mode", cw_val_enum("EVERY_N_FRAMES"));
      cw_node_set(p, "update_every", cw_val_int(4));
    }
    cw_reflection_probe_set_capture_hook(p, count_capture, NULL);
  }
  cw_node_add_child(node("Room"), layout_group);
  if (layout_mode == 7 || layout_mode == 8) {
    layout_region = cw_node_new("LightProbeRegion3D", "MovingRegion");
    cw_node3d_set_position(layout_region, (t3_vec3){-2,2,0});
    cw_node_set(layout_region, "reflections", cw_val_bool(true));
    cw_node_add_child(node("Room"), layout_region);
  }
  if (layout_mode >= 9 && layout_mode <= 11) {
    layout_region = cw_node_new("LightProbeRegion3D", "WallRegion");
    cw_node_set(layout_region, "reflections", cw_val_bool(true));
    if (layout_mode != 9) cw_node_set(layout_region, "track_emission", cw_val_bool(false));
    cw_node_add_child(node("Room/Left"), layout_region);
  }
  if (layout_mode != 4) cw_gi_set_reflection_budget(cw_scene_app_tree(), 1);
}

static void init(void *u) {
  (void)u;
  cw_debug_i32("gi.atlas_draws", &atlas_draws);
  cw_debug_i32("gi.atlas_kept", &atlas_kept);
  cw_debug_i32("gi.queued", &queued);
  cw_debug_i32("gi.repeated", &repeated);
  cw_debug_i32("gi.outside", &outside);
  cw_debug_i32("gi.remaining", &remaining);
  cw_debug_i32("gi.face_allocations", &face_allocations);
  cw_debug_i32("gi.face_total", &face_total);
  cw_debug_i32("gi.refreshed", &refreshed);
  cw_debug_i32("gi.peak_refresh", &peak_refresh);
  cw_debug_i32("gi.last_probe", &last_probe);
  cw_debug_i32("gi.peak_deferred", &peak_deferred);
  cw_debug_i32("gi.grid_budget", &grid_budget);
  cw_debug_i32("gi.blend_copies", &blend_copies);
  cw_debug_i32("gi.reused", &reused);
  cw_debug_i32("gi.global", &grid_counts[0]);
  cw_debug_i32("gi.left", &grid_counts[1]);
  cw_debug_i32("gi.right", &grid_counts[2]);
  cw_debug_i32("gi.planar_views", &planar_views);
  cw_debug_i32("gi.first_capture", &first_capture);
  cw_debug_i32("gi.peak_steps", &peak_steps);
  cw_debug_i32("gi.discarded", &discarded);
  cw_debug_i32("gi.peak_before", &peak_before);
  cw_debug_i32("gi.tick", &tick);
  cw_debug_i32("gi.probes", &probes);
  cw_debug_i32("gi.captures", &captures);
  cw_debug_i32("gi.bound", &bound);
  cw_debug_i32("gi.materials", &materials);
  cw_debug_f32("gi.ms_capture", &ms_capture);
  cw_debug_f32("gi.ms_ssr", &ms_ssr);
  cw_debug_i32("gi.world_static", &world_static);
  cw_debug_f32("gi.ms_ssgi", &ms_ssgi);
  cw_debug_f32("gi.ms_frame", &ms_frame);
  cw_debug_f32("gi.ms_last", &ms_gi_last);
}

/* Modes 18..20 move the same glowing mesh across the room. Compare
 * automatic tracking with stale light and explicit world boxes. */
static void emitter_box(float x) {
  cw_light_probe_grid_invalidate(node("Room/Bounce"), (t3_vec3){ x-0.6f, 0.5f, -1.55f },
                                                     (t3_vec3){ x+0.6f, 1.7f, -0.35f });
}

static void fixed_update(void *u, double dt) {
  (void)u;
  (void)dt;
  tick++;
  /* A cart receives its test environment on frame one, after cw_main. */
  if (tick == 2 && cw_test_env("GI_DOOR") && cw_scene_app_change_scene("rooms.cwscene", false))
    rooms = atoi(cw_test_env("GI_DOOR"));
  if (rooms) {
    if (rooms >= 67 && rooms <= 69) {
      if (tick == 1) {
        for (int i = 0; i < 3; i++) {
          cw_node grid = node(grids[i]);
          cw_node_set(grid, "update_mode", cw_val_enum("INCREMENTAL"));
          cw_node_set(grid, "probes_per_frame", cw_val_int(1));
          cw_node_set(grid, "cube_size", cw_val_int(i == 1 ? 16 : 8));
          if (i == 2) cw_node_set(grid, "depth_visibility", cw_val_bool(true));
        }
        if (rooms == 69) cw_gi_set_grid_budget(cw_scene_app_tree(), 1);
      }
      if (rooms == 68) {
        if (tick == 5 || tick == 9) cw_node_set(node(grids[1]), "cube_size", cw_val_int(tick == 5 ? 12 : 16));
        if (tick == 13) cw_node_set(node(grids[1]), "depth_visibility", cw_val_bool(true));
      }
      return;
    }
    if (rooms >= 56 && rooms <= 64) {
      /* A single cell spans both rooms. Keep probes forward of the cards. */
      cw_node grid = node("Room/Global");
      if (tick == 2) {
        cw_node_free(node("Room/Right"));
        if (rooms == 64) {
          cw_node left = node("Room/Left");
          cw_node_set(left, "blend_distance", cw_val_float(0.4f));
          cw_node3d_set_position(left, (t3_vec3){ -1.1f, 0, 0.7f });
        } else cw_node_free(node("Room/Left"));
        if (rooms == 62 || rooms == 63) {
          cw_node wall = node("Room/Divider");
          cw_node_set(wall, "size", cw_val_vec3(0.04f, 3, 10));
          cw_node3d_set_position(wall, (t3_vec3){ 0, rooms == 62 ? 1.5f : -1.5f, 0 });
        }
        cw_node3d_set_position(grid, (t3_vec3){ 0, 0, 0.8f });
        cw_node_set(grid, "size", cw_val_vec3(4, 2, 1.6f));
        cw_node_set(grid, "depth_visibility", cw_val_bool(rooms != 56 && rooms != 60));
        if (rooms == 58) cw_node_set(grid, "visibility_bias", cw_val_float(5));
        if (rooms == 61) cw_node_set(grid, "cube_size", cw_val_int(16));
      }
      if (rooms == 59 && (tick == 5 || tick == 8)) {
        cw_node_set(node("Room/Divider"), "visible", cw_val_bool(tick == 8));
        cw_light_probe_grid_rebake(grid);
      }
      if (rooms == 60 && (tick == 5 || tick == 8))
        cw_node_set(grid, "depth_visibility", cw_val_bool(tick == 5));
      return;
    }
    if (rooms >= 42 && rooms <= 55) {
      /* Move the white card through the boundary at x = -1 after baking.
       * Keep its visible surface and the capture positions fixed in depth. */
      if (tick == 2) {
        cw_node left = node("Room/Left");
        cw_node3d_set_position(left, (t3_vec3){ -2, 0, 0.7f });
        if (rooms != 42 && rooms != 50 && rooms != 55) cw_node_set(left, "blend_distance", cw_val_float(0.2f));
        if (rooms == 44) cw_node_free(node("Room/Global"));
        if (rooms == 45) {
          cw_node outer = node("Room/Global");
          cw_node_set(outer, "bounded", cw_val_bool(true));
          cw_node_set(outer, "size", cw_val_vec3(6, 2, 3));
        }
        if (rooms == 49 || rooms == 50) {
          cw_node_set(left, "probes", cw_val_vec3(3, 4, 2));
          cw_node_set(node("Room/Global"), "probes", cw_val_vec3(2, 3, 3));
        }
        if (rooms == 54 || rooms == 55) {
          cw_node_set(left, "probes", cw_val_vec3(3, 2, 3));
          cw_node_set(node("Room/Global"), "probes", cw_val_vec3(2, 4, 2));
        }
        if (rooms == 51) cw_node_set(left, "bake_per_frame", cw_val_int(1));
        if (rooms == 46) cw_node_free(left);
        if (rooms == 47) cw_node_set(left, "intensity", cw_val_float(0));
      }
      if (tick == 4) cw_node3d_set_position(node("Room/West"), (t3_vec3){ -1.02f, 0, -0.6f });
      if (tick == 6) cw_node3d_set_position(node("Room/West"), (t3_vec3){ -0.98f, 0, -0.6f });
      if (tick == 5 && (rooms == 52 || rooms == 53)) {
        cw_node_set(node(rooms == 52 ? "Room/Green" : "Room/Red"), "emissive", cw_val_color(0, 0, 2, 1));
        cw_light_probe_grid_rebake(node(rooms == 52 ? "Room/Global" : "Room/Left"));
      }
      if (tick == 7 && rooms == 48) cw_node_set(node("Room/Left"), "blend_distance", cw_val_float(0));
      return;
    }
    if ((rooms >= 24 && rooms <= 41) || rooms == 65 || rooms == 66 || (rooms >= 70 && rooms <= 74)) {
      cw_node grid = node("Room/Global");
      if (tick == 1) {
        if (rooms == 32 || rooms == 33) {
          /* A coarse fallback remains stationary for a one-cell step of the finer grid. */
          cw_node fine = node("Room/Left");
          cw_node_set(grid, "follow_camera", cw_val_bool(true));
          cw_node3d_set_position(grid, (t3_vec3){ 0, 0, -2.3f });
          cw_node_set(fine, "size", cw_val_vec3(4, 2, 3));
          grid = fine;
        } else cw_node_free(node("Room/Left"));
        cw_node_free(node("Room/Right"));
        if (rooms == 65 || rooms == 66) cw_node_set(grid, "depth_visibility", cw_val_bool(true));
        if (rooms >= 71) cw_node_set(grid, "follow_hysteresis", cw_val_float(0.125f));
        if (rooms == 34) cw_node_set(grid, "intensity", cw_val_float(0));
        cw_node_set(grid, "probes", cw_val_vec3(5, 3, 4));
        cw_node_set(grid, "follow_camera", cw_val_bool(true));
        cw_node_set(grid, "probes_per_frame", cw_val_int(3));
        cw_node3d_set_position(grid, (t3_vec3){ 0, 0, -2.3f });
        if (rooms >= 37 && rooms <= 39) {
          /* The east receiver straddles the advancing edge of this grid.
           * Mode 37 holds the prior lighting, 38 starts at the destination. */
          cw_node3d_set_position(grid, (t3_vec3){ -1.25f, 0, rooms == 37 ? 0.7f : -2.3f });
          if (rooms == 37) cw_node_set(grid, "follow_camera", cw_val_bool(false));
        }
        cw_gi_set_grid_budget(cw_scene_app_tree(), 10);
      }
      t3_vec3 eye = { 0, 0, 3 };
      if (rooms == 24 || rooms == 32 || rooms == 34 || ((rooms == 25 || rooms == 33) && tick >= 8)) eye.x = 1;
      if (rooms == 26 || (rooms == 27 && tick >= 8)) eye = (t3_vec3){ -1, 0.6f, 2.4f };
      if (rooms >= 70 && tick >= 8) {
        /* Straddle the midpoint, then cross the outer boundary and return. */
        eye.x = tick % 2 ? 0.49f : 0.51f;
        if (rooms >= 72 && tick == 10) eye.x = 0.625f;
        if (rooms == 72 && tick >= 16) eye.x = 1;
        if (rooms == 73 && tick >= 16) eye.x = 0.375f;
        if (rooms == 74) eye.x = 6;
      }
      if (rooms == 28) eye.x = tick * 0.02f;
      if (rooms == 29 && tick >= 8) eye.x = 6;
      if (rooms == 30 && tick == 8) eye.x = 1;
      if (rooms == 31 && tick >= 2) eye.x = 1;
      if (rooms == 35 && tick >= 8) eye.x = tick == 8 ? 1 : 2;
      if (rooms == 36) eye.x = 2;
      if (rooms == 37 || rooms == 38 || (rooms == 39 && tick >= 8)) eye.x = 1;
      if (rooms == 40 || rooms == 41 || rooms == 65 || rooms == 66) {
        /* Move +2, -1, +1 cells while crossing the divider. */
        eye = (rooms == 41 || rooms == 66) && tick < 8 ? (t3_vec3){ -1, 1, 2 } : (t3_vec3){ 1, 0, 3 };
      }
      cw_node3d_set_position(node("Room/Camera"), eye);
    }
    if (rooms >= 19 && rooms <= 23) {
      cw_node grid = node("Room/Global");
      if (tick == 1) {
        cw_node_free(node("Room/Left"));
        cw_node_free(node("Room/Right"));
        cw_node_set(grid, "bake_per_frame", cw_val_int(2));
      }
      if (rooms == 23 && (tick == 7 || tick == 9)) cw_node_set(grid, "visible", cw_val_bool(tick == 9));
      if (tick == ((rooms == 19 || rooms == 21) ? 1 : 8)) {
        if (rooms == 21 || rooms == 22) cw_node3d_set_scale(grid, (t3_vec3){ 0.3f, 1, 1 });
        else cw_node3d_set_position(grid, (t3_vec3){ -2.2f, 0, 0.7f });
      }
    }
    if ((rooms == 17 || rooms == 18) && tick == 8) {
      /* An emitter behind the camera turns blue. The left card can
       * receive the change only through the probes we update. */
      cw_node_set(node("Room/Red"), "emissive", cw_val_color(0, 0, 2, 1));
      cw_node grid = node("Room/Left");
      cw_node_set(grid, "update_mode", cw_val_enum("DIRTY"));
      cw_node_set(grid, "prioritize_camera", cw_val_bool(rooms == 18));
      cw_gi_set_grid_budget(cw_scene_app_tree(), 1);
      queued = cw_light_probe_grid_invalidate(grid, (t3_vec3){ -20, -20, -20 }, (t3_vec3){ 20, 20, 20 });
    }
    if (rooms >= 11 && rooms <= 16) {
      if (tick == 1 && rooms <= 14) cw_gi_set_grid_budget(cw_scene_app_tree(), 2);
      if (tick == 16) {
        for (int i = 0; i < 3; i++) {
          cw_node grid = node(grids[i]);
          if (rooms == 12 || rooms == 15) cw_light_probe_grid_rebake(grid);
          if (rooms == 13) cw_node_set(grid, "update_mode", cw_val_enum("INCREMENTAL"));
          if (rooms == 14 || rooms == 16) {
            cw_node_set(grid, "update_mode", cw_val_enum("DIRTY"));
            queued += cw_light_probe_grid_invalidate(grid, (t3_vec3){ -20, -20, -20 }, (t3_vec3){ 20, 20, 20 });
          }
        }
      }
      if (rooms == 15 && tick == 17) cw_light_probe_grid_rebake(node("Room/Right"));
      if (rooms == 12 && (tick == 17 || tick == 18)) cw_light_probe_grid_rebake(node("Room/Right"));
      if (rooms == 13 && tick == 23) cw_gi_set_grid_budget(cw_scene_app_tree(), 0);
    }
    if ((tick == 1 && rooms == 9) || (tick == 8 && rooms == 10)) {
      cw_node3d_set_position(node("Room/Left"), (t3_vec3){ 1.1f, 0, 0.7f });
      cw_node3d_set_position(node("Room/Right"), (t3_vec3){ -1.1f, 0, 0.7f });
    }
    if (tick == 1) {
      if (rooms == 8) cw_node_set(node("Room/Global"), "bounded", cw_val_bool(true));
      if (rooms == 1) cw_node_free(node("Room/Left"));
      if (rooms == 1 || rooms == 3 || rooms == 4) cw_node_free(node("Room/Right"));
      if (rooms == 4 || rooms == 5) cw_node_free(node("Room/Global"));
    }
    if (tick == 3 && rooms == 6) cw_node_set(node("Room/Right"), "visible", cw_val_bool(false));
    if (tick == 3 && rooms == 7) {
      cw_node3d_set_position(node("Room/West"), (t3_vec3){ 1, 0, -0.6f });
      cw_node3d_set_position(node("Room/East"), (t3_vec3){ -1, 0, -0.6f });
    }
    return;
  }
  const char *tracking = tick == 1 ? getenv("GI_DIRTY") : NULL;
  if (tracking && (atoi(tracking) == 6 || atoi(tracking) == 7)) {
    cw_node grid = node("Room/Bounce");
    cw_node_set(grid, "update_mode", cw_val_enum("DIRTY"));
    cw_node_set(grid, "track_lights", cw_val_bool(true));
    cw_node_set(grid, "probes_per_frame", cw_val_int(2));
    cw_node_set(node("Room/Lamp"), "range", cw_val_float(0.4f));
    cw_node3d_set_position(node("Room/Lamp"), (t3_vec3){ -2.9f, 2.9f, -2.9f });
  }
#ifdef GI_PROBE_PERF
  if (tick == 1) {
    cw_node_free(node("Room/PorchProbe"));
    cw_node_free(node("Room/Bounce"));
    cw_node_set(node("Room/Post"), "ssr", cw_val_bool(false));
    cw_node_set(node("Room/Post"), "ssgi", cw_val_bool(false));
    cw_node_set(node("Room/Chrome"), "roughness", cw_val_float(0.02f));
    cw_node p = node("Room/RoomProbe");
    cw_node_set(p, "origin_offset", cw_val_vec3(0, -0.9f, 0));
    cw_node_set(p, "update_mode", cw_val_enum("EVERY_N_FRAMES"));
  }
  probe_perf_switches();
#endif
  if (tick == 2) { /* the gate switches from frame 2, when every host has them (cw_test_env, cartwheel/debug.h) */
    if (cw_test_env("GI_LOD")) {
      cw_node vis = cw_node_new("VisibilityManager", "Vis");
      cw_node_set(vis, "lod", cw_val_bool(true));
      cw_node_set(vis, "lod_error_px", cw_val_float(0));
      cw_node_set(vis, "occlusion_cull", cw_val_bool(false));
      cw_node_set(vis, "impostors", cw_val_bool(false));
      cw_node_add_child(node("Room"), vis);
    }
    if (cw_test_env("GI_MATERIAL_SLOTS")) {
      /* One object, two independently named materials on its front face. */
      t3_geometry *g = t3_box_geometry_new(0.75f, 3, 0.2f, 1, 1, 1);
      for (int k = 0; k < g->group_count; k++) g->groups[k].material_index = 0;
      g->groups[4].count = 3;
      t3_geometry_add_group(g, g->groups[4].start + 3, 3, 1);
      t3_material *m[] = { t3_mesh_standard_material_new(0xf04c1d), t3_mesh_standard_material_new(0x205cfa) };
      m[0]->name = "Copper";
      m[1]->name = "Blue enamel";
      t3_mesh *tile = t3_mesh_new_multi(g, m, 2);
      t3_object_set_scale(tile, 2, 0.5f, 1);
      t3_object_set_rotation(tile, 0, 0.13f, 0);
      t3_object_set_position(tile, 0, 1.5f, 5);
      t3_object_add(cw_node3d_object(node("Room")), tile);
      t3_release(tile); t3_release(g); t3_release(m[0]); t3_release(m[1]);
    }
    const char *e = cw_test_env("GI_PROBES");
    if (e && !strcmp(e, "0")) {
      cw_node_set(node("Room/RoomProbe"), "intensity", cw_val_float(0));
      cw_node_set(node("Room/PorchProbe"), "intensity", cw_val_float(0));
    }
    e = cw_test_env("GI_NONE");
    if (e && !strcmp(e, "1")) {
      cw_node_free(node("Room/RoomProbe"));
      cw_node_free(node("Room/PorchProbe"));
      cw_node_free(node("Room/Bounce"));
      cw_node_set(node("Room/Post"), "ssr", cw_val_bool(false));
      cw_node_set(node("Room/Post"), "ssgi", cw_val_bool(false));
    }
    e = cw_test_env("GI_SSGI");
    if (e && !strcmp(e, "0")) cw_node_set(node("Room/Post"), "ssgi", cw_val_bool(false));
    e = cw_test_env("GI_SPLIT"); /* Change only the second view to test reflection isolation. */
    if (e && atoi(e)) {
      cw_node second = cw_node_new("Camera3D", "Second");
      cw_node_add_child(node("Room"), second);
      cw_node3d_set_position(second, (t3_vec3){ 0, 1.9f, 8.2f });
      cw_node3d_set_rotation(second, (t3_vec3){ -0.12f, atoi(e) == 2 ? 1.5f : 0, 0 });
      cw_node_set(second, "fov", cw_val_float(60));
      cw_node_set(second, "near", cw_val_float(0.1f));
      cw_node_set(second, "far", cw_val_float(80));
      cw_node cams[] = { node("Room/Camera"), second };
      cw_pipeline *pipeline = cw_pipeline_of(cw_scene_app_tree());
      cw_pipeline_split(pipeline, cams, 2);
      cw_pipeline_set_views_shared_post(pipeline, true);
    }
    if (cw_test_env("GI_ROUGH_FILTER")) cw_node_set(node("Room/Post"), "ssr_roughness_filter", cw_val_bool(true));
    e = cw_test_env("GI_ROUGH_SEAM");
    if (e) {
      /* Two flush panels, with the seam at the centre of the screen. */
      cw_node left = node("Room/Floor");
      cw_node right = cw_node_new("MeshInstance3D", "RightFloor");
      cw_node_add_child(node("Room"), right);
      cw_node_set(left, "size", cw_val_vec3(4.5f, 0.2f, 13));
      cw_node_set(right, "size", cw_val_vec3(4.5f, 0.2f, 13));
      cw_node3d_set_position(left, (t3_vec3){-2.25f, -0.1f, 2});
      cw_node3d_set_position(right, (t3_vec3){2.25f, -0.1f, 2});
      cw_node_set(right, "roughness", cw_val_float((float)atof(e)));
      cw_node_set(right, "metalness", cw_val_float(0.6f));
    }
    e = cw_test_env("GI_MARKER");
    if (e) {
      cw_node marker = node("Room/Spinner");
      cw_node3d_set_position(marker, (t3_vec3){ (float)atof(e), 0.65f, 4.2f });
      cw_node_set(marker, "size", cw_val_vec3(0.08f, 0.6f, 0.04f));
      cw_node_set(marker, "emissive", cw_val_color(8, 0, 5, 1));
      cw_node_set(marker, "cast_shadow", cw_val_bool(false));
    }
    e = cw_test_env("GI_PLANE");
    if (e) {
      cw_node post = node("Room/Post");
      cw_node_set(post, "ssr_planar_normal", cw_val_vec3(0, 1, 0));
      cw_node_set(post, "ssr_planar_distance", cw_val_float(atof(e)));
    }
    e = cw_test_env("GI_SPECULAR_AO");
    if (e) cw_node_set(node("Room/Post"), "ssr_specular_occlusion", cw_val_float(atof(e)));
    if (cw_test_env("GI_HISTORY_MOTION")) cw_node_set(node("Room/Post"), "ssr_object_motion", cw_val_bool(true));
    e = cw_test_env("GI_HISTORY");
    if (e) cw_node_set(node("Room/Post"), "ssr_history", cw_val_float((float)atof(e)));
    if (cw_test_env("GI_HIZ")) cw_node_set(node("Room/Post"), "ssr_hierarchical", cw_val_bool(true));
    e = cw_test_env("GI_SSR_QUALITY");
    if (e) cw_node_set(node("Room/Post"), "ssr_quality", cw_val_float((float)atof(e)));
    e = cw_test_env("GI_SSR_MASK"); /* "max,fade,near,far,edge": the PostProcess's reflection mask (tests/ssr-mask.mjs) */
    if (e) {
      float m[5] = { 1, 1, 0, 0, 0 };
      sscanf(e, "%f,%f,%f,%f,%f", &m[0], &m[1], &m[2], &m[3], &m[4]);
      cw_node_set(node("Room/Post"), "ssr_max_roughness", cw_val_float(m[0]));
      cw_node_set(node("Room/Post"), "ssr_rough_fade", cw_val_float(m[1]));
      cw_node_set(node("Room/Post"), "ssr_fade_near", cw_val_float(m[2]));
      cw_node_set(node("Room/Post"), "ssr_fade_far", cw_val_float(m[3]));
      cw_node_set(node("Room/Post"), "ssr_edge_fade", cw_val_float(m[4]));
    }
    e = cw_test_env("GI_SSR");
    if (e && !strcmp(e, "0")) cw_node_set(node("Room/Post"), "ssr", cw_val_bool(false));
    e = cw_test_env("GI_SSAO"); /* SSAO on, next to SSR in the chain (tests/ssao-ssr-fusion.mjs) */
    if (e && !strcmp(e, "1")) cw_node_set(node("Room/Post"), "ssao", cw_val_bool(true));
    e = cw_test_env("GI_AA"); /* 0: no anti-aliasing (a pixel then holds its own value alone: tests/ssao-ssr-fusion.mjs) */
    if (e && !strcmp(e, "0")) cw_node_set(node("Room/Post"), "aa", cw_val_enum("NONE"));
    e = cw_test_env("GI_DIRTY");
    if (e) {
      local_mode = atoi(e);
      cw_node grid = node("Room/Bounce");
      cw_node_set(grid, "update_mode", cw_val_enum(local_mode == 5 ? "INCREMENTAL" : "DIRTY"));
      cw_node_set(grid, "probes_per_frame", cw_val_int(2));
      if (local_mode == 8 || local_mode == 9) cw_node_set(grid, "prioritize_camera", cw_val_bool(true));
      if (local_mode == 17) {
        /* Explicit reference for mode 10, including region entry during the bake. */
        cw_light_probe_grid_invalidate(grid, (t3_vec3){ -1, 2.5f, -1 }, (t3_vec3){ -0.1f, 3.5f, -0.1f });
        local_mode = 2;
      }
      if (local_mode >= 18) {
        cw_node mesh = node("Room/Spinner");
        cw_node_set(mesh, "emissive", cw_val_color(16, 2, 0.2f, 1));
        if (local_mode == 18 || local_mode >= 21) {
          cw_node region = cw_node_new("LightProbeRegion3D", "Influence");
          cw_node_add_child(mesh, region);
          if (local_mode == 22 || local_mode == 23) cw_node_set(region, "track_emission", cw_val_bool(false));
          cw_node_set(region, "size", cw_val_vec3(0.6f, 0.6f, 0.6f));
          cw_node_set(region, "padding", cw_val_float(0.3f));
        } else emitter_box(-2.7f);
      } else if (local_mode >= 10) {
        cw_node lamp = node("Room/Lamp");
        cw_node region = cw_node_new("LightProbeRegion3D", "Influence");
        cw_node_add_child(lamp, region);
        if (local_mode == 10) {
          /* Same region as the explicit invalidation in mode 2. */
          cw_node3d_set_position(region, (t3_vec3){ -0.55f, -0.5f, -0.05f });
          cw_node_set(region, "size", cw_val_vec3(0.9f, 1, 0.9f));
        } else {
          cw_node_set(lamp, "range", cw_val_float(0.4f));
          cw_node3d_set_position(lamp, (t3_vec3){ -2.9f, 2.9f, -2.9f });
          cw_node_set(region, "size", cw_val_vec3(0.8f, 0.8f, 0.8f));
        }
      }
    }
    e = cw_test_env("GI_GRID");
    if (e && !strcmp(e, "0")) cw_node_set(node("Room/Bounce"), "intensity", cw_val_float(0));
    e = cw_test_env("GI_SUN_CASCADES");
    if (e) {
      cw_node_set(node("Room/Sun"), "shadow_cascades", cw_val_int(atoi(e)));
      cw_node_set(node("Room/Sun"), "shadow_distance", cw_val_float(30));
    }
    filter_edit = cw_test_env("GI_FILTER_EDIT");
    e = cw_test_env("GI_CAMERA_DRIFT");
    if (e) camera_drift = (float)atof(e);
    e = cw_test_env("GI_DEPTH_SNAP");
    if (e) cw_node_set(node("Room/Sun"), "cascade_depth_snap", cw_val_float((float)atof(e)));
    e = cw_test_env("GI_CASCADE_SNAP");
    if (e) cw_node_set(node("Room/Sun"), "cascade_snap", cw_val_int(atoi(e)));
    e = cw_test_env("GI_SUN_SLOPE");
    if (e) cw_node_set(node("Room/Sun"), "shadow_light_slope", cw_val_float((float)atof(e)));
    e = cw_test_env("GI_SUN_SAMPLES");
    if (e) cw_node_set(node("Room/Sun"), "shadow_filter_samples", cw_val_int(atoi(e)));
    e = cw_test_env("GI_SUN_RADIUS");
    if (e) cw_node_set(node("Room/Sun"), "shadow_radius", cw_val_float((float)atof(e)));
    e = cw_test_env("GI_SUN_INTENSITY");
    if (e) cw_node_set(node("Room/Sun"), "shadow_intensity", cw_val_float((float)atof(e)));
    e = cw_test_env("GI_SUN_FIT");
    if (e) { /* one shadow map up the sun's ray, covering the room */
      cw_node3d_set_position(node("Room/Sun"), (t3_vec3){ -0.396f * 20, 0.565f * 20, 0.724f * 20 });
      cw_node_set(node("Room/Sun"), "shadow_extent", cw_val_float(12));
      cw_node_set(node("Room/Sun"), "shadow_far", cw_val_float(60));
    }
    e = cw_test_env("GI_NO_CEILING");
    if (e) cw_node_free(node("Room/Ceiling"));
    e = cw_test_env("GI_CONTACT");
    if (e) {
      cw_node post = node("Room/Post");
      const char *path = cw_test_env("GI_CONTACT_PATH");
      cw_node_set(post, "contact_light", cw_val_string(path ? path : "../Sun"));
      cw_node_set(post, "contact_length", cw_val_float((float)atof(e)));
      cw_node_set(post, "contact_strength", cw_val_float(0.85f));
      cw_node_set(post, "contact_thickness", cw_val_float(0.18f));
      cw_node_set(post, "contact_steps", cw_val_int(24));
    }
    e = cw_test_env("GI_BLOCKER_HEIGHT");
    if (e) {
      /* Slide a thin plate up the 45 degree sun ray. Its footprint on the
       * receiver stays fixed, so changes in edge width measure the gap. */
      float h = (float)atof(e);
      cw_node_free(node("Room/Sky")); /* otherwise the sky steers the sun every frame */
      cw_node3d_look_at(node("Room/Sun"), (t3_vec3){ 0, -1, 1 }, (t3_vec3){ 0, 1, 0 });
      cw_node3d_set_scale(node("Room/Plinth"), (t3_vec3){ 1, 0.05f, 1 });
      cw_node3d_set_position(node("Room/Plinth"), (t3_vec3){ 0, h, 2 - h });
      const char *hide[] = { "Room/Gold", "Room/Chrome", "Room/Spinner", "Room/Left", "Room/Right", "Room/Back" };
      for (int i = 0; i < (int)(sizeof hide / sizeof *hide); i++) cw_node_set(node(hide[i]), "visible", cw_val_bool(false));
      cw_node_set(node("Room/Floor"), "cast_shadow", cw_val_bool(false));
      cw_node_set(node("Room/Lamp"), "energy", cw_val_float(0));
    }
    e = cw_test_env("GI_SHADOW_OPACITY");
    if (e) {
      /* Isolate visible blending from any change to self-shadowing. */
      cw_node_set(node("Room/Plinth"), "receive_shadow", cw_val_bool(false));
      cw_node_set(node("Room/Plinth"), "opacity", cw_val_float((float)atof(e)));
      cw_node_set(node("Room/Plinth"), "shadow_dither", cw_val_bool(!cw_test_env("GI_SOLID_SHADOW")));
    }
    /* GI_MASK: a two-texel cutout on the shadow-filter fixture. Change
     * a single input at tick 10 with all transforms and lights frozen. */
    if (cw_test_env("GI_MASK")) {
      cw_node_set(node("Room/Plinth"), "visible", cw_val_bool(false));
      const char *atlas = cw_test_env("GI_MASK_ATLAS");
      if (atlas) {
        cw_node ls = cw_node_new("LightingSettings", "Lighting");
        cw_node_add_child(node("Room"), ls);
        cw_node_set(ls, "mode", cw_val_enum("CLUSTERED"));
        cw_node_set(ls, "shadow_cache", cw_val_bool(atoi(atlas) != 0));
        cw_node_set(node("Room/Sun"), "energy", cw_val_float(0));
        cw_node_set(node("Room/Lamp"), "energy", cw_val_float(30));
      }
      const uint8_t pixels[] = { 255,255,255,76, 255,255,255,220 };
      t3_texture *map = t3_texture_new(2, 1, pixels);
      cutout = t3_mesh_basic_material_new(0x2a6fd0);
      cutout->side = T3_DOUBLE_SIDE;
      cutout->alpha_test = 0.5f;
      if (cw_test_env("GI_MASK_DITHER")) {
        cutout->shadow_dither = true;
        cutout->alpha_test = 0.01f;
      }
      t3_material_set_map(cutout, map);
      if (cw_test_env("GI_MASK_SECOND")) {
        const uint8_t mask[] = { 255,255,255,255, 24,255,255,255 };
        t3_texture *alpha = t3_texture_new(2, 1, mask);
        t3_material_set_texture(cutout, T3_ALPHA_MAP, alpha);
        t3_release(alpha);
      }
      t3_geometry *g = t3_plane_geometry_new(2.4f, 1.2f, 1, 1);
      t3_mesh *card = t3_mesh_new(g, cutout);
      card->base.cast_shadow = true;
      t3_object_set_rotation(card, -1.5707963f, 0, 0);
      card->base.position = (t3_vec3){ 0, 1, 1 };
      t3_object_add(&cw_render3d_scene(cw_scene_app_tree())->base, card);
      t3_release(card); t3_release(g); t3_release(cutout); t3_release(map);
    } else cutout = NULL;
    e = cw_test_env("GI_SIGN");
    if (e) {
      t3_geometry *g = t3_plane_geometry_new(2.4f, 1.2f, 1, 1);
      t3_material *m = t3_mesh_basic_material_new(0x2a6fd0);
      t3_mesh *mat = t3_mesh_new(g, m);
      t3_release(g), t3_release(m);
      t3_object_set_rotation(mat, -1.5707963f, 0, 0);
      mat->base.position = (t3_vec3){ 0.6f, 0.004f, 2.3f };
      mat->base.render_order = atoi(e);
      t3_object_add(&cw_render3d_scene(cw_scene_app_tree())->base, mat);
      t3_release(mat);
    }
    move_gold = cw_test_env("GI_MOVE_GOLD") != NULL;
    const char *ws = cw_test_env("GI_WORLD_STATIC");
    if (ws && atoi(ws) == 2) { /* =2: ten still nodes inside the room and the gold ball (which GI_MOVE_GOLD moves: a static node that moves brings its own matrices up to date), each static (more than the eight top nodes of before) */
      static const char *const still[] = { "Room/Floor", "Room/Ceiling", "Room/Back", "Room/Left", "Room/Right", "Room/Plinth",
                                           "Room/Chrome", "Room/Lamp", "Room/RoomProbe", "Room/PorchProbe", "Room/Gold" };
      for (int i = 0; i < (int)(sizeof still / sizeof *still); i++) world_static += cw_render3d_set_world_static(node(still[i]), true);
    } else if (ws) {
      world_static = cw_render3d_set_world_static(node("Room"), true) ? 1 : -1;
    }
  }
  if (tick == 2 && cw_test_env("GI_LAYOUT")) {
    layout_mode = atoi(cw_test_env("GI_LAYOUT"));
    setup_layout();
  }
  if (layout_mode >= 9 && layout_mode <= 11 && tick == 8) {
    cw_node_set(node("Room/Left"), "emissive", cw_val_color(0, 0, 3, 1));
    if (layout_mode == 10) cw_node_call(layout_region, "invalidate", NULL, 0, NULL);
  }
  if (layout_mode == 7) {
    if (tick == 8) cw_node3d_set_position(layout_region, (t3_vec3){2,2,0});
    if (tick == 11) cw_node_set(layout_region, "visible", cw_val_bool(false));
    if (tick == 13) cw_node_set(layout_region, "visible", cw_val_bool(true));
    if (tick == 15) cw_node_free(layout_region);
  }
  if (layout_mode == 6 && tick >= 6) {
    if (tick == 16) cw_gi_set_reflection_budget(cw_scene_app_tree(), 0);
    cw_reflection_probes_invalidate(cw_scene_app_tree(), (t3_vec3){-4,0,0}, (t3_vec3){4,4,1});
  }
  /* Edit during a scheduled capture, once faces or filter pieces are already in flight. */
  if (layout_mode >= 12 && layout_mode <= 14 && tick == 7) {
    cw_node_set(node("Room/Left"), "color", cw_val_color(0.05f, 0.2f, 1, 1));
    t3_vec3 lo = { -4, 0, 0 }, hi = { 4, 4, 1 };
    queued = cw_reflection_probes_invalidate(cw_scene_app_tree(), lo, hi);
    repeated = cw_reflection_probes_invalidate(cw_scene_app_tree(), lo, hi);
  }
  if (layout_mode == 4 && tick == 7) cw_gi_set_reflection_budget(cw_scene_app_tree(), 1);
  if (layout_mode && (layout_mode <= 3 || layout_mode == 8) && tick == 8) {
    cw_node_set(node("Room/Left"), "color", cw_val_color(0.05f, 0.2f, 1, 1));
    t3_vec3 point = { -4, 2, 0 };
    if (layout_mode == 1) {
      queued = cw_reflection_probes_invalidate(cw_scene_app_tree(), point, point);
      repeated = cw_reflection_probes_invalidate(cw_scene_app_tree(), point, point);
    } else if (layout_mode == 2) cw_reflection_probe_update(cw_node_child(layout_group, 0));
    else if (layout_mode == 8) cw_node_call(layout_region, "invalidate", NULL, 0, NULL);
  }
  if (local_mode == 9 && tick > 8) {
    t3_vec3 close = { 0, 2, 3.8f };
    cw_light_probe_grid_invalidate(node("Room/Bounce"), close, close);
  }
  if (local_mode == 13 && tick == 13) cw_node_set(node("Room/Lamp"), "visible", cw_val_bool(true));
  if (local_mode >= 18) {
    /* Keep the emitter stationary and change its colour twice to the same
     * value, then switch it off. Only the two actual changes need work. */
    if (local_mode >= 21 && (tick == 8 || tick == 13 || tick == 16)) {
      cw_node_set(node("Room/Spinner"), "emissive", tick == 16 ? cw_val_color(0, 0, 0, 1) : cw_val_color(0.2f, 2, 16, 1));
      if (local_mode == 22 && tick != 13) cw_node_call(node("Room/Spinner/Influence"), "invalidate", NULL, 0, NULL);
    }
    if (local_mode == 20 && tick == 8) {
      emitter_box(-2.7f);
      emitter_box(2.7f);
    }
  } else if (local_mode >= 10 && tick == 8) {
    cw_node lamp = node("Room/Lamp");
    cw_node region = node("Room/Lamp/Influence");
    switch (local_mode) {
      case 10:
        cw_node_set(lamp, "energy", cw_val_float(0));
        cw_node_call(region, "invalidate", NULL, 0, NULL);
        break;
      case 11:
        cw_gi_set_grid_budget(cw_scene_app_tree(), 1);
        cw_node3d_set_position(lamp, (t3_vec3){ 2.9f, 2.9f, 2.9f });
        break;
      case 12: cw_node_free(lamp); break;
      case 13: cw_node_set(lamp, "visible", cw_val_bool(false)); break;
      case 14: cw_node3d_set_scale(region, (t3_vec3){ -4, 1, 1 }); break;
      case 15: cw_node3d_set_rotation(region, (t3_vec3){ 0, 1.5707963f, 0 }); break;
      case 16: cw_node_set(region, "padding", cw_val_float(0.7f)); break;
    }
  } else if (local_mode && tick == 8) {
    cw_node grid = node("Room/Bounce");
    if (local_mode >= 8) cw_gi_set_grid_budget(cw_scene_app_tree(), 1);
    if (local_mode == 7) cw_node_free(node("Room/Lamp"));
    else if (local_mode == 6) cw_node3d_set_position(node("Room/Lamp"), (t3_vec3){ 2.9f, 2.9f, 2.9f });
    else cw_node_set(node("Room/Lamp"), "energy", cw_val_float(0));
    if (local_mode == 2 || local_mode == 3 || local_mode >= 8) {
      t3_vec3 a = { -1, 2.5f, -1 }, b = { -0.1f, 3.5f, -0.1f };
      if (local_mode != 2) a = (t3_vec3){ -10, -10, -10 }, b = (t3_vec3){ 10, 10, 10 };
      queued = cw_light_probe_grid_invalidate(grid, a, b);
      repeated = cw_light_probe_grid_invalidate(grid, a, b);
      outside = cw_light_probe_grid_invalidate(grid, (t3_vec3){ 5, 5, 5 }, (t3_vec3){ 6, 6, 6 });
    }
    if (local_mode == 4 || local_mode == 5) cw_light_probe_grid_rebake(grid);
  }
  if (tick == 25 && cw_test_env("GI_SLIDE"))
    cw_node3d_set_position(node("Room/Floor"), (t3_vec3){ 0.3f, -0.1f, 2 });
  if (tick == 24 && cw_test_env("GI_HISTORY_GAP")) cw_node_set(node("Room/Post"), "ssr_history", cw_val_float(0));
  if (tick == 25 && cw_test_env("GI_HISTORY_GAP")) cw_node_set(node("Room/Post"), "ssr_history", cw_val_float(0.8f));
  if (tick == 25 && cw_test_env("GI_HISTORY_CUT")) camera_drift = 0.08f;
  if (camera_drift) cw_node3d_set_position(node("Room/Camera"), (t3_vec3){ camera_drift * (float)tick, 1.9f, 8.2f });
  if (filter_edit) {
    if (!strcmp(filter_edit, "distant")) cw_node3d_set_position(node("Room/Gold"), (t3_vec3){ 24 + (float)tick * 0.1f, 0.7f, 4.3f });
    /* Freeze the casters, then change only a sampling property at tick 10. */
    if (tick == 10) {
      cw_node sun = node("Room/Sun");
      if (cutout && !strcmp(filter_edit, "opacity")) cutout->opacity = 0.25f;
      if (cutout && !strcmp(filter_edit, "dither")) cutout->shadow_dither = false;
      if (cutout && !strcmp(filter_edit, "cutoff")) cutout->alpha_test = 0.15f;
      if (cutout && !strcmp(filter_edit, "uv")) cutout->map->offset.x = -0.35f;
      if (cutout && cutout->alpha_map && !strcmp(filter_edit, "mask-red")) {
        cutout->alpha_map->pixels[4] = 255;
        cutout->alpha_map->version++;
      }
      if (cutout && !strcmp(filter_edit, "pixels")) {
        cutout->map->pixels[3] = 220;
        cutout->map->pixels[7] = 76;
        cutout->map->version++;
      }
      if (!strcmp(filter_edit, "caster")) cw_node3d_set_position(node("Room/Gold"), (t3_vec3){ 0, 0.7f, 4.3f });
      if (!strcmp(filter_edit, "samples")) cw_node_set(sun, "shadow_filter_samples", cw_val_int(24));
      if (!strcmp(filter_edit, "radius")) cw_node_set(sun, "shadow_radius", cw_val_float(4));
      if (!strcmp(filter_edit, "slope")) cw_node_set(sun, "shadow_light_slope", cw_val_float(0.05f));
      if (!strcmp(filter_edit, "normal")) cw_node_set(sun, "shadow_normal_bias", cw_val_float(0.1f));
      if (!strcmp(filter_edit, "intensity")) cw_node_set(sun, "shadow_intensity", cw_val_float(0.5f));
    }
    return;
  }
  /* render-only motion: the angle comes from the tick count (cw_ trig) */
  float a = (float)tick * 0.03f;
  t3_vec3 pos = { -2 + 1.6f * cw_cos(a), 0.5f, -2 + 1.6f * cw_sin(a) };
  if (local_mode >= 18) pos = (t3_vec3){ tick < 8 || local_mode >= 21 ? -2.7f : 2.7f, 1.1f, -0.95f };
  cw_node3d_set_position(node("Room/Spinner"), pos);
  if (move_gold) cw_node3d_set_position(node("Room/Gold"), (t3_vec3){ 2.4f - 1.2f * cw_sin(a), 0.7f, 4.3f });
}

static void render(void *u, double alpha) {
  (void)u;
  (void)alpha;
  if (rooms) {
    cw_value value;
    cw_gi_stats stats;
    cw_gi_get_stats(cw_scene_app_tree(), &stats);
    if (rooms >= 24 && cw_node_get_prop(node("Room/Global"), "reused_probes", &value)) reused = (int)value.i;
    grid_budget = stats.grid_budget;
    face_allocations = stats.grid_face_allocations;
    face_total += face_allocations;
    if (stats.grid_updates > peak_refresh) peak_refresh = stats.grid_updates;
    if (stats.grid_deferred > peak_deferred) peak_deferred = stats.grid_deferred;
    refreshed = 0;
    for (int i = 0; i < 3; i++) {
      cw_node grid = node(grids[i]);
      if (i == 1 && grid.id && cw_node_get_prop(grid, "blend_copies", &value)) blend_copies = (int)value.i;
      if (grid.id && cw_node_get_prop(grid, "updates", &value)) refreshed += (grid_counts[i] = (int)value.i);
    }
    remaining = cw_gi_pending(cw_scene_app_tree());
    return;
  }
  static bool once_set;
  if (!once_set) { /* (before the first capture: the tick-2 switches come too late for it, so getenv, natively) */
    once_set = true;
    const char *e = getenv("GI_ONCE");
    if (e && (!strcmp(e, "1") || !strcmp(e, "every") || !strcmp(e, "forward"))) {
      if (!strcmp(e, "1")) cw_node_set(node("Room/RoomProbe"), "update_mode", cw_val_enum("ONCE"));
      cw_node ls = cw_node_new("LightingSettings", "Lighting");
      cw_node_add_child(node("Room"), ls);
      cw_node_set(ls, "mode", cw_val_enum(strcmp(e, "forward") ? "CLUSTERED" : "FORWARD"));
      /* the sun's light through three cascades, and no sky (its environment would change and capture the probe again) */
      cw_node_set(node("Room/Sun"), "shadow_cascades", cw_val_int(3));
      cw_node_set(node("Room/Sun"), "shadow_distance", cw_val_float(30));
      cw_node_free(node("Room/Sky"));
    }
  }
  if (cutout) {
    cw_lighting_stats lights;
    cw_lighting_get_stats(cw_scene_app_tree(), &lights);
    atlas_draws += lights.shadow_faces_rendered;
    atlas_kept = lights.shadow_faces_cached;
  }
  cw_gi_stats s;
  cw_gi_get_stats(cw_scene_app_tree(), &s);
  if (layout_mode) {
    discarded += s.reflection_discarded;
    if (s.reflection_budget == 1 && s.reflection_steps > peak_steps) peak_steps = s.reflection_steps;
    if (s.reflection_budget > 1 && s.reflection_steps > peak_before) peak_before = s.reflection_steps;
    if (s.reflection_deferred > peak_deferred) peak_deferred = s.reflection_deferred;
    for (int i = 0; i < 2; i++) {
      cw_value v;
      if (cw_node_get_prop(cw_node_child(layout_group, i), "captures", &v)) grid_counts[i+1] = (int)v.i;
    }
    remaining = cw_gi_pending(cw_scene_app_tree());
  }
  if (local_mode && tick >= 8) {
    cw_value value;
    if (cw_node_get_prop(node("Room/Bounce"), "dirty_probes", &value)) remaining = (int)value.i;
    if (cw_node_get_prop(node("Room/Bounce"), "last_probe", &value)) last_probe = (int)value.i;
    refreshed += s.grid_updates;
    if (s.grid_updates > peak_refresh) peak_refresh = s.grid_updates;
  }
  planar_views = s.planar_views;
  probes = s.reflection_probes;
  captures = s.captures_total;
  bound = s.probes_bound_max;
  materials = s.materials;
  cw_pipeline *p = cw_pipeline_of(cw_scene_app_tree());
  const cw_pass_stat *st;
  int n = cw_pipeline_pass_stats(p, &st);
  float total = 0;
  bool timed = false;
  for (int i = 0; i < n; i++) {
    if (!strcmp(st[i].name, "gi")) ms_capture = st[i].gpu_ms_avg, ms_gi_last = st[i].gpu_ms;
    if (!strcmp(st[i].name, "ssr")) ms_ssr = st[i].ran ? st[i].gpu_ms_avg : 0;
    if (!strcmp(st[i].name, "ssgi")) ms_ssgi = st[i].ran ? st[i].gpu_ms_avg : 0;
    if (st[i].ran && st[i].gpu_ms_avg >= 0) total += st[i].gpu_ms_avg, timed = true;
  }
  ms_frame = timed ? total : -1;
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc;
  (void)argv;
#ifdef GI_PERF
  static cw_app_desc base = { .title = "gi_room_perf", .width = 1280, .height = 720, .debug = true, .init = init,
                              .fixed_update = fixed_update, .render = render };
#elif defined(GI_PROBE_PERF)
  static cw_app_desc base = { .title = "probe_filter_perf", .width = 1920, .height = 1080, .debug = true, .init = init,
                              .fixed_update = fixed_update, .render = render };
#else
  static cw_app_desc base = { .title = "gi_room", .width = 640, .height = 360, .debug = true, .init = init,
                              .fixed_update = fixed_update, .render = render };
#endif
  const char *test = getenv("GI_ROOMS");
  rooms = test ? atoi(test) : 0;
  return cw_scene_app(rooms ? "rooms.cwscene" : "main.cwscene", &base);
}
