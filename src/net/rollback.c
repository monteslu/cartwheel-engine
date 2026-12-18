/* Rollback netcode on the deterministic fixed step (cartwheel/net.h).
 *
 * Tick T means "simulate the tree from state[T] with every player's input for
 * T, giving state[T+1]". state[] is a ring of tree snapshots; inputs are a
 * ring of known inputs per player plus the input each simulated tick USED
 * (known or predicted), which is what a late input is compared against.
 *
 * RB_INPUT [u8 player][u32 start][u8 count][u32 ack][u32 sender_tick][count * input_size]
 *   ack: how many of the DESTINATION player's inputs the sender has (contiguous
 *   from tick 0), so the destination resends only from there.
 * RB_HASH  [u32 tick][u32 hash]   the confirmed state after `tick` ticks */
#include <stdio.h>
#include <math.h>
#include <stdlib.h>

#include "net_internal.h"
#include "debug/reply_internal.h"
#include "cartwheel/core.h"
#include "scene/scene_internal.h"

#define IN_RING 256
#define HASH_RING 1024
#define REMOTE_HASHES 64
#define NO_TICK UINT64_MAX

typedef struct replay_checkpoint {
  cw_state *state;
  uint32_t hash, checked, desyncs, differences;
  int64_t first_desync, first_difference;
} replay_checkpoint;

typedef struct replay_edit {
  uint32_t tick;
  int player;
  uint8_t data[CW_ROLLBACK_MAX_INPUT];
} replay_edit;

struct cw_rollback {
  cw_rollback_desc d;
  int local;   /* local slot, -1 when every player is local */
  bool started, resim;
  uint32_t protocol;
  uint64_t tick, sim_tick;
  uint8_t known[IN_RING][CW_NET_MAX_PEERS][CW_ROLLBACK_MAX_INPUT];
  uint8_t used[IN_RING][CW_NET_MAX_PEERS][CW_ROLLBACK_MAX_INPUT];
  bool have[IN_RING][CW_NET_MAX_PEERS];
  uint64_t have_tick[IN_RING][CW_NET_MAX_PEERS]; /* which tick a `have` slot holds */
  uint64_t have_until[CW_NET_MAX_PEERS];         /* every input of p before this tick is known */
  bool dropped[CW_NET_MAX_PEERS];
  uint64_t remote_ack[CW_NET_MAX_PEERS];         /* the peer has our inputs before this tick */
  uint64_t remote_tick[CW_NET_MAX_PEERS];
  bool waited_last;
  int nstates;
  cw_state **states;
  uint64_t *state_tick;
  uint64_t rollback_from;
  uint32_t hash[HASH_RING];
  uint64_t hashed_until; /* hashes exist for ticks < hashed_until */
  struct { uint64_t tick; uint32_t hash; bool set; } rhash[CW_NET_MAX_PEERS][REMOTE_HASHES];
  uint8_t *replay;
  size_t stride;
  uint32_t replay_ticks;
  replay_checkpoint *points;
  uint32_t spacing, point_count, seek_from, seek_steps, differences;
  int64_t first_difference;
  uint64_t hash_begin;
  CW_ARRAY(replay_edit) edits;
  cw_rollback_trace_fn trace;
  void *trace_user;
  uint64_t first_trace, last_trace;
  cw_rollback_stats st;
};

static void free_nothing(void *p) { (void)p; }

cw_rollback *cw_rollback_of(cw_tree *t) { return t ? cw_tree_slot(t, "cw.rollback") : NULL; }
bool cw_rollback_resimulating(cw_rollback *rb) { return rb->resim; }
uint64_t cw_rollback_tick(cw_rollback *rb) { return rb->tick; }
cw_rollback_stats cw_rollback_get_stats(cw_rollback *rb) { return rb->st; }

static uint64_t confirmed(cw_rollback *rb) {
  uint64_t c = NO_TICK;
  for (int p = 0; p < rb->d.players; p++) c = CW_MIN(c, rb->have_until[p]);
  return c;
}
uint64_t cw_rollback_confirmed_tick(cw_rollback *rb) { return confirmed(rb); }

