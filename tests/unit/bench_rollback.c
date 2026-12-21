/* Measure the same mover as unit_net in a lossy full mesh. The independent
 * reference runs first and never contributes to peer advance timings. */
#include "cartwheel/platform.h"
#include "rollback_mover.h"
#include <stdio.h>
#include <stdlib.h>
#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <psapi.h>
static double now_ms(void) {
  LARGE_INTEGER t, hz;
  if (!QueryPerformanceFrequency(&hz) || !QueryPerformanceCounter(&t)) exit(1);
  return (double)t.QuadPart*1000/(double)hz.QuadPart;
}
static double cpu_time_ms(void) {
  FILETIME start, end, kernel, user;
  if (!GetProcessTimes(GetCurrentProcess(), &start, &end, &kernel, &user)) exit(1);
  return ((double)kernel.dwHighDateTime*4294967296.0 + kernel.dwLowDateTime +
          (double)user.dwHighDateTime*4294967296.0 + user.dwLowDateTime) / 10000.0;
}
static long long peak_bytes(void) {
  PROCESS_MEMORY_COUNTERS mem;
  if (!K32GetProcessMemoryInfo(GetCurrentProcess(), &mem, sizeof mem)) exit(1);
  return (long long)mem.PeakWorkingSetSize;
}
#else
#include <sys/resource.h>
#include <time.h>

static double now_ms(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t)) exit(1);
  return (double)t.tv_sec*1000 + (double)t.tv_nsec/1e6;
}

static double cpu_time_ms(void) {
  clock_t cpu = clock();
  if (cpu == (clock_t)-1) exit(1);
  return (double)cpu*1000/CLOCKS_PER_SEC;
}
static long long peak_bytes(void) {
  struct rusage usage;
  if (getrusage(RUSAGE_SELF, &usage)) exit(1);
#ifdef __APPLE__
  return usage.ru_maxrss;
#else
  return (long long)usage.ru_maxrss * 1024;
#endif
}
#endif

enum { MAX_ROUNDS = 3600, HZ = 60 };
static double advances[MAX_ROUNDS * CW_NET_MAX_PEERS];
static double lag[MAX_ROUNDS * CW_NET_MAX_PEERS];
static int sampled[CW_NET_MAX_PEERS][MAX_ROUNDS];
static double local_apply[MAX_ROUNDS * CW_NET_MAX_PEERS];
static double confirmation[MAX_ROUNDS * CW_NET_MAX_PEERS];
static uint32_t reference[MAX_ROUNDS + 1];

