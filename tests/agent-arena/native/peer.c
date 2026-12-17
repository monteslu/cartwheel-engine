/* A standalone client for the arena grader's line protocol. The grader
 * owns the command format. All score observations come from the relay. */
#include "cartwheel/net.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#if defined(_WIN32)
#include <windows.h>
#endif

static cw_net_transport *ws;
static uint8_t ticket[CW_WORLD_TICKET_BYTES];
static uint32_t slot;
static uint8_t restored[5];

static void require(bool ok, const char *why) {
  if (!ok) {
    fprintf(stderr, "arena peer failed at %s\n", why);
    exit(1);
  }
}

static bool receive(cw_world_event *world) {
  cw_net_event event;
  for (int tries = 0; tries < 10000; tries++) {
    if (ws->poll(ws, 0, &event)) {
      if (event.type == CW_NET_EV_CONNECT) continue;
      if (event.type == CW_NET_EV_DISCONNECT) return false;
      require(cw_net_world_decode(&event, world), "world packet");
      return true;
    }
#if defined(_WIN32)
    Sleep(1);
#else
    nanosleep(&(struct timespec){0, 1000000}, NULL);
#endif
  }
  require(false, "timeout");
  return false;
}

static cw_world_event next(void) {
  cw_world_event world;
  require(receive(&world), "unexpected disconnect");
  return world;
}

static void connect_peer(const char *url, bool camera, bool resume) {
  ws = cw_net_websocket_new();
  require(ws && ws->open(ws, url) == 0, "open");
  require(next().kind == CW_WORLD_READY, "ticket request");
  require(cw_net_world_join(ws, 0, resume ? ticket : NULL, resume ? sizeof ticket : 0), "join");
  cw_world_event w = next();
  require(w.kind == (resume ? CW_WORLD_RESUMED : camera ? CW_WORLD_SPECTATOR : CW_WORLD_PLAYER)
          && w.len == sizeof ticket && (!resume || w.id == slot), "identity");
  slot = w.id;
  memcpy(ticket, w.data, sizeof ticket);
  if (resume) {
    bool seen = false;
    while ((w = next()).kind != CW_WORLD_SYNCED) {
      if (camera ? w.kind != CW_WORLD_UPDATE : (w.kind != CW_WORLD_SELF || w.id != slot)) continue;
      require(w.len == sizeof restored, "restored scoreboard");
      memcpy(restored, w.data, sizeof restored);
      seen = true;
    }
    require(seen, "resume snapshot");
  }
}

int main(int argc, char **argv) {
  if (argc != 3) return 1;
  int id = atoi(argv[1]);
  bool camera = id == 5;
  char url[128], line[256];
  snprintf(url, sizeof url, "ws://127.0.0.1:%s/flag%s", argv[2], camera ? "?spectate=1" : "");
  while (fgets(line, sizeof line, stdin)) {
    if (strstr(line, "\"disconnect\":true")) {
      cw_net_transport_destroy(ws);
      ws = NULL;
      puts("{\"offline\":true}");
    } else {
      int round;
      require(sscanf(line, "{\"round\":%d", &round) == 1 && round >= 0 && round < 255, "round");
      bool claim = strstr(line, "\"claim\":true") != NULL;
      bool resume = strstr(line, "\"resume\":true") != NULL;
      if (!ws) connect_peer(url, camera, resume);
      uint8_t input[] = {(uint8_t)id, (uint8_t)round, claim};
      /* Submit a real forbidden command. Require the server to evict
       * the camera, then resume its original read-only identity. */
      if (camera && claim) {
        require(cw_net_world_input(ws, 0, round + 1, input, sizeof input), "spectator claim");
        cw_world_event ignored;
        while (receive(&ignored)) {}
        cw_net_transport_destroy(ws);
        connect_peer(url, true, true);
      }
      if (camera) require(cw_net_world_watch(ws, 0, 0, 0), "camera");
      else require(cw_net_world_input(ws, 0, round + 1, input, sizeof input), "claim");
      bool synced = !camera, observed = false;
      uint8_t scores[4] = {0};
      if (camera && claim && restored[0] == round) {
        memcpy(scores, restored + 1, sizeof scores);
        observed = true;
      }
      while (!synced || !observed) {
        cw_world_event w = next();
        if (camera && w.kind == CW_WORLD_SYNCED) synced = true;
        if (w.kind != (camera ? CW_WORLD_UPDATE : CW_WORLD_SELF)) continue;
        require(w.len == 5, "scoreboard");
        if (w.data[0] != round) continue;
        if (!camera) require(w.id == slot && w.sequence == (uint32_t)round + 1, "ack");
        memcpy(scores, w.data + 1, sizeof scores);
        observed = true;
      }
      printf("{\"round\":%d,", round);
      if (resume) {
        require(restored[0] == round - 1, "missed round");
        printf("\"restored\":[%u,%u,%u,%u],", restored[1], restored[2], restored[3], restored[4]);
      }
      printf("\"scores\":[%u,%u,%u,%u]}\n", scores[0], scores[1], scores[2], scores[3]);
    }
    fflush(stdout);
  }
  cw_net_transport_destroy(ws);
  return 0;
}