const void *cw_rollback_input(cw_tree *t, int player) {
  static const uint8_t zero[CW_ROLLBACK_MAX_INPUT];
  cw_rollback *rb = cw_rollback_of(t);
  if (!rb || player < 0 || player >= rb->d.players) return zero;
  return rb->used[rb->sim_tick % IN_RING][player];
}

static replay_checkpoint *checkpoint_at(cw_rollback *rb, uint64_t tick) {
  if (!rb->points || tick >= rb->replay_ticks || tick % rb->spacing) return NULL;
  return &rb->points[tick/rb->spacing];
}

static cw_state *state_at(cw_rollback *rb, uint64_t tick) {
  replay_checkpoint *cp = checkpoint_at(rb, tick);
  if (cp) return tick <= rb->tick ? cp->state : NULL;
  int i = (int)(tick % (uint64_t)rb->nstates);
  return rb->state_tick[i] == tick ? rb->states[i] : NULL;
}
static void save_state(cw_rollback *rb, uint64_t tick) {
  int i = (int)(tick % (uint64_t)rb->nstates);
  double t0 = cw__net_wall_ms();
  replay_checkpoint *cp = checkpoint_at(rb, tick);
  if (cp && !cp->state) cp->state = cw_state_new();
  cw_state *state = cp ? cp->state : rb->states[i];
  cw_state_save(state, rb->d.tree);
  rb->st.save_ms_total += cw__net_wall_ms() - t0;
  rb->state_tick[i] = cp ? NO_TICK : tick;
  rb->st.state_bytes = (uint32_t)cw_state_bytes(state);
}

/* record a known input; flags a rollback when a simulated tick used another */
static void put_input(cw_rollback *rb, int p, uint64_t t, const uint8_t *in) {
  if (t < rb->have_until[p] || t >= rb->tick + IN_RING / 2) return;
  int slot = (int)(t % IN_RING);
  if (rb->have[slot][p] && rb->have_tick[slot][p] == t) return;
  memcpy(rb->known[slot][p], in, (size_t)rb->d.input_size);
  rb->have[slot][p] = true;
  rb->have_tick[slot][p] = t;
  if (t < rb->tick && memcmp(rb->used[slot][p], in, (size_t)rb->d.input_size)) {
    rb->st.mispredictions++;
    if (rb->rollback_from == NO_TICK || t < rb->rollback_from) rb->rollback_from = t;
  }
  while (rb->have[rb->have_until[p] % IN_RING][p] && rb->have_tick[rb->have_until[p] % IN_RING][p] == rb->have_until[p])
    rb->have_until[p]++;
}

static void compare_hash(cw_rollback *rb, int p, uint64_t tick, uint32_t theirs) {
  uint32_t ours = rb->hash[tick % HASH_RING];
  rb->st.hashes_checked++;
  if (ours != theirs) {
    rb->st.desyncs++;
    if (rb->st.first_desync_tick < 0) {
      rb->st.first_desync_tick = (int64_t)tick;
      if (rb->replay) cw_error("rollback: replay diverged at tick %llu (actual %08x, recorded %08x)", (unsigned long long)tick, ours, theirs);
      else cw_error("rollback: DESYNC with player %d at tick %llu (ours %08x, theirs %08x)", p, (unsigned long long)tick, ours, theirs);
    }
  }
}

static void on_input(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)s;
  cw_rollback *rb = user;
  cw__rbuf r = { data, len, 0, false };
  int p = cw__r_u8(&r);
  uint32_t start = cw__r_u32(&r);
  int count = cw__r_u8(&r);
  uint32_t ack = cw__r_u32(&r), their_tick = cw__r_u32(&r);
  if (r.bad || p != from || p >= rb->d.players || r.pos + count * rb->d.input_size > len) return;
  if (ack > rb->remote_ack[p]) rb->remote_ack[p] = ack;
  if (their_tick > rb->remote_tick[p]) rb->remote_tick[p] = their_tick;
  for (int i = 0; i < count; i++) put_input(rb, p, (uint64_t)start + (uint64_t)i, data + r.pos + i * rb->d.input_size);
}
static void on_hash(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)s;
  cw_rollback *rb = user;
  cw__rbuf r = { data, len, 0, false };
  uint64_t tick = cw__r_u32(&r);
  uint32_t h = cw__r_u32(&r);
  if (r.bad || from >= rb->d.players) return;
  if (tick < rb->hashed_until && tick + HASH_RING > rb->hashed_until) compare_hash(rb, from, tick, h);
  else {
    int i = (int)(tick % REMOTE_HASHES);
    rb->rhash[from][i].tick = tick;
    rb->rhash[from][i].hash = h;
    rb->rhash[from][i].set = true;
  }
}
static void on_peer(cw_net_session *s, int player, bool connected, void *user) {
  (void)s;
  cw_rollback *rb = user;
  if (rb->d.wait_for_reconnect) return; /* never confirm a prediction just because the link closed */
  if (!connected && player < rb->d.players && rb->started) {
    rb->dropped[player] = true;
    cw_warn("rollback: player %d dropped; its input repeats from now on", player);
  }
}

