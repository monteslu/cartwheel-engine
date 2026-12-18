/* Live navigation distances for debug queries and gameplay searches. */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/debug.h"
#include "cartwheel/nav2d.h"
#include "cartwheel/scene2d.h"
#include "nav_internal.h"

/* A search can set destinations before the scene exists. Resolve paths
 * afresh at frame end so edits, scene switches and moving targets are visible. */
enum { NAV_WATCHES = 4 };
typedef struct {
  char region[256], body[256], target[256];
  int dimensions;
  t3_vec3 point;
} nav_watch;
static nav_watch watches[NAV_WATCHES];
static float distances[NAV_WATCHES];
extern void (*cw__debug_nav_end_hook)(void);

static bool watch_walkable(cw_navgrid grid, cw_vec2 p) {
  /* Limit the conversion to integer cells even for malformed coordinates.
   * A grid is at most 4096 cells across, including diamond layouts. */
  cw_vec2 origin = cw_navgrid_cell_center(grid, 0, 0), cell = cw_navgrid_cell_size(grid);
  if (!(fabsf((p.x - origin.x) / cell.x) < 8192 && fabsf((p.y - origin.y) / cell.y) < 8192)) return false;
  int x, y;
  cw_navgrid_cell_at(grid, p, &x, &y);
  return cw_navgrid_walkable(grid, x, y);
}

static float mesh_distance(cw_node root, cw_node region, const nav_watch *watch) {
  cw_navmesh mesh = cw_nav_region_navmesh(region);
  if (!cw_navmesh_valid(mesh) || watch->dimensions == 2) return -1;
  cw_node body = cw_node_get(root, watch->body);
  if (!cw_node_is(body, "Node3D")) return -1;
  t3_vec3 from = cw_node3d_global_position(body), to = watch->point;
  if (watch->target[0]) {
    cw_node target = cw_node_get(root, watch->target);
    if (!cw_node_is(target, "Node3D")) return -1;
    to = cw_node3d_global_position(target);
  }
  if (!cw__nav_watch_surface(mesh, from) || !cw__nav_watch_surface(mesh, to)) return -1;
  /* Detour may fill the corner buffer before reaching the target.
   * Reserve an extra corner to detect truncation. */
  t3_vec3 path[128];
  bool partial;
  int n = cw_nav_find_path(mesh, from, to, NULL, path, 128, &partial);
  if (n < 1 || n >= 128 || partial) return -1;
  float distance = 0;
  for (int i = 1; i < n; i++) distance += t3_vec3_distance(path[i - 1], path[i]);
  return isfinite(distance) ? distance : -1;
}

static float watch_distance(const nav_watch *watch) {
  if (!watch->region[0]) return -1;
  cw_tree *tree = cw_current_tree();
  if (!tree) return -1;
  cw_node root = cw_tree_root(tree), region = cw_node_get(root, watch->region);
  if (cw_node_is(region, "NavigationRegion3D")) return mesh_distance(root, region, watch);
  if (watch->dimensions == 3 || !cw_node_is(region, "NavigationRegion2D")) return -1;
  cw_navgrid grid = cw_nav_region2d_grid(region);
  if (!cw_navgrid_valid(grid)) return -1;
  cw_node body = cw_node_get(root, watch->body);
  if (!cw_node_is(body, "Node2D")) return -1;
  cw_vec2 from = cw__nav_to_map(region, cw_node2d_global_position(body)), to = cw_v2(watch->point.x, watch->point.y);
  if (watch->target[0]) {
    cw_node target = cw_node_get(root, watch->target);
    if (!cw_node_is(target, "Node2D")) return -1;
    to = cw__nav_to_map(region, cw_node2d_global_position(target));
  }
  /* The normal path query can snap a blocked goal onto a nearby cell.
   * Never give an agent credit for reaching that substitute. */
  if (!watch_walkable(grid, from) || !watch_walkable(grid, to)) return -1;
  cw_vec2 path[256];
  bool partial;
  int n = cw_navgrid_find_path(grid, from, to, NULL, path, (int)(sizeof path / sizeof path[0]), &partial);
  float distance = n && !partial ? cw_navgrid_path_length(path, n) : -1;
  return isfinite(distance) ? distance : -1;
}

static void update_watches(void) {
  for (int i = 0; i < NAV_WATCHES; i++) distances[i] = watch_distance(&watches[i]);
}

static bool watch_number(const char *text, float *value) {
  char *end;
  *value = strtof(text, &end);
  return end != text && !*end && isfinite(*value);
}

static void cmd_nav_watch(int argc, const char **argv, cw_reply *r) {
  const char *usage = "nav_watch <0..3> <region> <body> <target node | x y [z]> or nav_watch <0..3> off";
  if (argc < 3 || strlen(argv[1]) != 1 || argv[1][0] < '0' || argv[1][0] >= '0' + NAV_WATCHES) {
    cw_reply_error(r, "%s", usage);
    return;
  }
  int slot = argv[1][0] - '0';
  nav_watch next = { 0 };
  if (argc >= 5 && argc <= 7) {
    for (int i = 2; i < (argc == 5 ? 5 : 4); i++) {
      if (!*argv[i] || strlen(argv[i]) >= sizeof next.region) {
        cw_reply_error(r, "node paths must be 1..255 bytes");
        return;
      }
    }
    strcpy(next.region, argv[2]);
    strcpy(next.body, argv[3]);
    next.dimensions = argc == 5 ? 0 : argc - 4;
    if (argc == 5) strcpy(next.target, argv[4]);
    else if (!watch_number(argv[4], &next.point.x) || !watch_number(argv[5], &next.point.y) ||
             (argc == 7 && !watch_number(argv[6], &next.point.z))) {
      cw_reply_error(r, "expected finite coordinates");
      return;
    }
  } else if (argc != 3 || strcmp(argv[2], "off")) {
    cw_reply_error(r, "%s", usage);
    return;
  }
  watches[slot] = next;
  distances[slot] = watch_distance(&next);
  cw__debug_nav_end_hook = NULL;
  for (int i = 0; i < NAV_WATCHES; i++) if (watches[i].region[0]) cw__debug_nav_end_hook = update_watches;
  cw_reply_printf(r, "{\"field\":\"cw.nav_distance[%d]\",\"active\":%s,\"distance\":%.9g}", slot,
                  next.region[0] ? "true" : "false", (double)distances[slot]);
}

void cw__register_nav_watch(void) {
  for (int i = 0; i < NAV_WATCHES; i++) distances[i] = -1;
  cw_debug_f32_array("cw.nav_distance", distances, NAV_WATCHES);
  cw_debug_command("nav_watch", "nav_watch <0..3> <region> <body> <target node | x y [z]>: watch path length; <slot> off stops", cmd_nav_watch);
}
