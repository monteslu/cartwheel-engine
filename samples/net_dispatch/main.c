/* Orbital Dispatch. Both peers run here so one recording exercises the
 * session, RPCs and two independently rendered views without a server. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/net.h"
#include "cartwheel/platform.h"
#include "cartwheel/prompt.h"
#include "cartwheel/render2d.h"

enum { HOST, PILOT, DISTANCE = 600 };
typedef struct peer {
  cw_net_session *session;
  cw_net_transport *link;
  cw_tree *tree;
  cw_node ship, cargo;
  int32_t owner, delivered, latest;
  float x;
} peer;

static peer peers[2];
static cw_net_loopback *hub;
static cw_font font;
static cw_action launch;
static int32_t tick, requests, grants, arrivals, ready, waiting, linked;
static bool reported, pending;
static uint32_t drops, retries;

static cw_node add(cw_node parent, const char *type, const char *name) {
  cw_node n = cw_node_new(type, name);
  cw_node_add_child(parent, n);
  return n;
}

static void connect_peer(int slot, const char *name) {
  peer *p = &peers[slot];
  cw_net_sim_desc link = { .latency = .055, .jitter = .025, .loss = .12f, .dup = .04f, .seed = 401 + slot };
  cw_net_transport *sim = cw_net_sim_new(cw_net_loopback_endpoint(hub, name), &link);
  p->link = sim;
  p->session = cw_net_session_new(&(cw_net_session_desc){ sim, slot, 0xD151, 0 });
  p->tree = cw_tree_new();
  cw_node root = cw_tree_root(p->tree);
  p->ship = add(root, "Node2D", "Courier");
  add(p->ship, "NetSynchronizer", "Position");
  p->cargo = add(root, "Node", "Cargo");
  cw_node spawner = add(root, "NetSpawner", "Deliveries");
  cw_node_set(spawner, "spawn_path", cw_val_string("../Cargo"));
  cw_node_set(spawner, "spawnable", cw_val_string("Node2D"));
  cw_node_set(spawner, "spawn_properties", cw_val_string("position"));
  cw_net_attach(p->session, p->tree, root);
}

/* The host validates a request. The client never chooses the new owner. */
static bool request(cw_node ship, const cw_value *args, int argc, cw_value *ret, void *user) {
  (void)args; (void)ret; (void)user;
  if (argc || ship.id != peers[HOST].ship.id || cw_net_rpc_sender() != PILOT ||
      !cw_net_is_authority(ship) || cw_node2d_position(ship).x != 0) return false;
  if (!cw_net_assign_authority(ship, PILOT)) return false;
  grants++;
  return true;
}

/* Only the current driver can report arrival. Reclaim the ship and put a
 * delivery in the host's cargo bay. NetSpawner creates its remote copy. */
static bool arrive(cw_node ship, const cw_value *args, int argc, cw_value *ret, void *user) {
  (void)args; (void)ret; (void)user;
  if (argc || ship.id != peers[HOST].ship.id || cw_net_rpc_sender() != PILOT) return false;
  if (!cw_net_assign_authority(ship, HOST)) return false;
  cw_node2d_set_position(ship, cw_v2(DISTANCE, 0));
  cw_node cargo = peers[HOST].cargo;
  if (cw_node_child_count(cargo) == 5) cw_node_free(cw_node_child(cargo, 0));
  char name[32];
  snprintf(name, sizeof name, "Parcel%d", ++arrivals);
  cw_node box = add(cargo, "Node2D", name);
  cw_node2d_set_position(box, cw_v2((float)((arrivals - 1) % 5), 0));
  return true;
}

static void init(void *user) {
  (void)user;
  cw_net_register_types();
  cw_node_type_add_method("Node2D", "dispatch", "", request, NULL, "Request the next outbound trip");
  cw_node_type_add_method("Node2D", "arrive", "", arrive, NULL, "Report arrival at the depot");
  cw_net_rpc_config("Node2D", "dispatch", CW_RPC_ANY_PEER, CW_NET_RELIABLE, false);
  cw_net_rpc_config("Node2D", "arrive", CW_RPC_AUTHORITY, CW_NET_RELIABLE, false);
  hub = cw_net_loopback_new();
  connect_peer(HOST, "station");
  connect_peer(PILOT, "pilot");
  cw_net_connect(peers[PILOT].session, "loop:station");
  launch = cw_action_add("dispatch", .5f);
  cw_action_bind_text(launch, "key:space, pad:south");
  cw_debug_i32("dispatch.tick", &tick);
  cw_debug_i32("dispatch.connected", &linked);
  cw_debug_i32("dispatch.ready", &ready);
  cw_debug_i32("dispatch.requests", &requests);
  cw_debug_i32("dispatch.grants", &grants);
  cw_debug_i32("dispatch.arrivals", &arrivals);
  cw_debug_u32("dispatch.dropped", &drops);
  cw_debug_u32("dispatch.retries", &retries);
  for (int i = 0; i < 2; i++) {
    cw_debug_i32(i ? "pilot.owner" : "host.owner", &peers[i].owner);
    cw_debug_f32(i ? "pilot.x" : "host.x", &peers[i].x);
    cw_debug_i32(i ? "pilot.latest" : "host.latest", &peers[i].latest);
    cw_debug_i32(i ? "pilot.cargo" : "host.cargo", &peers[i].delivered);
  }
}