static void bind_session(cw_rollback *rb, cw_net_session *session) {
  if (rb->d.session) {
    cw_net_on_message(rb->d.session, CW__NM_RB_INPUT, NULL, NULL);
    cw_net_on_message(rb->d.session, CW__NM_RB_HASH, NULL, NULL);
    cw_net_off_peer(rb->d.session, on_peer, rb);
  }
  rb->d.session = session;
  if (session) {
    cw_net_on_message(session, CW__NM_RB_INPUT, on_input, rb);
    cw_net_on_message(session, CW__NM_RB_HASH, on_hash, rb);
    cw_net_on_peer(session, on_peer, rb);
  }
}

bool cw_rollback_rebind(cw_rollback *rb, cw_net_session *session) {
  if (!rb || !rb->started || !rb->d.wait_for_reconnect) return false;
  if (session == rb->d.session) return true;
  if (session && (cw_net_local_player(session) != rb->local ||
                  cw__net_protocol(session) != rb->protocol || !cw__net_rollback_available(session))) return false;
  bind_session(rb, session);
  return true;
}

cw_rollback *cw_rollback_new(const cw_rollback_desc *desc) {
  CW_ASSERT(desc->tree, "cw_rollback_desc.tree is required");
  CW_ASSERT(desc->players >= 1 && desc->players <= CW_NET_MAX_PEERS, "players: 1..CW_NET_MAX_PEERS");
  CW_ASSERT(desc->input_size >= 1 && desc->input_size <= CW_ROLLBACK_MAX_INPUT, "input_size: 1..CW_ROLLBACK_MAX_INPUT bytes");
  CW_ASSERT(desc->sample_input, "cw_rollback_desc.sample_input is required");
  cw_rollback *rb = cw_calloc(1, sizeof *rb, CW_MEM_CORE);
  rb->d = *desc;
  if (rb->d.input_delay < 0) rb->d.input_delay = 0; /* 0 is a real value: no delay */
  if (rb->d.max_prediction <= 0) rb->d.max_prediction = 8;
  CW_ASSERT(rb->d.max_prediction + rb->d.input_delay < IN_RING / 4, "max_prediction + input_delay must stay under 64");
  if (rb->d.hash_interval <= 0) rb->d.hash_interval = 10;
  if (rb->d.dt <= 0) rb->d.dt = 1.0 / 60;
  rb->local = -1;
  rb->rollback_from = NO_TICK;
  rb->st.first_desync_tick = -1;
  rb->nstates = rb->d.max_prediction + 3;
  rb->states = cw_calloc((size_t)rb->nstates, sizeof *rb->states, CW_MEM_CORE);
  rb->state_tick = cw_calloc((size_t)rb->nstates, sizeof *rb->state_tick, CW_MEM_CORE);
  for (int i = 0; i < rb->nstates; i++) {
    rb->states[i] = cw_state_new();
    rb->state_tick[i] = NO_TICK;
  }
  /* the first input_delay ticks have no input: neutral and known for everyone */
  for (int p = 0; p < rb->d.players; p++) {
    for (int t = 0; t < rb->d.input_delay; t++) {
      rb->have[t][p] = true;
      rb->have_tick[t][p] = (uint64_t)t;
    }
    rb->have_until[p] = (uint64_t)rb->d.input_delay;
  }
  cw_tree_set_slot(rb->d.tree, "cw.rollback", rb, free_nothing);
  rb->d.session = NULL;
  if (desc->session) {
    rb->protocol = cw__net_protocol(desc->session);
    bind_session(rb, desc->session);
  }
  return rb;
}