static int compare(const void *a, const void *b) {
  double x = *(const double *)a, y = *(const double *)b;
  return (x > y) - (x < y);
}
static void distribution(const char *key, double *values, int n) {
  qsort(values, (size_t)n, sizeof(double), compare);
  printf(",\"%s\":{\"samples\":%d,\"p95\":%.9g,\"p99\":%.9g,\"max\":%.9g}", key, n,
         values[(n * 95 - 1) / 100], values[(n * 99 - 1) / 100], values[n-1]);
}
static int option(const char *name, int lo, int hi) {
  const char *s = getenv(name);
  char *end;
  long n = s ? strtol(s, &end, 10) : -1;
  if (!s || !*s || *end || n < lo || n > hi) {
    fprintf(stderr, "Run through tools/bench-rollback.mjs (invalid %s)\n", name);
    exit(2);
  }
  return (int)n;
}
static void run(void *user) {
  (void)user;
  int players = option("CW_MESH_PLAYERS", 2, CW_NET_MAX_PEERS);
  int rounds = option("CW_MESH_ROUNDS", 720, MAX_ROUNDS);
  int loss = option("CW_MESH_LOSS", 0, 20);
  int delay = option("CW_MESH_DELAY", 0, 4);
  int prediction = option("CW_MESH_PREDICTION", 8, 48);
  int latency = option("CW_MESH_LATENCY", 0, 200);
  int jitter = option("CW_MESH_JITTER", 0, 200);
  int dup = option("CW_MESH_DUP", 0, 100);
  int seed = option("CW_MESH_SEED", 1, 2147483640);
  const double dt = 1.0 / HZ;
  cw_node_type_register(&rbm_type);
  // A UDP child owns one peer and a private reference. The parent coordinates
  // port discovery and frame pacing only. Inputs never travel over stdio.
  int slot = getenv("CW_MESH_SLOT") ? option("CW_MESH_SLOT", 0, players-1) : -1;
  cw_net_loopback *hub = slot < 0 ? cw_net_loopback_new() : NULL;
  int first = slot < 0 ? 0 : slot, end = slot < 0 ? players : slot+1;
  cw_net_session *sessions[CW_NET_MAX_PEERS];
  cw_net_transport *links[CW_NET_MAX_PEERS];
  cw_tree *trees[CW_NET_MAX_PEERS+1];
  cw_rollback *games[CW_NET_MAX_PEERS+1];
  for (int i = 0; i <= players; i++) {
    if (i != players && (i < first || i >= end)) continue;
    char name[32];
    if (i < players) {
      snprintf(name, sizeof name, "mesh%d", i);
      cw_net_sim_desc sd = { .latency=latency/1000.0, .jitter=jitter/1000.0,
                             .dup=(float)dup/100, .loss=(float)loss/100, .seed=(unsigned)(seed+i) };
      cw_net_transport *base = hub ? cw_net_loopback_endpoint(hub, name) : cw_net_udp_loopback_new(0);
      if (!base) exit(1);
      if (!hub) {
        printf("port %d\n", cw_net_udp_port(base));
        fflush(stdout);
      }
      links[i] = cw_net_sim_new(base, &sd);
      sessions[i] = cw_net_session_new(&(cw_net_session_desc){links[i], i, 0xAB, 0});
      for (int j = 0; j < i; j++) {
        if (hub) snprintf(name, sizeof name, "loop:mesh%d", j);
        else {
          int port;
          if (scanf("%d", &port) != 1 || port < 1 || port > 65535) exit(1);
          snprintf(name, sizeof name, "udp:127.0.0.1:%d", port);
        }
        cw_net_connect(sessions[i], name);
      }
    }
    trees[i] = cw_tree_new();
    cw_tree_seed(trees[i], 99);
    for (int p = 0; p < players; p++) {
      snprintf(name, sizeof name, "P%d", p);
      cw_node m = cw_node_new("TestRBMover", name);
      cw_node_set(m, "player", cw_val_int(p));
      cw_node_add_child(cw_tree_root(trees[i]), m);
    }
    games[i] = cw_rollback_new(&(cw_rollback_desc){
      .session=i < players ? sessions[i] : NULL, .tree=trees[i], .players=players,
      .input_size=CW_ROLLBACK_MAX_INPUT, .input_delay=delay, .max_prediction=prediction,
      .hash_interval=10, .dt=dt, .sample_input=rb_sample,
      .no_rollback=i==0 && getenv("CW_MESH_CONTROL")!=NULL });
  }
  for (int step = 0; step < rounds; step++) {
    cw_rollback_advance(games[players], step * dt);
    if (!cw_rollback_state_hash(games[players], (uint64_t)step+1, &reference[step+1])) {
      fprintf(stderr, "Missing local tick %d\n", step+1);
      exit(1);
    }
  }
  int verified[CW_NET_MAX_PEERS] = {0};
  int common = 0, inputs = 0;
  if (!hub) { puts("ready"); fflush(stdout); }
  double cpu = cpu_time_ms();
  double start = now_ms();
  for (int step = 0; step < rounds; step++) {
    if (!hub) {
      int frame;
      if (scanf("%d", &frame) != 1 || frame != step) exit(1);
    }
    for (int i = first; i < end; i++) {
      double a = now_ms();
      int ran = cw_rollback_advance(games[i], step * dt);
      advances[step*players+i] = now_ms()-a;
      uint64_t tick = cw_rollback_tick(games[i]), known = cw_rollback_confirmed_tick(games[i]);
      if (ran) sampled[i][tick-1] = step;
      int confirmed = (int)(tick < known ? tick : known);
      lag[step*players+i] = (double)(tick-confirmed);
      while (verified[i] < confirmed) {
        uint32_t hash = 0;
        int t = ++verified[i];
        if (t > rounds || !cw_rollback_state_hash(games[i], (uint64_t)t, &hash) || hash != reference[t]) {
          fprintf(stderr, "Reference mismatch at peer %d tick %d expected %u actual %u\n", i, t, t <= rounds ? reference[t] : 0, hash);
          exit(1);
        }
      }
      if (!hub) {
        printf("[%d,%d,%d,%.9g]\n", (int)tick, confirmed, ran, advances[step*players+i]);
        fflush(stdout);
      }
    }
    if (!hub) continue;
    // Input sampled at tick t is applied at t + delay. State t + delay + 1
    // has consumed it. Only count the input once every peer agrees.
    int through = verified[0];
    for (int i = 1; i < players; i++) if (verified[i] < through) through = verified[i];
    while (common < through) {
      int t = common++ - delay;
      if (t >= 0) for (int i = 0; i < players; i++) {
        local_apply[inputs] = (sampled[i][t+delay] - sampled[i][t]) * dt * 1000;
        confirmation[inputs++] = (step - sampled[i][t]) * dt * 1000;
      }
    }
  }
  double ms = now_ms()-start;
  double cpu_ms = cpu_time_ms()-cpu;
  long long peak = peak_bytes();
  printf("{\"players\":%d,\"rounds\":%d,\"lossPercent\":%d,\"delayTicks\":%d,\"hz\":%d,"
         "\"ms\":%.9g,\"cpuMs\":%.9g,\"peakRssBytes\":%lld", players, rounds, loss, delay, HZ, ms, cpu_ms, peak);
  printf(",\"maxPredictionTicks\":%d", prediction);
  printf(",\"conditions\":{\"latencyMs\":%d,\"jitterMs\":%d,\"duplicatePercent\":%d,\"networkSeed\":%d}",
         latency, jitter, dup, seed);
  if (hub) {
    distribution("advanceMs", advances, rounds*players);
    distribution("predictionTicks", lag, rounds*players);
    if (!inputs) exit(1);
    distribution("localApplyMs", local_apply, inputs);
    distribution("confirmationMs", confirmation, inputs);
  }
  printf(",\"peers\":[");
  for (int i = first; i < end; i++) {
    cw_rollback_stats s = cw_rollback_get_stats(games[i]);
    cw_net_sim_stats sim = cw_net_sim_get_stats(links[i]);
    unsigned bytes = 0;
    for (int j = 0; j < players; j++) if (i != j) bytes += cw_net_get_peer_stats(sessions[i], j).bytes_sent;
    printf("%s{\"verified\":%d,\"hashes\":%u,\"desyncs\":%u,\"corrections\":%u,\"resimTicks\":%u,"
           "\"maxDepth\":%u,\"stalls\":%u,\"syncWaits\":%u,\"sentBytes\":%u,\"packets\":%u,"
           "\"dropped\":%u,\"duplicated\":%u,\"stateBytes\":%u,\"rollbackMs\":%.9g,\"saveMs\":%.9g",
           i != first ? "," : "", verified[i], s.hashes_checked, s.desyncs, s.rollbacks, s.resim_ticks,
           s.max_depth, s.stalls, s.sync_waits, bytes, sim.sent, sim.dropped, sim.duplicated, s.state_bytes,
           s.rollback_ms_total, s.save_ms_total);
    if (!hub) {
      printf(",\"receivedByPeer\":[");
      for (int j = 0; j < players; j++)
        printf("%s%u", j ? "," : "", i == j ? 0 : cw_net_get_peer_stats(sessions[i], j).packets_received);
      printf("]");
    }
    printf("}");
  }
  puts("]}");
  for (int i = 0; i <= players; i++) {
    if (i != players && (i < first || i >= end)) continue;
    cw_rollback_free(games[i]);
    if (i < players) cw_net_session_free(sessions[i]);
    cw_tree_free(trees[i]);
  }
  if (hub) cw_net_loopback_free(hub);
}
cw_app_desc cw_main(int argc, char **argv) {
  (void)argc; (void)argv;
  return (cw_app_desc){ .title="Rollback mesh", .width=64, .height=64, .init=run };
}