/* Five boxes can hide a stale delivery. Derive the latest serial from this
 * peer's scene only. A broken sequence or misplaced parcel returns -1. */
static int latest_parcel(const peer *p) {
  if (!p->delivered) return 0;
  if (p->delivered > 5) return -1;
  const char *last = cw_node_name(cw_node_child(p->cargo, p->delivered - 1));
  if (!last || strncmp(last, "Parcel", 6)) return -1;
  long serial = strtol(last + 6, NULL, 10);
  if (serial < p->delivered || serial > INT32_MAX) return -1;
  for (int i = 0; i < p->delivered; i++) {
    int id = (int)serial - p->delivered + 1 + i;
    char name[32];
    snprintf(name, sizeof name, "Parcel%d", id);
    cw_node box = cw_node_child(p->cargo, i);
    cw_vec2 position = cw_node2d_position(box);
    if (strcmp(cw_node_name(box), name) || position.x != (id - 1) % 5 || position.y != 0) return -1;
  }
  return (int)serial;
}

static void fixed(void *user, double dt) {
  (void)user; (void)dt;
  tick++;
  for (int i = 0; i < 2; i++) cw_net_poll(peers[i].session, tick / 60.0);
  peer *pilot = &peers[PILOT];
  linked = cw_net_peer_connected(pilot->session, HOST);
  drops = retries = 0;
  if (cw_action_just_pressed(0, launch)) waiting = 1;
  for (int i = 0; i < 2; i++) {
    peer *p = &peers[i];
    drops += cw_net_sim_get_stats(p->link).dropped;
    retries += cw_net_get_peer_stats(p->session, 1-i).resends;
    p->owner = cw_net_authority(p->ship);
    p->delivered = cw_node_child_count(p->cargo);
    p->latest = latest_parcel(p);
    float x = cw_node2d_position(p->ship).x;
    if (cw_net_is_authority(p->ship)) {
      if (i == PILOT) {
        pending = false;
        x = CW_MIN(x + 5, DISTANCE);
        if (x == DISTANCE && !reported) reported = cw_net_rpc_to(p->ship, HOST, "arrive", NULL, 0);
      } else x = CW_MAX(x - 6, 0);
      cw_node2d_set_position(p->ship, cw_v2(x, 0));
    } else if (i == PILOT) reported = false;
    p->x = x;
  }
  ready = linked && pilot->owner == HOST && pilot->x == 0 && !pending;
  if (waiting && ready && cw_net_rpc_to(pilot->ship, HOST, "dispatch", NULL, 0)) {
    pending = true;
    requests++;
    waiting = ready = 0;
  }
}

static void label(int x, int y, float size, uint32_t color, const char *text) {
  cw_text_style style = { .size = size, .color = cw_hex(color) };
  cw_r2d_text(font, text, cw_v2((float)x, (float)y), &style);
}