static int edit_index(cw_rollback *rb, uint32_t tick, int player) {
  int lo = 0, hi = rb->edits.count;
  while (lo < hi) {
    int mid = lo + (hi-lo)/2;
    replay_edit *e = &rb->edits.data[mid];
    if (e->tick < tick || (e->tick == tick && e->player < player)) lo = mid+1;
    else hi = mid;
  }
  return lo;
}

bool cw_rollback_replay_index(cw_rollback *rb, uint32_t extra) {
  if (!rb || !rb->replay || rb->hashed_until || extra > 256) return false;
  cw_free(rb->points);
  rb->spacing = 1 + (rb->replay_ticks-1)/(extra+1);
  rb->point_count = 1 + (rb->replay_ticks-1)/rb->spacing;
  rb->points = cw_calloc(rb->point_count, sizeof *rb->points, CW_MEM_CORE);
  return true;
}

cw_rollback_replay_info cw_rollback_replay_get_info(cw_rollback *rb) {
  cw_rollback_replay_info info = { .first_edit = -1, .first_difference = -1 };
  if (!rb || !rb->replay) return info;
  info.edits = (uint32_t)rb->edits.count;
  if (info.edits) info.first_edit = rb->edits.data[0].tick;
  info.first_difference = rb->first_difference;
  info.different_states = rb->differences;
  info.seek_from = rb->seek_from;
  info.seek_steps = rb->seek_steps;
  for (uint32_t i = 0; i < rb->point_count; i++) if (rb->points[i].state) {
    info.checkpoints++;
    info.checkpoint_bytes += cw_state_bytes(rb->points[i].state);
  }
  return info;
}

bool cw_rollback_replay_edit(cw_rollback *rb, uint32_t tick, int player, const void *data, size_t bytes) {
  if (!rb || !rb->replay || tick < rb->tick || tick >= rb->replay_ticks ||
      player < 0 || player >= rb->d.players || bytes != (data ? (size_t)rb->d.input_size : 0)) return false;
  size_t offset = tick * rb->stride + 4 + (size_t)player * rb->d.input_size;
  int i = edit_index(rb, tick, player);
  bool found = i < rb->edits.count && rb->edits.data[i].tick == tick && rb->edits.data[i].player == player;
  if (!data || !memcmp(rb->replay + offset, data, bytes)) {
    if (!found) return true;
    rb->edits.count--;
    memmove(rb->edits.data+i, rb->edits.data+i+1, (size_t)(rb->edits.count-i)*sizeof(replay_edit));
  } else {
    replay_edit e = { .tick = tick, .player = player };
    memcpy(e.data, data, bytes);
    if (!found) {
      cw_array_push(&rb->edits, e);
      memmove(rb->edits.data+i+1, rb->edits.data+i, (size_t)(rb->edits.count-i-1)*sizeof e);
    }
    rb->edits.data[i] = e;
  }
  /* Input T cannot affect state T. Keep its checkpoint and all earlier ones. */
  for (uint32_t j = tick/rb->spacing+1; j < rb->point_count; j++) {
    cw_state_free(rb->points[j].state);
    rb->points[j].state = NULL;
  }
  return true;
}

static void replay_read(cw_rollback *rb, uint32_t tick, int player, void *out) {
  size_t offset = tick * rb->stride + 4 + (size_t)player * rb->d.input_size;
  int i = edit_index(rb, tick, player);
  replay_edit *e = i < rb->edits.count ? &rb->edits.data[i] : NULL;
  const uint8_t *input = e && e->tick == tick && e->player == player ? e->data : rb->replay + offset;
  memcpy(out, input, (size_t)rb->d.input_size);
}

static void replay_input(cw_rollback *rb, int player, void *out, void *user) {
  (void)user;
  replay_read(rb, (uint32_t)rb->tick, player, out);
}

/* CWR1: magic, player count, input width, source flag, reserved byte,
 * tick count, fixed dt, initial hash, then (all inputs, resulting hash)
 * per tick and a trailing FNV checksum. CWB1 inserts ordered overrides
 * (tick, slot, bytes) before the checksum. Integers are little endian. */
cw_rollback *cw_rollback_replay_new(cw_tree *tree, int players, int input_size, double dt, const void *data, size_t bytes) {
  if (!tree || cw_rollback_of(tree) || !data || bytes < 28 || bytes > INT32_MAX) return NULL;
  bool branch = !memcmp(data, "CWB1", 4);
  if (!branch && memcmp(data, "CWR1", 4)) return NULL;
  cw__rbuf r = { data, (int)bytes, 4, false };
  if (players < 1 || players > CW_NET_MAX_PEERS || players != cw__r_u8(&r) ||
      input_size < 1 || input_size > CW_ROLLBACK_MAX_INPUT || input_size != cw__r_u8(&r) ||
      cw__r_u8(&r) > 1 || cw__r_u8(&r) != 0) return NULL;
  uint32_t ticks = cw__r_u32(&r);
  size_t stride = 4 + players * input_size;
  uint64_t base = 28 + (uint64_t)ticks * stride;
  if (!(dt > 0 && isfinite(dt)) || cw__r_f64(&r) != dt || !ticks || bytes < base) return NULL;
  size_t extra = bytes - (size_t)base, entry = 5 + input_size;
  if (branch != (extra != 0) || extra % entry || extra/entry > 65536) return NULL;
  r.pos = (int)bytes - 4;
  if (cw__r_u32(&r) != cw_hash32(data, bytes-4, CW_HASH32_INIT)) return NULL;
  r.pos = (int)base - 4;
  int64_t previous = -1;
  for (size_t i = 0; i < extra; i += entry) {
    uint32_t tick = cw__r_u32(&r);
    int player = cw__r_u8(&r);
    int64_t key = (int64_t)tick * players + player;
    if (tick >= ticks || player >= players || key <= previous) return NULL;
    size_t offset = 24 + tick * stride + (size_t)player * input_size;
    if (!memcmp(r.p + offset, r.p + r.pos, (size_t)input_size)) return NULL;
    previous = key;
    r.pos += input_size;
  }
  cw_rollback *rb = cw_rollback_new(&(cw_rollback_desc){ .tree = tree, .players = players, .input_size = input_size,
                                                        .dt = dt, .sample_input = replay_input });
  rb->replay = cw_alloc((size_t)base-24, CW_MEM_CORE);
  memcpy(rb->replay, (const uint8_t *)data + 20, (size_t)base-24);
  rb->stride = stride;
  rb->replay_ticks = ticks;
  rb->first_difference = -1;
  cw_rollback_replay_index(rb, 0);
  r.pos = (int)base - 4;
  for (size_t i = 0; i < extra; i += entry) {
    uint32_t tick = cw__r_u32(&r);
    int player = cw__r_u8(&r);
    cw_rollback_replay_edit(rb, tick, player, r.p + r.pos, (size_t)input_size);
    r.pos += input_size;
  }
  return rb;
}

uint32_t cw_rollback_replay_ticks(cw_rollback *rb) { return rb ? rb->replay_ticks : 0; }

void cw_rollback_set_no_rollback(cw_rollback *rb, bool on) {
  if (rb) rb->d.no_rollback = on;
}

void cw_rollback_free(cw_rollback *rb) {
  if (!rb) return;
  if (cw_tree_slot(rb->d.tree, "cw.rollback") == rb) cw_tree_set_slot(rb->d.tree, "cw.rollback", NULL, NULL);
  bind_session(rb, NULL);
  for (int i = 0; i < rb->nstates; i++) cw_state_free(rb->states[i]);
  for (uint32_t i = 0; i < rb->point_count; i++) cw_state_free(rb->points[i].state);
  cw_free(rb->points);
  cw_array_free(&rb->edits);
  cw_free(rb->replay);
  cw_free(rb->states);
  cw_free(rb->state_tick);
  cw_free(rb);
}

bool cw_rollback_state_hash(cw_rollback *rb, uint64_t tick, uint32_t *hash) {
  if (tick < rb->hash_begin || tick >= rb->hashed_until || rb->hashed_until - tick > HASH_RING) return false;
  *hash = rb->hash[tick % HASH_RING];
  return true;
}