static void lane(int i, int y) {
  peer *p = &peers[i];
  uint32_t accent = p->owner ? 0xffb84bff : 0x61e3ffff;
  cw_r2d_round_rect(cw_rect_make(36, y, 888, 182), 12, 8, cw_hex(0x13233eff));
  cw_r2d_rect(cw_rect_make(36, y+12, 5, 158), cw_hex(accent));
  label(62, y+12, 24, 0xf0f6ffff, i ? "Pilot view" : "Station view");
  label(706, y+14, 21, accent, p->owner ? "Pilot in control" : "Station in control");
  char distance[48];
  snprintf(distance, sizeof distance, "Range   %d km", (int)p->x);
  label(326, y+128, 21, 0xb1c9eaff, distance);
  cw_vec2 prev = cw_v2(122, y+125);
  for (int k = 1; k <= 60; k++) {
    cw_vec2 next = cw_v2(122+k*10, y+125-k*(60-k)*.06f);
    cw_r2d_line(prev, next, 3, cw_hex(k*10 <= p->x ? accent : 0x446080ff));
    prev = next;
  }
  for (int k = 0; k < 2; k++) {
    cw_vec2 c = cw_v2(122 + k*600, y+125);
    cw_r2d_circle(c, 25, 48, cw_hex(k ? 0xf87b46ff : 0x298ffbff));
    cw_r2d_circle_lines(c, 31, 2, 48, cw_hex(k ? 0xffbf90ff : 0x7acfffff));
    cw_r2d_circle(cw_v2(c.x+6,c.y+4), 17, 32, cw_hex(k ? 0xcb493aff : 0x2452bcff));
  }
  for (int k = 0; k < p->delivered; k++) {
    float slot = cw_node2d_position(cw_node_child(p->cargo, k)).x;
    cw_r2d_rect(cw_rect_make(791+slot*21, y+116, 16, 18), cw_hex(0xffcb58ff));
    cw_r2d_rect(cw_rect_make(797+slot*21, y+116, 4, 18), cw_hex(0xb17625ff));
  }
  label(790, y+77, 20, 0xb1c9eaff, "Cargo");
  float x = p->x+122, h = y+125-p->x*(DISTANCE-p->x)*.0006f;
  float dir = p->owner ? 1 : -1;
  cw_vec2 fins[] = {cw_v2(x+dir*9,h),cw_v2(x-dir*17,h-18),cw_v2(x-dir*17,h+18)};
  cw_vec2 body[] = {cw_v2(x+dir*25,h),cw_v2(x+dir*6,h-9),cw_v2(x-dir*15,h-8),
                    cw_v2(x-dir*15,h+8),cw_v2(x+dir*6,h+9)};
  cw_vec2 plume[] = {cw_v2(x-dir*34,h),cw_v2(x-dir*15,h-6),cw_v2(x-dir*15,h+6)};
  cw_r2d_polygon(fins, 3, cw_hex(accent));
  if (p->x > 0 && p->x < DISTANCE) cw_r2d_polygon(plume, 3, cw_hex(accent));
  cw_r2d_polygon(body, 5, cw_hex(0xf4faffff));
  cw_r2d_polygon_lines(body, 5, 1, cw_hex(0x15294eff));
  cw_r2d_circle(cw_v2(x+dir*6,h), 5, 20, cw_hex(0x153561ff));
  cw_r2d_rect(cw_rect_make(x-dir*11-2,h-7,4,14),cw_hex(0x586b8aff));
}

static void render(void *u, double alpha) {
  (void)u; (void)alpha;
  if (!font.id) font = cw_font_load("fonts/FiraSans-Regular.ttf", &(cw_font_desc){ .mode = CW_FONT_SDF, .bake_size = 48 });
  cw_r2d_begin(&(cw_r2d_pass_desc){ .clear = true, .clear_color = cw_hex(0x091427ff) });
  label(36, 20, 34, 0xffffffff, "Orbital Dispatch");
  char text[64];
  snprintf(text, sizeof text, "Packets lost   %u     Retries   %u", drops, retries);
  label(366, 29, 20, 0xb1c9eaff, text);
  snprintf(text, sizeof text, "Delivered   %d", arrivals);
  label(746, 26, 24, 0xffcb58ff, text);
  lane(HOST, 80);
  lane(PILOT, 278);
  cw_prompt_text(font, "{dispatch}  Dispatch courier", 0, cw_v2(38,480), 24, cw_hex(0xffffffff), CW_ALIGN_LEFT);
  label(633, 480, 22, 0x8affcaff, !linked ? "Connecting" : waiting ? "Next trip queued" : ready ? "Ready for launch" :
        peers[HOST].owner ? "Outbound" : requests > arrivals ? "Request sent" : "Returning");
  cw_r2d_end();
}

static void shutdown_app(void *u) {
  (void)u;
  for (int i = 0; i < 2; i++) {
    cw_net_session_free(peers[i].session);
    cw_tree_free(peers[i].tree);
  }
  cw_net_loopback_free(hub);
}

cw_app_desc cw_main(int argc, char **argv) {
  (void)argc; (void)argv;
  return (cw_app_desc){ .title = "Orbital Dispatch", .width = 960, .height = 540, .debug = true, .net = true,
                        .init = init, .fixed_update = fixed, .render = render, .shutdown = shutdown_app };
}