/* simulate tick t from the current tree state (which must be state[t]) */
static void sim_tick(cw_rollback *rb, uint64_t t) {
  int slot = (int)(t % IN_RING);
  for (int p = 0; p < rb->d.players; p++) {
    if (rb->have[slot][p] && rb->have_tick[slot][p] == t) memcpy(rb->used[slot][p], rb->known[slot][p], (size_t)rb->d.input_size);
    else { /* predict: the player's newest known input */
      uint64_t last = rb->have_until[p] - 1;
      memcpy(rb->used[slot][p], rb->known[last % IN_RING][p], (size_t)rb->d.input_size);
    }
  }
  rb->sim_tick = t;
  cw_tree_fixed_update(rb->d.tree, rb->d.dt);
  save_state(rb, t + 1);
}

static void send_inputs(cw_rollback *rb) {
  cw_net_session *s = rb->d.session;
  int me = rb->local;
  if (!s || me < 0) return;
  uint64_t newest = rb->have_until[me]; /* exclusive */
  for (int p = 0; p < rb->d.players; p++) {
    if (p == me || !cw_net_peer_connected(s, p)) continue;
    /* A disconnected peer may already be behind us when we enter
     * prediction. Retain both peers' prediction windows for recovery. */
    uint64_t window = rb->d.wait_for_reconnect ? IN_RING / 2 : 64;
    uint64_t start = CW_MAX(rb->remote_ack[p], newest > window ? newest - window : 0);
    /* Keep sending the ack even when there are no new inputs. A full
     * resend window of wide inputs needs more than one message. */
    const int capacity = (CW_NET_MAX_MESSAGE - 14) / rb->d.input_size;
    do {
      int count = start < newest ? CW_MIN((int)(newest - start), capacity) : 0;
      uint8_t buf[CW_NET_MAX_MESSAGE];
      cw__wbuf w = { buf, 0, sizeof buf, false };
      cw__w_u8(&w, (uint8_t)me);
      cw__w_u32(&w, (uint32_t)start);
      cw__w_u8(&w, (uint8_t)count);
      cw__w_u32(&w, (uint32_t)rb->have_until[p]);
      cw__w_u32(&w, (uint32_t)rb->tick);
      for (int i = 0; i < count; i++) cw__w_bytes(&w, rb->known[(start + (uint64_t)i) % IN_RING][me], rb->d.input_size);
      if (!w.overflow) cw_net_send(s, p, CW_NET_UNRELIABLE, CW__NM_RB_INPUT, buf, w.len);
      start += (uint64_t)count;
    } while (start < newest);
  }
}

bool cw_rollback_set_trace(cw_rollback *rb, uint64_t first, uint64_t last, cw_rollback_trace_fn fn, void *user) {
  if (!rb || (fn && (first > last || first < rb->hashed_until))) return false;
  rb->trace = fn;
  rb->trace_user = user;
  rb->first_trace = first;
  rb->last_trace = last;
  return true;
}

static void trace_inputs(cw_reply *r, cw_rollback *rb, uint64_t tick, bool used) {
  const char *hex = "0123456789abcdef";
  cw_reply_raw(r, "[");
  for (int p = 0; tick && p < rb->d.players; p++) {
    int slot = (int)((tick-1) % IN_RING);
    const uint8_t *data = used ? rb->used[slot][p] : rb->known[slot][p];
    char text[2*CW_ROLLBACK_MAX_INPUT + 1];
    for (int i = 0; i < rb->d.input_size; i++) {
      text[2*i] = hex[data[i] >> 4];
      text[2*i+1] = hex[data[i] & 15];
    }
    text[2*rb->d.input_size] = 0;
    cw_reply_printf(r, "%s\"%s\"", p ? "," : "", text);
  }
  cw_reply_raw(r, "]");
}

static void trace_confirmed(cw_rollback *rb, const cw_state *st, uint64_t t, uint32_t h) {
  cw_reply r = { 0 };
  cw_reply_printf(&r, "{\"version\":1,\"first\":%llu,\"last\":%llu,\"tick\":%llu,\"hash\":%u,"
    "\"players\":%d,\"inputSize\":%d,\"dt\":%.17g,\"known\":", (unsigned long long)rb->first_trace,
    (unsigned long long)rb->last_trace, (unsigned long long)t, h, rb->d.players, rb->d.input_size, rb->d.dt);
  trace_inputs(&r, rb, t, false);
  cw_reply_raw(&r, ",\"used\":");
  trace_inputs(&r, rb, t, true);
  cw__state_trace(st, &r);
  cw_reply_raw(&r, "}\n");
  rb->trace(r.buf, r.len, rb->trace_user);
  cw_free(r.buf);
}

static void hash_confirmed(cw_rollback *rb) {
  uint64_t c = CW_MIN(confirmed(rb), rb->tick);
  for (uint64_t t = rb->hashed_until; t <= c; t++) {
    cw_state *st = state_at(rb, t);
    if (!st) { /* fell out of the ring (should not happen: the stall rule keeps it) */
      cw_warn("rollback: state %llu left the ring before it was confirmed", (unsigned long long)t);
      rb->hashed_until = t + 1;
      continue;
    }
    uint32_t h = cw_state_hash(st);
    rb->hash[t % HASH_RING] = h;
    if (rb->replay) {
      cw__rbuf expected = { rb->replay + t * rb->stride, 4, 0, false };
      uint32_t recorded = cw__r_u32(&expected);
      if (!rb->edits.count || t <= rb->edits.data[0].tick) compare_hash(rb, -1, t, recorded);
      else if (recorded != h) {
        if (!rb->differences) rb->first_difference = (int64_t)t;
        rb->differences++;
      }
      replay_checkpoint *cp = checkpoint_at(rb, t);
      if (cp) {
        cp->hash = h;
        cp->checked = rb->st.hashes_checked;
        cp->desyncs = rb->st.desyncs;
        cp->first_desync = rb->st.first_desync_tick;
        cp->differences = rb->differences;
        cp->first_difference = rb->first_difference;
      }
    }
    if (rb->trace && t >= rb->first_trace && t <= rb->last_trace) trace_confirmed(rb, st, t, h);
    rb->hashed_until = t + 1;
    if (rb->d.session && t % (uint64_t)rb->d.hash_interval == 0) {
      uint8_t buf[8];
      cw__wbuf w = { buf, 0, sizeof buf, false };
      cw__w_u32(&w, (uint32_t)t);
      cw__w_u32(&w, h);
      cw_net_send(rb->d.session, CW_NET_ALL, CW_NET_RELIABLE, CW__NM_RB_HASH, buf, w.len);
    }
    for (int p = 0; p < rb->d.players; p++) {
      int i = (int)(t % REMOTE_HASHES);
      if (rb->rhash[p][i].set && rb->rhash[p][i].tick == t) {
        compare_hash(rb, p, t, rb->rhash[p][i].hash);
        rb->rhash[p][i].set = false;
      }
    }
  }
}

int cw_rollback_advance(cw_rollback *rb, double now) {
  cw_net_session *s = rb->d.session;
  if (rb->replay && rb->tick >= rb->replay_ticks) return 0;
  rb->st.frames++;
  if (!s && rb->started) return 0; /* detached network game, never sample as all-local */
  if (s) {
    cw_net_poll(s, now);
    rb->local = cw_net_local_player(s);
    if (!rb->started) {
      bool all = rb->local >= 0 && rb->local < rb->d.players;
      for (int p = 0; p < rb->d.players && all; p++)
        if (p != rb->local && !cw_net_peer_connected(s, p)) all = false;
      if (!all) return 0; /* waiting for every player */
      rb->started = true;
      cw_info("rollback: every player is here; we are player %d of %d", rb->local, rb->d.players);
    }
  }
  if (!rb->tick && !state_at(rb, 0)) save_state(rb, 0);

  /* 1. correct mispredictions */
  if (rb->rollback_from != NO_TICK) {
    uint64_t from = rb->rollback_from;
    rb->rollback_from = NO_TICK;
    cw_state *st = state_at(rb, from);
    if (!rb->d.no_rollback && st && from < rb->tick) {
      double t0 = cw__net_wall_ms();
      cw_state_load(st, rb->d.tree);
      rb->resim = true;
      for (uint64_t t = from; t < rb->tick; t++) sim_tick(rb, t);
      rb->resim = false;
      double ms = cw__net_wall_ms() - t0;
      rb->st.rollbacks++;
      rb->st.resim_ticks += (uint32_t)(rb->tick - from);
      rb->st.max_depth = CW_MAX(rb->st.max_depth, (uint32_t)(rb->tick - from));
      rb->st.rollback_ms_total += ms;
      rb->st.rollback_ms_max = CW_MAX(rb->st.rollback_ms_max, ms);
    } else if (!st && !rb->d.no_rollback) {
      cw_error("rollback: state %llu is gone; cannot correct (raise max_prediction)", (unsigned long long)from);
    }
  }
  /* dropped players: their input repeats, and counts as known */
  for (int p = 0; p < rb->d.players; p++)
    while (rb->dropped[p] && rb->have_until[p] <= rb->tick) {
      uint64_t t = rb->have_until[p];
      put_input(rb, p, t, rb->known[(t - 1) % IN_RING][p]);
    }
  hash_confirmed(rb);

  /* 2. may we run another tick? */
  int ran = 0;
  uint64_t conf = confirmed(rb);
  bool wait = false;
  if (rb->tick >= conf + (uint64_t)rb->d.max_prediction) {
    rb->st.stalls++;
    wait = true;
  } else if (s && !rb->waited_last) {
    /* time sync: slow down a tick when clearly ahead of a remote */
    for (int p = 0; p < rb->d.players; p++) {
      if (p == rb->local || rb->dropped[p]) continue;
      double rtt = cw_net_get_peer_stats(s, p).rtt;
      double ahead = (double)rb->tick - ((double)rb->remote_tick[p] + rtt * 0.5 / rb->d.dt);
      if (ahead > 2.0) wait = true;
    }
    if (wait) rb->st.sync_waits++;
  }
  rb->waited_last = wait;
  if (!wait) {
    /* 3. sample local input for tick + delay, then simulate this tick */
    uint64_t at = rb->tick + (uint64_t)rb->d.input_delay;
    for (int p = 0; p < rb->d.players; p++) {
      if (s && p != rb->local) continue;
      uint8_t in[CW_ROLLBACK_MAX_INPUT] = { 0 };
      rb->d.sample_input(rb, p, in, rb->d.user);
      put_input(rb, p, at, in);
    }
    sim_tick(rb, rb->tick);
    rb->tick++;
    ran = 1;
    hash_confirmed(rb);
  }
  send_inputs(rb);
  if (s) cw_net_flush(s);
  return ran;
}

const cw_state *cw_rollback_saved_state(cw_rollback *rb, uint64_t tick) { return state_at(rb, tick); }

bool cw_rollback_replay_seek(cw_rollback *rb, uint32_t tick) {
  if (!rb || !rb->replay || tick > rb->replay_ticks || rb->trace || rb->resim) return false;
  rb->resim = true;
  if (!rb->hashed_until) {
    save_state(rb, 0);
    hash_confirmed(rb);
  }
  uint32_t slot = CW_MIN(tick/rb->spacing, rb->point_count-1);
  while (slot && !rb->points[slot].state) slot--;
  uint32_t from = slot * rb->spacing;
  if (rb->tick > tick || rb->tick < from) {
    replay_checkpoint *cp = &rb->points[slot];
    cw_state_load(cp->state, rb->d.tree);
    rb->tick = from;
    rb->sim_tick = from ? from-1 : 0;
    rb->hash_begin = from;
    rb->hashed_until = (uint64_t)from+1;
    rb->hash[from % HASH_RING] = cp->hash;
    rb->st.hashes_checked = cp->checked;
    rb->st.desyncs = cp->desyncs;
    rb->st.first_desync_tick = cp->first_desync;
    rb->st.state_bytes = (uint32_t)cw_state_bytes(cp->state);
    rb->differences = cp->differences;
    rb->first_difference = cp->first_difference;
    memset(rb->have, 0, sizeof rb->have);
    memset(rb->used, 0, sizeof rb->used);
    for (int p = 0; p < rb->d.players; p++) {
      rb->have_until[p] = from;
      if (from) replay_read(rb, from-1, p, rb->used[(from-1)%IN_RING][p]);
    }
    for (int i = 0; i < rb->nstates; i++) rb->state_tick[i] = NO_TICK;
  }
  rb->seek_from = (uint32_t)rb->tick;
  rb->seek_steps = tick - rb->seek_from;
  while (rb->tick < tick) cw_rollback_advance(rb, rb->tick * rb->d.dt);
  rb->resim = false;
  return true;
}
