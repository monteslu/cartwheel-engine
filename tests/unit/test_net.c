/* cartwheel/net.h: channels over a lossy simulated network, the handshake,
 * tree snapshots, RPC, NetSynchronizer / NetSpawner and rollback (with its
 * own must-fail control: the same run without rollback must desync).
 * Everything runs on a virtual clock over the loopback hub, so the results
 * (folded into unit.checksum) are identical on every host. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/net.h"
#include "net/net_internal.h"
#include "cartwheel/physics_nodes.h"
#include "cartwheel/scene_file.h"
#include "scene/scene_internal.h"
#include "test.h"
#if !CW_CART
#include <SDL_timer.h>
#endif

#define DT (1.0 / 60)

static cw_net_transport *lossy(cw_net_loopback *hub, const char *name, uint64_t seed, float loss) {
  cw_net_sim_desc d = { .latency = 0.05, .jitter = 0.03, .loss = loss, .dup = 0.05f, .seed = seed };
  return cw_net_sim_new(cw_net_loopback_endpoint(hub, name), &d);
}

/* ── channels ──────────────────────────────────────────────────────── */
static struct { int rel_next, rel_bad, unrel, unrel_dup_or_bad; } rx;
static void on_rel(cw_net_session *s, int from, const uint8_t *d, int len, void *u) {
  (void)s; (void)from; (void)u;
  int v;
  if (len != 4) { rx.rel_bad++; return; }
  memcpy(&v, d, 4);
  if (v != rx.rel_next) rx.rel_bad++;
  rx.rel_next = v + 1;
}
static void on_unrel(cw_net_session *s, int from, const uint8_t *d, int len, void *u) {
  (void)s; (void)from; (void)d; (void)u;
  if (len != 4) rx.unrel_dup_or_bad++;
  rx.unrel++;
}

/* Use binary fractions to test the exact transmission and arrival boundaries
 * on every host. Two links compete for one transmitter. */
static void test_uplink(void) {
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_sim_desc d = { .latency = .5, .seed = 31, .bytes_per_second = 64, .queue_bytes = 24 };
  cw_net_transport *a = cw_net_sim_new(cw_net_loopback_endpoint(hub, "a"), &d);
  cw_net_transport *b = cw_net_loopback_endpoint(hub, "b");
  cw_net_transport *c = cw_net_loopback_endpoint(hub, "c");
  int left = a->open(a, "b"), right = a->open(a, "c");
  cw_net_event e;
  CHECK(a->poll(a, 0, &e) && a->poll(a, 0, &e));
  CHECK(b->poll(b, 0, &e) && c->poll(c, 0, &e));
  uint8_t bytes[32] = { 1 };
  CHECK(a->send(a, left, bytes, 16));
  bytes[0] = 2;
  CHECK(a->send(a, right, bytes, 8));
  CHECK(a->send(a, right, bytes, 1));
  cw_net_sim_stats s = cw_net_sim_get_stats(a);
  CHECK(s.sent == 3 && s.congested == 1 && s.dropped == 1 && s.queued_bytes == 24);
  CHECK(!a->poll(a, .125, &e) && cw_net_sim_get_stats(a).queued_bytes == 24);
  CHECK(!a->poll(a, .25, &e) && cw_net_sim_get_stats(a).queued_bytes == 8);
  d.bytes_per_second = 128;
  d.latency = 0;
  d.dup = 1;
  cw_net_sim_set(a, &d);
  bytes[0] = 3;
  CHECK(a->send(a, left, bytes, 16)); /* duplicate overflows */
  CHECK(!a->poll(a, .375, &e) && !b->poll(b, .375, &e));
  CHECK(!a->poll(a, .5, &e) && b->poll(b, .5, &e) && e.len == 16 && e.data[0] == 3);
  CHECK(!c->poll(c, .5, &e));
  s = cw_net_sim_get_stats(a);
  CHECK(s.duplicated == 1 && s.congested == 2 && s.peak_queued_bytes == 24 && !s.queued_bytes);
  d.loss = 1;
  cw_net_sim_set(a, &d);
  CHECK(a->send(a, left, bytes, 16));
  CHECK(cw_net_sim_get_stats(a).queued_bytes == 16); /* loss still uses upload time */
  d = (cw_net_sim_desc){ 0 };
  cw_net_sim_set(a, &d);
  bytes[0] = 4;
  CHECK(a->send(a, right, bytes, 1));
  CHECK(!a->poll(a, .5625, &e) && !c->poll(c, .5625, &e));
  CHECK(!a->poll(a, .625, &e) && c->poll(c, .625, &e) && e.data[0] == 4);
  CHECK(!a->poll(a, .75, &e) && b->poll(b, .75, &e) && e.data[0] == 1);
  CHECK(!a->poll(a, .875, &e) && c->poll(c, .875, &e) && e.data[0] == 2);
  s = cw_net_sim_get_stats(a);
  CHECK(s.delivered == 4 && s.dropped == 3 && s.congested == 2 && !s.queued_bytes);
  /* A large simultaneous burst must leave in send order. */
  for (int i = 0; i < 4096; i++) CHECK(a->send(a, left, &i, sizeof i));
  CHECK(!a->poll(a, 1, &e));
  for (int i = 0; i < 4096; i++) CHECK(b->poll(b, 1, &e) && e.len == sizeof i && !memcmp(e.data, &i, sizeof i));
  CHECK(!b->poll(b, 1, &e));
  cw_net_transport_destroy(a);
  cw_net_transport_destroy(b);
  cw_net_transport_destroy(c);
  cw_net_loopback_free(hub);
}

static void test_channels(void) {
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *a = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "a", 1, 0.3f), 0, 0xC0DE, 0 });
  cw_net_session *b = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "b", 2, 0.3f), 1, 0xC0DE, 0 });
  /* an intruder with another protocol must be refused */
  cw_net_session *x = cw_net_session_new(&(cw_net_session_desc){ cw_net_loopback_endpoint(hub, "x"), 2, 0xBAD, 0 });
  cw_net_on_message(b, 40, on_rel, NULL);
  cw_net_on_message(b, 41, on_unrel, NULL);
  CHECK(cw_net_connect(b, "loop:a"));
  CHECK(cw_net_connect(x, "loop:a"));
  memset(&rx, 0, sizeof rx);
  int sent_rel = 0, sent_unrel = 0;
  double now = 0;
  for (int step = 0; step < 900; step++, now += DT) {
    cw_net_poll(a, now);
    cw_net_poll(b, now);
    cw_net_poll(x, now);
    if (cw_net_peer_connected(a, 1) && step < 600) {
      for (int k = 0; k < 3; k++, sent_rel++) cw_net_send(a, 1, CW_NET_RELIABLE, 40, &sent_rel, 4);
      cw_net_send(a, 1, CW_NET_UNRELIABLE, 41, &sent_unrel, 4);
      sent_unrel++;
    }
  }
  CHECK(cw_net_peer_connected(a, 1));
  CHECK(cw_net_peer_connected(b, 0));
  CHECK(!cw_net_peer_connected(a, 2)); /* the intruder */
  CHECK_EQ_INT(cw_net_peer_count(a), 1);
  CHECK(sent_rel > 1000);
  CHECK_EQ_INT(rx.rel_next, sent_rel); /* every reliable message, once, in order */
  CHECK_EQ_INT(rx.rel_bad, 0);
  CHECK(rx.unrel > sent_unrel / 2 && rx.unrel < sent_unrel); /* lossy, but most arrive */
  cw_net_peer_stats st = cw_net_get_peer_stats(a, 1);
  CHECK(st.resends > 0);
  CHECK(st.rtt > 0.08 && st.rtt < 0.3); /* 2 x (50 ms + up to 30 ms jitter) + ack delay */
  cw_info("net channels: %d reliable in order, %d/%d unreliable, %u resends, rtt %.0f ms", rx.rel_next, rx.unrel,
          sent_unrel, st.resends, st.rtt * 1000);
  FOLD(rx);
  FOLD(st.resends);
  /* One burst larger than the ordered receive window, on the same lossy link. */
  for (int k = 0; k < 1200; k++, sent_rel++)
    cw_net_send(a, 1, CW_NET_RELIABLE, 40, &sent_rel, 4);
  for (int step = 0; step < 1800 && rx.rel_next < sent_rel; step++, now += DT) {
    cw_net_poll(a, now);
    cw_net_poll(b, now);
  }
  cw_info("net burst: %d of 1200 reliable messages", rx.rel_next - (sent_rel - 1200));
  CHECK_EQ_INT(rx.rel_next, sent_rel);
  CHECK_EQ_INT(rx.rel_bad, 0);
  FOLD(rx.rel_next);
  cw_net_session_free(x);
  cw_net_session_free(a);
  cw_net_session_free(b);
  cw_net_loopback_free(hub);
}

/* Large game messages must retain their place between ordinary messages
 * even with a full receive window, lost packets and concurrent senders. */
static void count_large(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)from;
  CHECK(len == 20000 && data[0] == 81 && data[len - 1] == 7);
  (*(int *)user)++;
  cw_net_on_large(s, 66, NULL, NULL);
}
static void count_bulk(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  CHECK(len == 20000 && data[0] == 81 && data[len - 1] == 7);
  CHECK_EQ_INT(cw_net_get_peer_stats(s, from).bulk_assembling_bytes, 0);
  (*(int *)user)++;
  cw_net_on_bulk(s, 66, NULL, NULL);
}
/* An idle transfer must not suppress ACKs or keepalives. A second receiver
 * on the same session can finish while the first waits for credit. */
static void test_bulk_rate(void) {
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *p[3];
  const char *names[] = { "a", "b", "c" };
  int seen[3] = { 0 };
  for (int i = 0; i < 3; i++) {
    p[i] = cw_net_session_new(&(cw_net_session_desc){ cw_net_loopback_endpoint(hub, names[i]), i, 504, 0 });
    if (i) CHECK(cw_net_connect(p[i], "loop:a"));
    cw_net_on_bulk(p[i], 66, count_bulk, &seen[i]);
  }
  for (int t = 0; t < 60; t++) for (int i = 0; i < 3; i++) cw_net_poll(p[i], t * DT);
  uint8_t data[20000] = { 81 };
  data[sizeof data-1] = 7;
  CHECK(cw_net_set_bulk_rate(p[0], 1, 1, CW_NET_MAX_PACKET));
  CHECK(cw_net_send_bulk(p[0], CW_NET_ALL, 66, data, sizeof data));
  CHECK(cw_net_send_bulk(p[1], 0, 66, data, sizeof data));
  for (int t = 60; t < 480; t++) for (int i = 0; i < 3; i++) cw_net_poll(p[i], t * DT);
  CHECK(cw_net_peer_connected(p[1], 0) && cw_net_peer_connected(p[0], 1));
  CHECK(seen[0] == 1 && !seen[1] && seen[2] == 1);
  CHECK(!cw_net_get_peer_stats(p[1], 0).pending_bulk);
  CHECK(cw_net_get_peer_stats(p[0], 1).pending_bulk > 0);
  CHECK(cw_net_get_peer_stats(p[0], 1).bulk_bytes_sent <= CW_NET_MAX_PACKET);
  CHECK(cw_net_set_bulk_rate(p[0], 1, 0, 0));
  for (int t = 480; t < 540; t++) for (int i = 0; i < 3; i++) cw_net_poll(p[i], t * DT);
  CHECK(seen[1] == 1 && !cw_net_get_peer_stats(p[0], 1).pending_bulk);
  for (int i = 0; i < 3; i++) cw_net_session_free(p[i]);
  cw_net_loopback_free(hub);
}

static void test_large_limits(void) {
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *ends[3];
  const char *names[] = { "a", "b", "c" };
  int seen[3] = { 0 }, background[3] = { 0 };
  for (int i = 0; i < 3; i++) {
    ends[i] = cw_net_session_new(&(cw_net_session_desc){ cw_net_loopback_endpoint(hub, names[i]), i, 502, 0 });
    if (i) CHECK(cw_net_connect(ends[i], "loop:a"));
    cw_net_on_large(ends[i], 66, count_large, &seen[i]);
    cw_net_on_bulk(ends[i], 66, count_bulk, &background[i]);
  }
  cw_net_session *a = ends[0], *b = ends[1], *c = ends[2];
  for (int j = 0; j < 20; j++)
    for (int i = 0; i < 3; i++) cw_net_poll(ends[i], j * DT);
  static const uint8_t data[20000] = { 81, [19999] = 7 };
  CHECK(cw_net_send_large(a, CW_NET_ALL, 66, data, sizeof data));
  CHECK(cw_net_send_bulk(a, CW_NET_ALL, 66, data, sizeof data));
  for (int i = 0; i < 3; i++) cw_net_poll(ends[i], 20 * DT);
  CHECK(cw_net_get_peer_stats(b, 0).assembling_bytes > 0);
  CHECK(cw_net_get_peer_stats(c, 0).assembling_bytes > 0);
  /* Both streams are busy. One bulk packet still leaves each peer. */
  CHECK_EQ_INT(cw_net_get_peer_stats(b, 0).bulk_assembling_bytes, 1091);
  cw_net_on_bulk(c, 66, NULL, NULL);
  CHECK_EQ_INT(cw_net_get_peer_stats(c, 0).bulk_assembling_bytes, 0);
  cw_net_on_large(b, 66, NULL, NULL);
  CHECK_EQ_INT(cw_net_get_peer_stats(b, 0).assembling_bytes, 0);
  cw_net_on_large(b, 66, count_large, &seen[1]);
  for (int j = 21; j < 40; j++)
    for (int i = 0; i < 3; i++) cw_net_poll(ends[i], j * DT);
  CHECK_EQ_INT(seen[1], 0);
  CHECK_EQ_INT(seen[2], 1);
  CHECK_EQ_INT(background[1], 1);
  CHECK_EQ_INT(background[2], 0);
  /* A pre-transfer peer can still play, but cannot accept either kind
   * of fragment. An incompatible broadcast must reach nobody. */
  cw_net_transport *legacy = cw_net_loopback_endpoint(hub, "legacy");
  int link = legacy->open(legacy, "loop:a");
  uint8_t hello[] = { 0xc7, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                      CW__NM_HELLO, CW_NET_UNRELIABLE, 5, 0, 0xf6, 1, 0, 0, 3 };
  CHECK(legacy->send(legacy, link, hello, sizeof hello));
  cw_net_poll(a, 39 * DT);
  CHECK(cw_net_peer_connected(a, 3));
  CHECK(!cw_net_get_peer_stats(a, 3).supports_transfers);
  CHECK(cw_net_get_peer_stats(a, 1).supports_transfers);
  CHECK(cw_net_send(a, 3, CW_NET_RELIABLE, 66, data, 1));
  CHECK(!cw_net_send_large(a, CW_NET_ALL, 66, data, 1));
  CHECK(!cw_net_send_bulk(a, CW_NET_ALL, 66, data, 1));
  CHECK_EQ_INT(cw_net_get_peer_stats(a, 1).pending_reliable, 0);
  CHECK_EQ_INT(cw_net_get_peer_stats(a, 1).pending_bulk, 0);
  cw_net_transport_destroy(legacy);
  cw_net_poll(a, 39 * DT);
  CHECK(!cw_net_peer_connected(a, 3));
  /* Start a partial transfer, skip one byte, then send a truncated header. */
  uint8_t buf[CW_NET_MAX_MESSAGE] = { 0 };
  cw__wbuf w = { buf, 0, sizeof buf, false };
  cw__w_u8(&w, 66);
  cw__w_u32(&w, 20000);
  cw__w_u32(&w, 0);
  CHECK(cw_net_send(a, CW_NET_ALL, CW_NET_RELIABLE, CW__NM_FRAGMENT, buf, sizeof buf));
  for (int i = 0; i < 3; i++) cw_net_poll(ends[i], 40 * DT);
  CHECK_EQ_INT(cw_net_get_peer_stats(b, 0).assembling_bytes, sizeof buf - w.len);
  CHECK_EQ_INT(cw_net_get_peer_stats(c, 0).assembling_bytes, 0);
  w.len -= 4;
  cw__w_u32(&w, sizeof buf - 8);
  CHECK(cw_net_send(a, 1, CW_NET_RELIABLE, CW__NM_FRAGMENT, buf, sizeof buf));
  CHECK(cw_net_send(a, 1, CW_NET_RELIABLE, CW__NM_FRAGMENT, buf, 2));
  for (int j = 41; j < 60; j++)
    for (int i = 0; i < 3; i++) cw_net_poll(ends[i], j * DT);
  CHECK_EQ_INT(cw_net_get_peer_stats(b, 0).assembling_bytes, 0);
  CHECK_EQ_INT(seen[1], 0);
  CHECK(cw_net_send_large(a, 1, 66, data, sizeof data));
  cw_net_on_bulk(b, 66, count_bulk, &background[1]);
  CHECK(cw_net_send_bulk(a, 1, 66, data, sizeof data));
  cw_net_poll(a, 60 * DT);
  cw_net_poll(b, 60 * DT);
  CHECK(cw_net_get_peer_stats(b, 0).assembling_bytes > 0);
  int queued = 0;
  while (queued < 4100 && cw_net_send(a, 2, CW_NET_RELIABLE, 67, NULL, 0)) queued++;
  CHECK_EQ_INT(queued, 4096);
  uint32_t before = cw_net_get_peer_stats(a, 1).pending_reliable;
  CHECK(!cw_net_send_large(a, CW_NET_ALL, 66, data, sizeof data));
  CHECK(!cw_net_send(a, CW_NET_ALL, CW_NET_RELIABLE, 67, NULL, 0));
  CHECK_EQ_INT(cw_net_get_peer_stats(a, 1).pending_reliable, before);
  CHECK(cw_net_send_bulk(a, CW_NET_ALL, 66, data, 1));
  int extra = 0;
  while (extra < 4100 && cw_net_send_bulk(a, 2, 66, data, 1)) extra++;
  CHECK_EQ_INT(extra, 4095);
  before = cw_net_get_peer_stats(a, 1).pending_bulk;
  CHECK(!cw_net_send_bulk(a, CW_NET_ALL, 66, data, sizeof data));
  CHECK_EQ_INT(cw_net_get_peer_stats(a, 1).pending_bulk, before);
  CHECK(cw_net_get_peer_stats(b, 0).bulk_assembling_bytes > 0);
  cw_net_session_free(a);
  cw_net_poll(b, 61 * DT);
  CHECK(!cw_net_peer_connected(b, 0));
  CHECK_EQ_INT(cw_net_get_peer_stats(b, 0).bulk_assembling_bytes, 0);
  CHECK_EQ_INT(cw_net_get_peer_stats(b, 0).assembling_bytes, 0);
  CHECK_EQ_INT(seen[1], 0);
  cw_net_session_free(b);
  cw_net_session_free(c);
  cw_net_loopback_free(hub);
}

/* Compare identical reliable traffic with and without the background channel.
 * A short gameplay message must get through during a long, lossy transfer. */
typedef struct transfer_probe {
  int tick, first, last, markers, blocks;
  uint32_t expected;
} transfer_probe;

static void on_priority(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)s; (void)from;
  transfer_probe *probe = user;
  if (!probe->markers) probe->first = probe->tick;
  CHECK(len == 1 && data[0] == probe->markers);
  probe->markers++;
}
static void on_block(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)s; (void)from;
  transfer_probe *probe = user;
  if (!probe->blocks) {
    CHECK_EQ_INT(len, CW_NET_MAX_LARGE_MESSAGE);
    CHECK_EQ_INT(cw_hash32(data, (size_t)len, CW_HASH32_INIT), probe->expected);
    probe->last = probe->tick;
  } else CHECK(len == 1 && data[0] == 91);
  probe->blocks++;
}

typedef struct resume_probe {
  cw_net_checkpoint *saved;
  uint8_t *data;
  int length, received, requests, full, prefix, queued;
  bool bulk, changed;
} resume_probe;

static void save_on_leave(cw_net_session *s, int slot, bool connected, void *user) {
  if (connected) return;
  resume_probe *p = user;
  CHECK(!cw_net_peer_connected(s, slot));
  CHECK(!cw_net_transfer_save(s, slot, p->bulk, 71));
  p->saved = cw_net_transfer_save(s, slot, p->bulk, 70);
  CHECK(p->saved != NULL);
}

static void resumed(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)s;
  resume_probe *p = user;
  CHECK_EQ_INT(from, 0);
  CHECK(len == p->length && !memcmp(data, p->data, (size_t)len));
  p->received++;
}

static void send_suffix(cw_net_session *s, int from, const uint8_t *req, int size, void *user) {
  resume_probe *p = user;
  p->requests++;
  CHECK(!cw_net_transfer_resume(s, CW_NET_ALL, p->bulk, 70, p->data, p->length, req, size));
  CHECK(!cw_net_transfer_resume(s, from, !p->bulk, 70, p->data, p->length, req, size));
  CHECK(!cw_net_transfer_resume(s, from, p->bulk, 71, p->data, p->length, req, size));
  CHECK(!cw_net_transfer_resume(s, from, p->bulk, 70, p->data, p->length - 1, req, size));
  CHECK(!cw_net_transfer_resume(s, from, p->bulk, 70, p->data, p->length, req, size - 1));
  uint8_t invalid[18] = { 0 };
  CHECK_EQ_INT(size, sizeof invalid);
  if (size != sizeof invalid) return;
  memcpy(invalid, req, sizeof invalid);
  memset(invalid + 6, 255, 4);
  CHECK(!cw_net_transfer_resume(s, from, p->bulk, 70, p->data, p->length, invalid, size));
  /* An ordinary ordered message can arrive before the response. */
  CHECK(cw_net_send(s, from, CW_NET_RELIABLE, 72, NULL, 0));
  bool sent = cw_net_transfer_resume(s, from, p->bulk, 70, p->data, p->length, req, size);
  CHECK(sent == !p->changed);
  if (!sent) CHECK((p->bulk ? cw_net_send_bulk : cw_net_send_large)(s, from, 70, p->data, p->length));
  cw_net_peer_stats st = cw_net_get_peer_stats(s, from);
  p->queued = (int)(p->bulk ? st.pending_bulk : st.pending_reliable - 1);
}

static void test_transfer_resume(void) {
  cw_net_checkpoint_free(NULL);
  for (int k = 0; k < 4; k++) {
    resume_probe p = { .bulk = (k & 1) != 0, .changed = k >= 2, .length = 262151 };
    p.data = cw_alloc((size_t)p.length, CW_MEM_CORE);
    for (int j = 0; j < p.length; j++) p.data[j] = (uint8_t)(j ^ (j >> 8));
    cw_net_loopback *hub = cw_net_loopback_new();
    cw_net_session *a = cw_net_session_new(&(cw_net_session_desc){ cw_net_loopback_endpoint(hub, "a"), 0, 564, 0 });
    cw_net_session *b = cw_net_session_new(&(cw_net_session_desc){ cw_net_loopback_endpoint(hub, "b"), 1, 564, 0 });
    CHECK(cw_net_connect(b, "loop:a"));
    cw_net_on_peer(b, save_on_leave, &p);
    (p.bulk ? cw_net_on_bulk : cw_net_on_large)(b, 70, resumed, &p);
    for (int t = 0; t < 20; t++) { cw_net_poll(a, t * DT); cw_net_poll(b, t * DT); }
    CHECK((p.bulk ? cw_net_send_bulk : cw_net_send_large)(a, 1, 70, p.data, p.length));
    cw_net_peer_stats sent = cw_net_get_peer_stats(a, 1);
    p.full = (int)(p.bulk ? sent.pending_bulk : sent.pending_reliable);
    for (int t = 20; t < 34; t++) { cw_net_poll(a, t * DT); cw_net_poll(b, t * DT); }
    cw_net_peer_stats got = cw_net_get_peer_stats(b, 0);
    p.prefix = (int)(p.bulk ? got.bulk_assembling_bytes : got.assembling_bytes);
    CHECK(p.prefix > 0 && p.prefix < p.length);
    cw_net_checkpoint *copy = cw_net_transfer_save(b, 0, p.bulk, 70);
    CHECK(copy != NULL);
    cw_net_checkpoint_free(copy);
    cw_net_session_free(a);
    cw_net_poll(b, 34 * DT);
    CHECK(!cw_net_transfer_save(b, 0, p.bulk, 70));
    CHECK_EQ_INT(p.received, 0);
    cw_net_session_free(b);
    cw_net_loopback_free(hub);

    hub = cw_net_loopback_new();
    a = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "a", 51, .15f), 0, 564, 0 });
    b = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "b", 52, .15f), 1, 564, 0 });
    CHECK(!cw_net_transfer_request(b, 0, 71, p.saved));
    CHECK(cw_net_connect(b, "loop:a"));
    cw_net_on_message(a, 71, send_suffix, &p);
    for (int t = 0; t < 120; t++) { cw_net_poll(a, t * DT); cw_net_poll(b, t * DT); }
    CHECK(!cw_net_transfer_request(b, 0, 71, p.saved));
    (p.bulk ? cw_net_on_bulk : cw_net_on_large)(b, 70, resumed, &p);
    CHECK(!cw_net_transfer_request(b, 0, 1, p.saved));
    if (p.changed) p.data[0] ^= 1;
    CHECK(cw_net_transfer_request(b, 0, 71, p.saved));
    CHECK(!cw_net_transfer_request(b, 0, 71, p.saved));
    cw_net_checkpoint_free(p.saved);
    for (int t = 120; t < 1300; t++) { cw_net_poll(a, t * DT); cw_net_poll(b, t * DT); }
    CHECK_EQ_INT(p.requests, 1);
    CHECK_EQ_INT(p.received, 1);
    CHECK_EQ_INT(p.queued, p.full - (p.changed ? 0 : p.prefix / 1091));
    cw_info("resume bulk=%d changed=%d: %d saved bytes, queued %d of %d fragments", p.bulk, p.changed, p.prefix, p.queued, p.full);
    cw_net_session_free(a);
    cw_net_session_free(b);
    cw_net_loopback_free(hub);
    cw_free(p.data);
  }
}

static void run_transfer(bool capped) {
  int arrival[2];
  uint32_t retries = 0;
  for (int mode = 0; mode < (capped ? 3 : 2); mode++) {
    int bulk = mode != 0;
    bool paced = mode == 2;
    cw_net_loopback *hub = cw_net_loopback_new();
    cw_net_transport *up = lossy(hub, "a", 27, 0.18f);
    if (capped) cw_net_sim_set(up, &(cw_net_sim_desc){
      .latency = .05, .jitter = .03, .bytes_per_second = 128000, .queue_bytes = 6000 });
    cw_net_session *a = cw_net_session_new(&(cw_net_session_desc){ up, 0, 503, 0 });
    cw_net_session *b = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "b", 29, 0.18f), 1, 503, 0 });
    CHECK(cw_net_connect(b, "loop:a"));
    for (int i = 0; i < 120; i++) {
      cw_net_poll(a, i * DT);
      cw_net_poll(b, i * DT);
    }
    if (paced) {
      CHECK(!cw_net_set_bulk_rate(a, 0, 120000, 3600));
      CHECK(!cw_net_set_bulk_rate(a, 1, 120000, 1199));
      CHECK(!cw_net_set_bulk_rate(a, 1, 0, 3600));
      CHECK(cw_net_set_bulk_rate(a, 1, 120000, 3600));
    }
    transfer_probe probe = { 0 };
    cw_net_on_message(b, 66, on_priority, &probe);
    (bulk ? cw_net_on_bulk : cw_net_on_large)(b, 66, on_block, &probe);
    uint8_t *buf = cw_alloc(CW_NET_MAX_LARGE_MESSAGE, CW_MEM_CORE);
    for (int i = 0; i < CW_NET_MAX_LARGE_MESSAGE; i++) buf[i] = (uint8_t)(i ^ (i >> 12));
    probe.expected = cw_hash32(buf, CW_NET_MAX_LARGE_MESSAGE, CW_HASH32_INIT);
    const uint8_t tail = 91;
    CHECK((bulk ? cw_net_send_bulk : cw_net_send_large)(a, 1, 66, buf, CW_NET_MAX_LARGE_MESSAGE));
    CHECK((bulk ? cw_net_send_bulk : cw_net_send_large)(a, 1, 66, &tail, 1));
    cw_free(buf);
    bool overlap = false;
    for (int i = 0; i < 1800; i++) {
      probe.tick = i;
      if (i < 120) {
        uint8_t v = (uint8_t)i;
        CHECK(cw_net_send(a, 1, CW_NET_RELIABLE, 66, &v, 1));
      }
      cw_net_poll(a, (i + 120) * DT);
      cw_net_poll(b, (i + 120) * DT);
      cw_net_peer_stats sent = cw_net_get_peer_stats(a, 1);
      cw_net_peer_stats got = cw_net_get_peer_stats(b, 0);
      if (paced) {
        CHECK(cw_net_set_bulk_rate(a, 1, 120000, 3600)); /* setting again cannot grant extra credit */
        cw_net_flush(a);
        CHECK(cw_net_get_peer_stats(a, 1).bulk_bytes_sent <= 3600u + (uint64_t)(i+1)*120000/60);
      }
      if (probe.markers && got.bulk_assembling_bytes && sent.pending_bulk) overlap = true;
      if (i >= 120 && !sent.pending_bulk && !sent.pending_reliable) break;
    }
    cw_net_peer_stats sent = cw_net_get_peer_stats(a, 1);
    cw_net_peer_stats got = cw_net_get_peer_stats(b, 0);
    cw_info("net bulk=%d: gameplay tick %d, snapshot tick %d, %d markers, %u resends", bulk,
            probe.first, probe.last, probe.markers, sent.resends);
    if (capped) {
      cw_net_sim_stats st = cw_net_sim_get_stats(up);
      cw_info("uplink: %u congested drops, %u peak bytes", st.congested, (uint32_t)st.peak_queued_bytes);
      CHECK(st.dropped == st.congested && st.peak_queued_bytes <= 6000);
      if (paced) {
        CHECK(st.congested == 0 && sent.resends < retries && probe.first < 15);
        CHECK(sent.bulk_rate == 120000 && sent.bulk_burst == 3600 && sent.bulk_bytes_sent >= CW_NET_MAX_LARGE_MESSAGE);
        CHECK(cw_net_set_bulk_rate(a, 1, 0, 0));
        CHECK(!cw_net_get_peer_stats(a, 1).bulk_rate);
      } else {
        CHECK(st.congested > 0);
        retries = sent.resends;
      }
      CHECK(probe.last >= CW_NET_MAX_LARGE_MESSAGE * 60 / 128000);
    }
    CHECK_EQ_INT(probe.markers, 120);
    CHECK_EQ_INT(probe.blocks, 2);
    CHECK_EQ_INT(got.bulk_delivered, bulk ? 2 : 0);
    CHECK_EQ_INT(got.large_delivered, bulk ? 0 : 2);
    CHECK_EQ_INT(got.bulk_assembling_bytes, 0);
    CHECK_EQ_INT(sent.pending_reliable, 0);
    CHECK_EQ_INT(sent.pending_bulk, 0);
    CHECK(sent.resends > 0);
    CHECK_EQ_INT(overlap, bulk);
    CHECK(bulk ? probe.first < probe.last : probe.first >= probe.last);
    arrival[bulk] = probe.first;
    FOLD(probe.first);
    FOLD(probe.last);
    cw_net_session_free(a);
    cw_net_session_free(b);
    cw_net_loopback_free(hub);
  }
  CHECK(arrival[1] < arrival[0]);
}

static void test_bulk(void) {
  run_transfer(false);
  run_transfer(true);
}

typedef struct large_rx {
  int messages, marker, bad;
  uint32_t hash;
} large_rx;
static void on_large(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  large_rx *rx = user;
  if (cw_net_get_peer_stats(s, from).assembling_bytes) rx->bad++;
  if (rx->messages == 0 && len != CW_NET_MAX_LARGE_MESSAGE) rx->bad++;
  if (rx->messages == 1 && (len != 1 || data[0] != 73 || rx->marker != 1)) rx->bad++;
  rx->hash = cw_hash32(data, (size_t)len, rx->hash);
  rx->messages++;
}
static void on_marker(cw_net_session *s, int from, const uint8_t *data, int len, void *user) {
  (void)s; (void)from;
  large_rx *rx = user;
  if (len != 1 || data[0] != 73 || rx->messages != 1) rx->bad++;
  rx->marker++;
}
static void test_large(void) {
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *a = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "a", 17, 0.18f), 0, 501, 0 });
  cw_net_session *b = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "b", 19, 0.18f), 1, 501, 0 });
  cw_net_session *ends[] = { a, b };
  large_rx received[2] = { { .hash = CW_HASH32_INIT }, { .hash = CW_HASH32_INIT } };
  const uint8_t marker = 73;
  CHECK(!cw_net_send_large(a, CW_NET_ALL, 66, &marker, 1));
  CHECK(cw_net_connect(b, "loop:a"));
  int step = 0;
  for (; step < 180; step++) {
    cw_net_poll(a, step * DT);
    cw_net_poll(b, step * DT);
  }
  uint8_t *payload = cw_alloc(CW_NET_MAX_LARGE_MESSAGE, CW_MEM_CORE);
  for (int j = 0; j < CW_NET_MAX_LARGE_MESSAGE; j++) payload[j] = (uint8_t)(j ^ (j >> 9) ^ (j >> 17));
  uint32_t expected = cw_hash32(payload, CW_NET_MAX_LARGE_MESSAGE, CW_HASH32_INIT);
  expected = cw_hash32(&marker, 1, expected);
  for (int i = 0; i < 2; i++) {
    cw_net_session *s = ends[i];
    cw_net_on_large(s, 66, on_large, &received[i]);
    cw_net_on_message(s, 66, on_marker, &received[i]);
    CHECK(!cw_net_send_large(s, 1-i, 31, &marker, 1));
    CHECK(!cw_net_send_large(s, 1-i, 66, NULL, 1));
    CHECK(!cw_net_send_large(s, 1-i, 66, &marker, 0));
    CHECK(!cw_net_send_large(s, 1-i, 66, payload, CW_NET_MAX_LARGE_MESSAGE + 1));
    CHECK(cw_net_send_large(s, CW_NET_ALL, 66, payload, CW_NET_MAX_LARGE_MESSAGE));
    CHECK(cw_net_send(s, 1-i, CW_NET_RELIABLE, 66, &marker, 1));
    CHECK(cw_net_send_large(s, 1-i, 66, &marker, 1));
    CHECK(cw_net_get_peer_stats(s, 1-i).pending_reliable > 256);
  }
  memset(payload, 0, CW_NET_MAX_LARGE_MESSAGE);
  cw_free(payload);
  for (; step < 3600; step++) {
    cw_net_poll(a, step * DT);
    cw_net_poll(b, step * DT);
    if (!cw_net_get_peer_stats(a, 1).pending_reliable && !cw_net_get_peer_stats(b, 0).pending_reliable) break;
  }
  for (int i = 0; i < 2; i++) {
    cw_net_peer_stats st = cw_net_get_peer_stats(ends[i], 1-i);
    cw_info("net large: peer %d delivered %u, %u resends, %u pending at step %d", i, st.large_delivered, st.resends, st.pending_reliable, step);
    CHECK_EQ_INT(st.pending_reliable, 0);
    CHECK_EQ_INT(st.assembling_bytes, 0);
    CHECK_EQ_INT(st.large_delivered, 2);
    CHECK(st.resends > 0);
    CHECK_EQ_INT(received[i].messages, 2);
    CHECK_EQ_INT(received[i].marker, 1);
    CHECK_EQ_INT(received[i].bad, 0);
    CHECK_EQ_INT(received[i].hash, expected);
    FOLD(received[i].hash);
  }
  cw_net_session_free(a);
  cw_net_session_free(b);
  cw_net_loopback_free(hub);
}

/* ── snapshots ─────────────────────────────────────────────────────── */
typedef struct counter { int visible_count; int hidden; } counter;
static const cw_prop counter_props[] = { CW_PROP_FIELD(counter, visible_count, CW_T_INT, CW_PROP_DEFAULT, "reflected"), CW_PROP_END };
static int counter_save(cw_node n, void *d, uint8_t *out, int cap) { (void)n; (void)cap; memcpy(out, &((counter *)d)->hidden, 4); return 4; }
static void counter_load(cw_node n, void *d, const uint8_t *in, int len) { (void)n; if (len == 4) memcpy(&((counter *)d)->hidden, in, 4); }
static cw_node_type counter_type = { .name = "TestCounter", .parent = "Node2D", .data_size = sizeof(counter), .props = counter_props };

static void test_state(void) {
  cw_scene_register_builtin_types();
  if (!cw_node_type_find("TestCounter")) cw_node_type_register(&counter_type);
  cw_state_type_hook("TestCounter", counter_save, counter_load);
  cw_tree *t = cw_tree_new();
  cw_tree_seed(t, 7);
  cw_node world = cw_node_new("Node2D", "World");
  cw_node_add_child(cw_tree_root(t), world);
  cw_node a = cw_node_new("TestCounter", "A"), b = cw_node_new("Node2D", "B"), c = cw_node_new("Node2D", "C");
  cw_node_add_child(world, a);
  cw_node_add_child(world, b);
  cw_node_add_child(b, c);
  cw_node2d_set_position(a, cw_v2(1, 2));
  cw_node2d_set_position(c, cw_v2(5, 6));
  cw_node_set(a, "visible_count", cw_val_int(3));
  ((counter *)cw_node_data(a, "TestCounter"))->hidden = 42;
  uint64_t uid_b = cw_node_uid(b), uid_c = cw_node_uid(c);

  cw_state *s0 = cw_state_new(), *s1 = cw_state_new();
  cw_state_save(s0, t);
  uint32_t h0 = cw_state_hash(s0);
  CHECK_EQ_INT(cw_state_node_count(s0), 5);

  /* mutate everything a snapshot covers */
  cw_node2d_set_position(a, cw_v2(9, 9));
  cw_node_set(a, "visible_count", cw_val_int(4));
  ((counter *)cw_node_data(a, "TestCounter"))->hidden = 7;
  cw_node_free(b); /* and C with it */
  cw_node d = cw_node_new("Node2D", "D");
  cw_node_add_child(world, d);
  cw_node_move_child(world, d, 0);
  cw_rng_u32(cw_tree_rng(t));
  cw_tree_fixed_update(t, DT);
  cw_state_save(s1, t);
  CHECK(cw_state_hash(s1) != h0);

  cw_state_load(s0, t);
  cw_state_save(s1, t);
  CHECK_EQ_INT(cw_state_hash(s1), h0);
  CHECK_EQ_INT(cw_tree_node_count(t), 5);
  CHECK(!cw_node_valid(d));
  cw_node b2 = cw_node_get(world, "B"), c2 = cw_node_get(world, "B/C");
  CHECK(cw_node_valid(b2) && cw_node_valid(c2));
  CHECK_EQ_INT(cw_node_uid(b2), uid_b);
  CHECK_EQ_INT(cw_node_uid(c2), uid_c);
  CHECK_EQ_INT(cw_node_index(cw_node_get(world, "A")), 0);
  CHECK(cw_node2d_position(c2).x == 5 && cw_node2d_position(a).y == 2);
  cw_value v;
  cw_node_get_prop(a, "visible_count", &v);
  CHECK_EQ_INT(v.i, 3);
  CHECK_EQ_INT(((counter *)cw_node_data(a, "TestCounter"))->hidden, 42);
  /* the hash ignores uids and names: a second tree built the same way agrees */
  cw_tree *t2 = cw_tree_new();
  cw_tree_seed(t2, 7);
  cw_node w2 = cw_node_new("Node2D", "Elsewhere");
  cw_node_add_child(cw_tree_root(t2), w2);
  cw_node a2 = cw_node_new("TestCounter", "A"), bb = cw_node_new("Node2D", "B"), cc = cw_node_new("Node2D", "C");
  cw_node_add_child(w2, a2);
  cw_node_add_child(w2, bb);
  cw_node_add_child(bb, cc);
  cw_node2d_set_position(a2, cw_v2(1, 2));
  cw_node2d_set_position(cc, cw_v2(5, 6));
  cw_node_set(a2, "visible_count", cw_val_int(3));
  ((counter *)cw_node_data(a2, "TestCounter"))->hidden = 42;
  cw_state_save(s1, t2);
  if (cw_state_hash(s1) != h0 && getenv("CW_NET_DUMP")) {
    static char da[1 << 16], db[1 << 16];
    cw_state_dump(s0, da, sizeof da);
    cw_state_dump(s1, db, sizeof db);
    fprintf(stderr, "=== A\n%s=== B\n%s", da, db);
  }
  CHECK_EQ_INT(cw_state_hash(s1), h0);
  FOLD(h0);
  cw_state_free(s0);
  cw_state_free(s1);
  cw_tree_free(t);
  cw_tree_free(t2);
}

/* ── RPC, NetSynchronizer, NetSpawner ──────────────────────────────── */
static int hits, hit_sender = -1, hit_value;
static bool m_hit(cw_node self, const cw_value *args, int argc, cw_value *ret, void *user) {
  (void)self; (void)ret; (void)user;
  hits++;
  hit_sender = cw_net_rpc_sender();
  hit_value = argc > 0 ? (int)args[0].i : -1;
  return true;
}

static cw_tree *make_world(cw_net_session *s) {
  cw_tree *t = cw_tree_new();
  cw_node world = cw_node_new("Node2D", "World");
  cw_node_add_child(cw_tree_root(t), world);
  cw_node sp = cw_node_new("NetSpawner", "Spawner");
  cw_node_set(sp, "spawnable", cw_val_string("test/mover.cwscene"));
  cw_node_set(sp, "spawn_properties", cw_val_string("position"));
  cw_node_add_child(world, sp);
  cw_net_attach(s, t, (cw_node){ 0 });
  return t;
}

static void test_replication(void) {
  cw_net_register_types();
  cw__scene_cache_put("test/mover.cwscene", cw_scene_parse("[scene format=1]\n"
                                                           "[node name=\"Mover\" type=\"Node2D\"]\n"
                                                           "[node name=\"Sync\" parent=\".\" type=\"NetSynchronizer\"]\n"
                                                           "properties = \"position, rotation\"\n",
                                                           "test/mover.cwscene"));
  cw_node_type_add_method("Node2D", "hit", "int", m_hit, NULL, "test RPC");
  cw_node_type_add_method("Node2D", "paint", "", m_hit, NULL, "authority-only test RPC");
  cw_net_rpc_config("Node2D", "hit", CW_RPC_ANY_PEER, CW_NET_RELIABLE, false);
  cw_net_rpc_config("Node2D", "paint", CW_RPC_AUTHORITY, CW_NET_RELIABLE, false);
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *hs = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "host", 3, 0.2f), 0, 0xC0DE, 0 });
  cw_net_session *cs = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "client", 4, 0.2f), 1, 0xC0DE, 0 });
  cw_tree *ht = make_world(hs), *ct = make_world(cs);
  cw_node hworld = cw_node_get(cw_tree_root(ht), "World"), cworld = cw_node_get(cw_tree_root(ct), "World");
  cw_net_connect(cs, "loop:host");
  double now = 0;
  int phase = 0;
  bool paint_refused = false;
  hits = 0;
  for (int step = 0; step < 1200; step++, now += DT) {
    if (phase == 0 && cw_net_peer_connected(hs, 1)) {
      for (int i = 0; i < 3; i++) {
        cw_node m = cw_scene_instance_linked("test/mover.cwscene");
        char name[8];
        snprintf(name, sizeof name, "M%d", i);
        cw_node_set_name(m, name);
        cw_node2d_set_position(m, cw_v2((float)(10 * i), 0));
        cw_node_add_child(hworld, m);
        CHECK(!cw_net_transfer_authority(cw_node_get(hworld, "Spawner"), m, 1));
        if (i == 2) cw_net_set_authority(m, 1); /* the client drives M2 */
      }
      phase = 1;
    }
    /* each side moves what it has authority over */
    for (int i = 0; i < 3; i++) {
      char name[8];
      snprintf(name, sizeof name, "M%d", i);
      cw_node hm = cw_node_get(hworld, name), cm = cw_node_get(cworld, name);
      if (cw_node_valid(hm) && cw_net_is_authority(hm)) cw_node2d_set_position(hm, cw_v2((float)(10 * i), (float)step));
      if (cw_node_valid(cm) && cw_net_is_authority(cm)) cw_node2d_set_position(cm, cw_v2(-1, (float)step * 2));
    }
    if (step == 600) {
      cw_node cm0 = cw_node_get(cworld, "M0");
      CHECK(cw_node_valid(cm0));
      CHECK(cw_net_rpc(cm0, "hit", &(cw_value){ .type = CW_T_INT, .i = 7 }, 1));
      paint_refused = !cw_net_rpc(cm0, "paint", NULL, 0); /* the client is not M0's authority */
      /* a call to a player that is not connected is not "sent" */
      CHECK(!cw_net_rpc_to(cm0, 3, "hit", &(cw_value){ .type = CW_T_INT, .i = 1 }, 1));
      /* The despawn must be retried after the reliable queue drains. */
      int queued = 0;
      while (queued < 4100 && cw_net_send(hs, 1, CW_NET_RELIABLE, 67, NULL, 0)) queued++;
      CHECK_EQ_INT(queued, 4096);
      cw_node_free(cw_node_get(hworld, "M1"));
    }
    cw_net_poll(hs, now);
    cw_net_poll(cs, now);
  }
  CHECK(paint_refused);
  CHECK_EQ_INT(hits, 1);
  CHECK_EQ_INT(hit_sender, 1);
  CHECK_EQ_INT(hit_value, 7);
  cw_node hm0 = cw_node_get(hworld, "M0"), cm0 = cw_node_get(cworld, "M0");
  cw_node hm2 = cw_node_get(hworld, "M2"), cm2 = cw_node_get(cworld, "M2");
  CHECK(cw_node_valid(cm0) && cw_node_valid(cm2));
  CHECK(!cw_node_valid(cw_node_get(cworld, "M1"))); /* despawned everywhere */
  CHECK_EQ_INT(cw_net_authority(cm2), 1);
  CHECK_EQ_INT(cw_net_authority(cm0), 0);
  /* replicated within the last few updates (the network is 50-80 ms one way) */
  float lag0 = cw_node2d_position(hm0).y - cw_node2d_position(cm0).y;
  float lag2 = cw_node2d_position(cm2).y - cw_node2d_position(hm2).y;
  CHECK(lag0 >= 0 && lag0 < 12);
  CHECK(lag2 >= 0 && lag2 < 24);
  CHECK(cw_node2d_position(hm2).x == -1);
  cw_info("net replication: M0 lag %.0f ticks, M2 lag %.0f ticks", lag0, lag2 / 2);
  FOLD(lag0);
  FOLD(lag2);

  /* A late observer receives the current owner in the spawn. Each owner has
   * a different sequence counter, including when control switches back. */
  cw_node sp = cw_node_get(hworld, "Spawner"), remote = cw_node_get(cworld, "Spawner");
  CHECK(!cw_net_assign_authority(sp, 1));
  CHECK(!cw_net_assign_authority(hworld, 1));
  CHECK(!cw_net_assign_authority(hm0, 1));
  CHECK(!cw_net_transfer_authority(sp, sp, 1));
  CHECK(!cw_net_transfer_authority(sp, hm0, 7));
  CHECK(!cw_net_transfer_authority(sp, cm0, 1));
  CHECK(!cw_net_transfer_authority(remote, cm0, 1));
  CHECK_EQ_INT(cw_net_authority(hm0), 0);
  CHECK(cw_net_transfer_authority(sp, hm0, 1));
  cw_net_session *os = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, "observer", 5, 0.2f), 2, 0xC0DE, 0 });
  cw_tree *ot = make_world(os);
  CHECK(cw_net_connect(os, "loop:host"));
  CHECK(cw_net_connect(os, "loop:client"));
  for (int turn = 0; turn < 3; turn++) {
    int owner = turn == 1 ? 0 : 1;
    if (turn) CHECK(cw_net_transfer_authority(sp, hm0, owner));
    int duration = turn ? 300 : 900;
    for (int step = 0; step < duration; step++, now += DT) {
      cw_node driver = owner ? cm0 : hm0;
      if (cw_net_is_authority(driver)) cw_node2d_set_position(driver, cw_v2(50 + turn, step));
      cw_net_poll(hs, now);
      cw_net_poll(cs, now);
      cw_net_poll(os, now);
    }
    cw_node observer = cw_node_get(cw_tree_root(ot), "World/M0");
    CHECK(cw_node_valid(observer));
    CHECK_EQ_INT(cw_net_authority(observer), owner);
    CHECK_EQ_INT(cw_net_authority(cm0), owner);
    CHECK_EQ_INT(cw_net_authority(hm0), owner);
    CHECK(cw_node2d_position(owner ? hm0 : cm0).x == 50 + turn);
    CHECK(cw_node2d_position(observer).x == 50 + turn && cw_node2d_position(observer).y > duration - 30);
  }
  cw_net_session_free(os);
  cw_tree_free(ot);
  cw_net_session_free(hs);
  cw_net_session_free(cs);
  cw_tree_free(ht);
  cw_tree_free(ct);
  cw_net_loopback_free(hub);
}

/* A static controller, a driver and a late observer. Superseded traffic
 * from the same slot must not become current after an A-B-A handoff. */
static void test_static_authority(void) {
  cw_net_register_types();
  cw_node_type_add_method("Node2D", "signal_driver", "", m_hit, NULL, "driver signal");
  cw_net_rpc_config("Node2D", "signal_driver", CW_RPC_AUTHORITY, CW_NET_RELIABLE, false);
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *s[3];
  cw_tree *trees[3];
  cw_node rigs[3], cars[3];
  const char *names[] = { "host", "driver", "observer" };
  for (int i = 0; i < 3; i++) {
    s[i] = cw_net_session_new(&(cw_net_session_desc){ lossy(hub, names[i], 18 + i, 0.15f), i, 0xCA71, 0 });
    trees[i] = cw_tree_new();
    cw_node base = cw_node_new("Node", "Static");
    cw_node_add_child(cw_tree_root(trees[i]), base);
    rigs[i] = cw_node_new("Node2D", "Rig");
    cars[i] = cw_node_new("Node2D", "Car");
    cw_node_add_child(base, rigs[i]);
    cw_node_add_child(rigs[i], cars[i]);
    cw_node_add_child(cars[i], cw_node_new("NetSynchronizer", "Sync"));
    cw_net_attach(s[i], trees[i], base);
  }
  CHECK(!cw_net_assign_authority(cw_tree_root(trees[0]), 0));
  CHECK(!cw_net_assign_authority(cw_node_parent(rigs[0]), 0));
  CHECK(!cw_net_assign_authority(rigs[0], 1));
  CHECK(!cw_net_assign_authority(rigs[0], -1));
  CHECK(!cw_net_assign_authority((cw_node){ 0 }, 0));
  CHECK(cw_net_connect(s[1], "loop:host"));
  int tick = 0;
  hits = 0;
  for (int phase = 0; phase < 6; phase++) {
    if (phase == 1) {
      CHECK(!cw_net_assign_authority(rigs[1], 1));
      CHECK(cw_net_assign_authority(rigs[0], 1));
    }
    if (phase == 2) {
      CHECK(cw_net_connect(s[2], "loop:host"));
      CHECK(cw_net_connect(s[2], "loop:driver"));
      CHECK(!cw_net_rpc(cars[0], "signal_driver", NULL, 0));
      CHECK(cw_net_rpc_to(cars[1], 0, "signal_driver", NULL, 0));
    }
    if (phase == 3) {
      CHECK_EQ_INT(hits, 1);
      CHECK_EQ_INT(hit_sender, 1);
      CHECK(cw_net_assign_authority(rigs[0], 0));
      CHECK(cw_net_assign_authority(rigs[0], 1));
    }
    if (phase == 4) {
      uint8_t buf[128];
      cw__wbuf w = { buf, 0, sizeof buf, false };
      cw__w_u32(&w, 1); /* old grant, same owner */
      cw__w_str(&w, "Rig/Car");
      cw__w_str(&w, "signal_driver");
      cw__w_u8(&w, 0);
      CHECK(cw_net_send(s[1], 0, CW_NET_RELIABLE, CW__NM_OWNED_RPC, buf, w.len));
      w.len = 0;
      cw__w_u32(&w, 1);
      cw__w_str(&w, "Rig/Car/Sync");
      cw__w_u32(&w, 100000);
      cw__w_u8(&w, 1);
      cw__w_str(&w, "position");
      cw_value pos = cw_val_vec2(-9, -9);
      cw__w_value(&w, &pos, rigs[1]);
      CHECK(cw_net_send(s[1], 0, CW_NET_RELIABLE, CW__NM_OWNED_SYNC, buf, w.len));
      w.len = 0;
      cw__w_str(&w, "Rig");
      cw__w_u8(&w, 2);
      cw__w_u32(&w, 42);
      CHECK(cw_net_send(s[1], 2, CW_NET_RELIABLE, CW__NM_ASSIGN, buf, w.len));
    }
    if (phase == 5) {
      CHECK_EQ_INT(hits, 1);
      cw_net_session_free(s[1]);
      s[1] = NULL;
    }
    for (int step = 0; step < 600; step++, tick++) {
      for (int i = 0; i < 3; i++) {
        if (!s[i] || (i == 2 && phase < 2)) continue;
        if (cw_net_is_authority(cars[i])) cw_node2d_set_position(cars[i], cw_v2(10 + phase, i));
        cw_net_poll(s[i], tick * DT);
      }
    }
    for (int i = 0; i < 3; i++) {
      if (!s[i] || (i == 2 && phase < 2)) continue;
      int owner = phase == 0 || phase == 5 ? 0 : 1;
      CHECK_EQ_INT(cw_net_authority(rigs[i]), owner);
      CHECK_EQ_INT(cw_net_authority(cars[i]), owner);
      CHECK(cw_node2d_position(cars[i]).x == 10 + phase && cw_node2d_position(cars[i]).y == owner);
    }
  }
  for (int i = 0; i < 3; i++) {
    cw_net_session_free(s[i]);
    cw_tree_free(trees[i]);
  }
  cw_net_loopback_free(hub);
}

/* ── rollback ──────────────────────────────────────────────────────── */
typedef struct rbm { cw_vec2 vel; int player; } rbm;
static const cw_prop rbm_props[] = {
  CW_PROP_FIELD(rbm, vel, CW_T_VEC2, CW_PROP_DEFAULT, "velocity"),
  CW_PROP_FIELD(rbm, player, CW_T_INT, CW_PROP_DEFAULT, "input slot"),
  CW_PROP_END,
};
static void rbm_fixed(cw_node n, void *data, double dt) {
  rbm *m = data;
  const uint8_t *in = cw_rollback_input(cw_node_tree(n), m->player);
  float ax = (float)((in[0] & 1) - ((in[0] >> 1) & 1)), ay = (float)(((in[0] >> 2) & 1) - ((in[0] >> 3) & 1));
  m->vel.x = m->vel.x * 0.95f + ax * 0.5f;
  m->vel.y = m->vel.y * 0.95f + ay * 0.5f;
  if (in[0] & 16) m->vel.x += cw_rng_float(cw_tree_rng(cw_node_tree(n))) - 0.5f; /* tree randomness rolls back too */
  cw_vec2 p = cw_node2d_position(n);
  cw_node2d_set_position(n, cw_v2(p.x + m->vel.x * (float)dt * 60, p.y + m->vel.y * (float)dt * 60));
}
static cw_node_type rbm_type = { .name = "TestRBMover", .parent = "Node2D", .data_size = sizeof(rbm), .props = rbm_props,
                                 .fixed_update = rbm_fixed };
static void rb_sample(cw_rollback *rb, int player, void *out, void *user) {
  (void)user;
  uint64_t t = cw_rollback_tick(rb);
  /* a bot that changes its mind every 7..19 ticks: plenty of mispredictions */
  uint32_t h = (uint32_t)((t / (uint64_t)(7 + player * 12)) * 2654435761u + (uint32_t)player * 40503u);
  ((uint8_t *)out)[0] = (uint8_t)((h >> 13) & 31);
}

static void test_rollback_replay(void) {
  if (!cw_node_type_find("TestRBMover")) cw_node_type_register(&rbm_type);
  cw_tree *trees[2];
  for (int i = 0; i < 2; i++) {
    trees[i] = cw_tree_new();
    cw_tree_seed(trees[i], 99);
    cw_node_add_child(cw_tree_root(trees[i]), cw_node_new("TestRBMover", "Mover"));
  }
  cw_rollback *live = cw_rollback_new(&(cw_rollback_desc){ .tree = trees[0], .players = 1, .input_size = 1,
                                                         .dt = DT, .sample_input = rb_sample });
  enum { steps = 1100 };
  uint32_t expected[steps+1];
  uint8_t bytes[28+5*steps];
  cw__wbuf w = { bytes, 0, sizeof bytes, false };
  cw__w_bytes(&w, "CWR1", 4);
  cw__w_u8(&w, 1);
  cw__w_u8(&w, 1);
  cw__w_u16(&w, 0);
  cw__w_u32(&w, steps);
  cw__w_f64(&w, DT);
  uint32_t hash = 0;
  for (int i = 0; i < steps; i++) {
    CHECK_EQ_INT(cw_rollback_advance(live, i*DT), 1);
    if (!i) {
      CHECK(cw_rollback_state_hash(live, 0, &hash));
      expected[0] = hash;
      cw__w_u32(&w, hash);
    }
    cw__w_bytes(&w, cw_rollback_input(trees[0], 0), 1);
    CHECK(cw_rollback_state_hash(live, i+1, &hash));
    expected[i+1] = hash;
    cw__w_u32(&w, hash);
  }
  cw__w_u32(&w, cw_hash32(bytes, (size_t)w.len, CW_HASH32_INIT));
  CHECK(!w.overflow && w.len == sizeof bytes);
  CHECK(!cw_rollback_replay_new(trees[0], 1, 1, DT, bytes, sizeof bytes));
  CHECK(!cw_rollback_replay_new(trees[1], 2, 1, DT, bytes, sizeof bytes));
  CHECK(!cw_rollback_replay_new(trees[1], 1, 2, DT, bytes, sizeof bytes));
  CHECK(!cw_rollback_replay_new(trees[1], 1, 1, DT*2, bytes, sizeof bytes));
  CHECK(!cw_rollback_replay_new(trees[1], 1, 1, DT, bytes, sizeof bytes-1));
  bytes[26] ^= 1;
  CHECK(!cw_rollback_replay_new(trees[1], 1, 1, DT, bytes, sizeof bytes));
  bytes[26] ^= 1;
  cw_rollback *replay = cw_rollback_replay_new(trees[1], 1, 1, DT, bytes, sizeof bytes);
  memset(bytes, 0, sizeof bytes);
  CHECK_EQ_INT(cw_rollback_replay_ticks(replay), steps);
  if (replay) {
    CHECK(!cw_rollback_replay_seek(live, 0));
    CHECK(!cw_rollback_replay_index(live, 10));
    CHECK(!cw_rollback_replay_index(replay, 257));
    CHECK(cw_rollback_replay_index(replay, 10));
    for (int i = 0; i < steps; i++) CHECK_EQ_INT(cw_rollback_advance(replay, i*DT), 1);
    CHECK_EQ_INT(cw_rollback_advance(replay, steps*DT), 0);
    cw_rollback_stats stats = cw_rollback_get_stats(replay);
    CHECK(stats.hashes_checked == steps+1 && stats.first_desync_tick == -1 && stats.desyncs == 0);
    CHECK_EQ_INT(cw_rollback_tick(replay), steps);
    cw_rollback_replay_info info = cw_rollback_replay_get_info(replay);
    CHECK(info.checkpoints == 11 && info.checkpoint_bytes > 0 && info.first_edit == -1);
    CHECK(!cw_rollback_replay_seek(replay, steps+1));
    CHECK(!cw_rollback_replay_index(replay, 2));
    CHECK(!cw_rollback_replay_edit(replay, steps-1, 0, NULL, 0));
    cw_state *probe = cw_state_new();
    const int route[] = { 241, 914, 0, 1000, 77, 239, 240, 1100, 0, 100 };
    for (size_t i = 0; i < CW_ARRAY_LEN(route); i++) {
      int target = route[i];
      CHECK(cw_rollback_replay_seek(replay, (uint32_t)target));
      CHECK_EQ_INT(cw_rollback_tick(replay), target);
      CHECK_EQ_INT(cw_rollback_confirmed_tick(replay), target);
      CHECK(cw_rollback_state_hash(replay, target, &hash) && hash == expected[target]);
      CHECK(!cw_rollback_state_hash(replay, target+1, &hash));
      CHECK(!cw_rollback_saved_state(replay, target+1));
      cw_state_save(probe, trees[1]);
      CHECK(cw_state_hash(probe) == expected[target]);
      stats = cw_rollback_get_stats(replay);
      CHECK(stats.hashes_checked == (uint32_t)target+1 && !stats.desyncs);
      info = cw_rollback_replay_get_info(replay);
      CHECK(info.seek_steps <= 100 && info.seek_from + info.seek_steps == (uint32_t)target);
    }
    CHECK(!cw_rollback_state_hash(replay, 99, &hash)); /* overwritten before the jump */
    uint8_t changed = *(const uint8_t *)cw_rollback_input(trees[1], 0) ^ 16;
    CHECK(!cw_rollback_replay_edit(replay, 100, 1, &changed, 1));
    CHECK(!cw_rollback_replay_edit(replay, 100, 0, &changed, 2));
    CHECK(!cw_rollback_replay_edit(replay, steps, 0, &changed, 1));
    CHECK(cw_rollback_replay_edit(replay, 850, 0, &changed, 1));
    CHECK(cw_rollback_replay_edit(replay, 100, 0, &changed, 1));
    info = cw_rollback_replay_get_info(replay);
    CHECK(info.edits == 2 && info.first_edit == 100 && info.checkpoints == 2);
    CHECK(cw_rollback_replay_seek(replay, steps));
    info = cw_rollback_replay_get_info(replay);
    CHECK(info.seek_from == 100 && info.first_difference == 101 && info.different_states > 0);
    CHECK(cw_rollback_get_stats(replay).hashes_checked == 101 && !cw_rollback_get_stats(replay).desyncs);
    uint32_t branch = 0;
    CHECK(cw_rollback_state_hash(replay, steps, &branch) && branch != expected[steps]);
    CHECK(cw_rollback_replay_seek(replay, 817));
    CHECK(cw_rollback_replay_get_info(replay).first_difference == 101);
    CHECK(cw_rollback_replay_seek(replay, steps));
    CHECK(cw_rollback_state_hash(replay, steps, &hash) && hash == branch);
    CHECK(cw_rollback_replay_seek(replay, 100));
    CHECK(cw_rollback_replay_edit(replay, 100, 0, NULL, 0));
    CHECK(cw_rollback_replay_edit(replay, 850, 0, NULL, 0));
    CHECK(cw_rollback_replay_seek(replay, steps));
    CHECK(cw_rollback_get_stats(replay).hashes_checked == steps+1 && !cw_rollback_get_stats(replay).desyncs);
    CHECK(cw_rollback_replay_get_info(replay).first_difference == -1);
    cw_state_save(probe, trees[1]);
    CHECK(cw_state_hash(probe) == expected[steps]);
    cw_state_free(probe);
    cw_rollback_free(replay);
  }
  cw_rollback_free(live);
  for (int i = 0; i < 2; i++) cw_tree_free(trees[i]);
}

static void trace_tick(const char *line, size_t bytes, void *user) {
  int *next = user;
  char prefix[96];
  snprintf(prefix, sizeof prefix, "{\"version\":1,\"first\":295,\"last\":309,\"tick\":%d,", (*next)++);
  CHECK(bytes > 1 && bytes == strlen(line) && line[bytes-1] == '\n');
  CHECK(!strncmp(line, prefix, strlen(prefix)));
  CHECK(strstr(line, "\"used\":[") && strstr(line, "\"TestRBMover\""));
}

typedef struct rb_run { uint32_t hash_a, hash_b; uint32_t desyncs, rollbacks, resim, checked; } rb_run;
static rb_run run_rollback(bool no_rollback) {
  if (!cw_node_type_find("TestRBMover")) cw_node_type_register(&rbm_type);
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *s[2];
  cw_tree *t[2];
  cw_rollback *rb[2];
  for (int i = 0; i < 2; i++) {
    cw_net_sim_desc sd = { .latency = 0.06, .jitter = 0.04, .loss = 0.15f, .seed = 10u + (uint64_t)i };
    s[i] = cw_net_session_new(&(cw_net_session_desc){ cw_net_sim_new(cw_net_loopback_endpoint(hub, i ? "p1" : "p0"), &sd), i, 0xAB, 0 });
    t[i] = cw_tree_new();
    cw_tree_seed(t[i], 99);
    for (int p = 0; p < 2; p++) {
      cw_node m = cw_node_new("TestRBMover", p ? "P1" : "P0");
      cw_node_set(m, "player", cw_val_int(p));
      cw_node_add_child(cw_tree_root(t[i]), m);
    }
    rb[i] = cw_rollback_new(&(cw_rollback_desc){ .session = s[i], .tree = t[i], .players = 2, .input_size = 1, .input_delay = 2,
                                                 .max_prediction = 8, .hash_interval = 5, .dt = DT, .sample_input = rb_sample,
                                                 .no_rollback = no_rollback });
  }
  int next_tick = 295;
  CHECK(!cw_rollback_set_trace(rb[0], 310, 309, trace_tick, &next_tick));
  CHECK(cw_rollback_set_trace(rb[0], 295, 309, trace_tick, &next_tick));
  cw_net_connect(s[1], "loop:p0");
  double now = 0;
  for (int step = 0; step < 700; step++, now += DT) {
    cw_rollback_advance(rb[0], now);
    cw_rollback_advance(rb[1], now);
  }
  CHECK_EQ_INT(next_tick, 310);
  CHECK(!cw_rollback_set_trace(rb[0], 295, 309, trace_tick, &next_tick));
  CHECK(cw_rollback_set_trace(rb[0], 0, 0, NULL, NULL));
  rb_run r = { 0 };
  uint64_t probe = 500;
  CHECK(cw_rollback_confirmed_tick(rb[0]) > probe && cw_rollback_confirmed_tick(rb[1]) > probe);
  cw_rollback_state_hash(rb[0], probe, &r.hash_a);
  cw_rollback_state_hash(rb[1], probe, &r.hash_b);
  for (int i = 0; i < 2; i++) {
    cw_rollback_stats st = cw_rollback_get_stats(rb[i]);
    r.desyncs += st.desyncs;
    r.rollbacks += st.rollbacks;
    r.resim += st.resim_ticks;
    r.checked += st.hashes_checked;
  }
  for (int i = 0; i < 2; i++) {
    cw_rollback_free(rb[i]);
    cw_net_session_free(s[i]);
    cw_tree_free(t[i]);
  }
  cw_net_loopback_free(hub);
  return r;
}

/* Compare a full mesh against an all-local game at the same confirmed ticks.
 * The wide case starts with more inputs than a single message can carry. */
static void stress_mesh(int players, int delay, float loss) {
  if (!cw_node_type_find("TestRBMover")) cw_node_type_register(&rbm_type);
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *sessions[CW_NET_MAX_PEERS];
  cw_tree *trees[CW_NET_MAX_PEERS + 1];
  cw_rollback *games[CW_NET_MAX_PEERS + 1];
  for (int i = 0; i <= players; i++) {
    char name[24];
    if (i < players) {
      snprintf(name, sizeof name, "mesh%d", i);
      cw_net_sim_desc sd = { .latency = .055, .jitter = .045, .dup = .05f, .loss = loss, .seed = 712u + (uint64_t)i };
      sessions[i] = cw_net_session_new(&(cw_net_session_desc){
        cw_net_sim_new(cw_net_loopback_endpoint(hub, name), &sd), i, 0xAB, 0 });
    }
    cw_tree *tree = trees[i] = cw_tree_new();
    cw_tree_seed(tree, 99);
    for (int p = 0; p < players; p++) {
      snprintf(name, sizeof name, "P%d", p);
      cw_node m = cw_node_new("TestRBMover", name);
      cw_node_set(m, "player", cw_val_int(p));
      cw_node_add_child(cw_tree_root(tree), m);
    }
    games[i] = cw_rollback_new(&(cw_rollback_desc){
      .session = i < players ? sessions[i] : NULL, .tree = tree, .players = players,
      .input_size = CW_ROLLBACK_MAX_INPUT, .input_delay = delay, .max_prediction = 16,
      .hash_interval = 10, .dt = DT, .sample_input = rb_sample });
  }
  for (int i = 1; i < players; i++) {
    for (int j = 0; j < i; j++) {
      char addr[32];
      snprintf(addr, sizeof addr, "loop:mesh%d", j);
      cw_net_connect(sessions[i], addr);
    }
  }
  for (int step = 0; step < 720; step++)
    for (int i = 0; i <= players; i++) cw_rollback_advance(games[i], step * DT);

  uint32_t corrections = 0, checked = 0;
  uint64_t slowest = 720;
  for (int i = 0; i < players; i++) {
    cw_rollback_stats st = cw_rollback_get_stats(games[i]);
    corrections += st.rollbacks;
    checked += st.hashes_checked;
    CHECK(st.desyncs == 0);
    CHECK(st.hashes_checked >= 30u * (unsigned)(players - 1));
    uint64_t confirmed = cw_rollback_confirmed_tick(games[i]);
    if (confirmed < slowest) slowest = confirmed;
    CHECK(confirmed >= 400);
    for (uint64_t tick = 100; tick <= 400; tick += 100) {
      uint32_t local = 0, remote = 0;
      CHECK(cw_rollback_state_hash(games[players], tick, &local));
      CHECK(cw_rollback_state_hash(games[i], tick, &remote));
      CHECK(local == remote);
    }
  }
  if (delay == 0) CHECK(corrections > 0);
  cw_info("rollback mesh: %d players, delay %d, slowest confirmed %llu, %u corrections, %u hashes",
          players, delay, (unsigned long long)slowest, corrections, checked);
  for (int i = 0; i <= players; i++) {
    cw_rollback_free(games[i]);
    if (i < players) cw_net_session_free(sessions[i]);
    cw_tree_free(trees[i]);
  }
  cw_net_loopback_free(hub);
}

static void test_rollback_mesh(void) {
  stress_mesh(2, 35, .1f);
  stress_mesh(4, 0, .2f);
  stress_mesh(CW_NET_MAX_PEERS, 0, .1f);
}

static void test_rollback(void) {
  rb_run ok = run_rollback(false);
  CHECK_EQ_INT(ok.hash_a, ok.hash_b);
  CHECK_EQ_INT(ok.desyncs, 0);
  CHECK(ok.rollbacks > 10);
  CHECK(ok.checked > 100);
  /* the control: the same network without corrections must diverge, and the
   * in-band check must say so */
  rb_run bad = run_rollback(true);
  CHECK(bad.hash_a != bad.hash_b);
  CHECK(bad.desyncs > 0);
  cw_info("net rollback: %u rollbacks, %u ticks re-simulated, %u hashes compared, 0 desyncs; without rollback %u desyncs",
          ok.rollbacks, ok.resim, ok.checked, bad.desyncs);
  FOLD(ok);
}

/* rollback through the physics nodes: CharacterBody2D movers (move_and_slide,
 * query-based) against StaticBody2D ground and walls, touching each other */
typedef struct rbw { int player; } rbw;
static const cw_prop rbw_props[] = { CW_PROP_FIELD(rbw, player, CW_T_INT, CW_PROP_DEFAULT, "input slot"), CW_PROP_END };
static void rbw_fixed(cw_node n, void *data, double dt) {
  rbw *w = data;
  const uint8_t *in = cw_rollback_input(cw_node_tree(n), w->player);
  cw_value v, fl;
  cw_node_get_prop(n, "velocity", &v);
  cw_node_get_prop(n, "on_floor", &fl);
  float vx = (float)((in[0] & 1) - ((in[0] >> 1) & 1)) * 140.0f, vy = v.v[1] + 900.0f * (float)dt;
  if ((in[0] & 4) && fl.b) vy = -330;
  cw_node_set(n, "velocity", cw_val_vec2(vx, vy));
  cw_character2d_move_and_slide(n, (float)dt);
}
static cw_node_type rbw_type = { .name = "TestRBWalker", .parent = "CharacterBody2D", .data_size = sizeof(rbw), .props = rbw_props,
                                 .fixed_update = rbw_fixed };
static cw_node rb_shape(cw_node body, int kind, float w, float h) {
  cw_node s = cw_node_new("CollisionShape2D", "Shape");
  cw_value v = { CW_T_ENUM };
  v.i = kind;
  cw_node_set(s, "shape", v);
  cw_node_set(s, "size", cw_val_vec2(w, h));
  cw_node_set(s, "radius", cw_val_float(w * 0.5));
  cw_node_add_child(body, s);
  return s;
}
static cw_tree *phys_world(bool pile) {
  cw_tree *t = cw_tree_new();
  cw_node root = cw_tree_root(t);
  const float walls[3][4] = { { 200, 200, 1000, 20 }, { -60, 120, 20, 200 }, { 460, 120, 20, 200 } };
  for (int i = 0; i < 3; i++) {
    char name[8];
    snprintf(name, sizeof name, "W%d", i);
    cw_node g = cw_node_new("StaticBody2D", name);
    cw_node2d_set_position(g, cw_v2(walls[i][0], walls[i][1]));
    rb_shape(g, 0, walls[i][2], walls[i][3]);
    cw_node_add_child(root, g);
  }
  for (int p = 0; p < 2; p++) {
    cw_node c = cw_node_new("TestRBWalker", p ? "P1" : "P0");
    cw_node_set(c, "player", cw_val_int(p));
    cw_node2d_set_position(c, cw_v2(p ? 300.0f : 100.0f, 150));
    rb_shape(c, 1, 16, 16); /* circles */
    cw_node_add_child(root, c);
  }
  if (pile) { /* dynamic bodies: a pile the walkers push, which is what Box2D v3.2 snapshots made rollback-safe */
    for (int i = 0; i < 7; i++) {
      char name[8];
      snprintf(name, sizeof name, "C%d", i);
      cw_node c = cw_node_new("RigidBody2D", name);
      cw_node2d_set_position(c, cw_v2(180.0f + 7.0f * (float)(i % 3) + 24.0f * (float)(i / 4), 160.0f - 18.0f * (float)(i % 4)));
      rb_shape(c, 0, 16, 16);
      cw_node_add_child(root, c);
    }
    cw_node a = cw_node_new("Area2D", "Zone");
    cw_node2d_set_position(a, cw_v2(260, 170));
    rb_shape(a, 0, 40, 40);
    cw_node_add_child(root, a);
  }
  return t;
}
static void rbw_sample(cw_rollback *rb, int player, void *out, void *user) {
  (void)user;
  uint64_t t = cw_rollback_tick(rb);
  uint32_t h = (uint32_t)((t / (uint64_t)(11 + player * 6)) * 2654435761u + (uint32_t)player * 40503u);
  h ^= h >> 15;
  ((uint8_t *)out)[0] = (uint8_t)((h & 3) == 3 ? (h & 1) : (h & 3)) | (uint8_t)(((h >> 7) % 5 == 0) << 2);
}
static void rbw3_fixed(cw_node n, void *data, double dt) {
  rbw *w = data;
  const uint8_t *in = cw_rollback_input(cw_node_tree(n), w->player);
  cw_value v, fl;
  cw_node_get_prop(n, "velocity", &v);
  cw_node_get_prop(n, "on_floor", &fl);
  float vx = (float)((in[0] & 1) - ((in[0] >> 1) & 1)) * 4.0f, vy = v.v[1] - 20.0f * (float)dt;
  if ((in[0] & 4) && fl.b) vy = 7;
  cw_node_set(n, "velocity", cw_val_vec3(vx, vy, (in[0] & 8) ? 2.0f : -1.0f));
  cw_character3d_move_and_slide(n, (float)dt);
}
static cw_node_type rbw3_type = { .name = "TestRBWalker3", .parent = "CharacterBody3D", .data_size = sizeof(rbw), .props = rbw_props,
                                  .fixed_update = rbw3_fixed };
static cw_node rb_shape3(cw_node body, int kind, float x, float y, float z) {
  cw_node s = cw_node_new("CollisionShape3D", "Shape");
  cw_value v = { CW_T_ENUM };
  v.i = kind;
  cw_node_set(s, "shape", v);
  cw_node_set(s, "size", cw_val_vec3(x, y, z));
  cw_node_set(s, "radius", cw_val_float(x * 0.5));
  cw_node_set(s, "height", cw_val_float(y));
  cw_node_add_child(body, s);
  return s;
}
static cw_tree *phys_world3(bool pile) {
  cw_tree *t = cw_tree_new();
  cw_node root = cw_tree_root(t);
  const float walls[5][6] = { { 0, -0.5f, 0, 40, 1, 40 }, { -6, 1, 0, 1, 4, 40 }, { 6, 1, 0, 1, 4, 40 }, { 0, 1, -6, 40, 4, 1 }, { 0, 1, 6, 40, 4, 1 } };
  for (int i = 0; i < 5; i++) {
    char name[8];
    snprintf(name, sizeof name, "W%d", i);
    cw_node g = cw_node_new("StaticBody3D", name);
    cw_node3d_set_position(g, (t3_vec3){ walls[i][0], walls[i][1], walls[i][2] });
    rb_shape3(g, 0, walls[i][3], walls[i][4], walls[i][5]);
    cw_node_add_child(root, g);
  }
  for (int p = 0; p < 2; p++) {
    cw_node c = cw_node_new("TestRBWalker3", p ? "P1" : "P0");
    cw_node_set(c, "player", cw_val_int(p));
    cw_node3d_set_position(c, (t3_vec3){ p ? 2.0f : -2.0f, 1, 0 });
    rb_shape3(c, 2, 0.6f, 1.8f, 0.6f); /* capsules */
    cw_node_add_child(root, c);
  }
  if (pile) {
    for (int i = 0; i < 6; i++) {
      char name[16];
      snprintf(name, sizeof name, "Cube%d", i);
      cw_node b = cw_node_new("RigidBody3D", name);
      cw_node3d_set_position(b, (t3_vec3){ 0.03f * i, 0.6f + i, 0 });
      rb_shape3(b, 0, 1, 1, 1);
      cw_node_add_child(root, b);
    }
    cw_node area = cw_node_new("Area3D", "Sensor");
    rb_shape3(area, 0, 3, 4, 3);
    cw_node_add_child(root, area);
  }
  return t;
}
static rb_run run_phys(bool no_rollback, bool three, bool pile) {
  if (!cw_node_type_find("TestRBWalker")) cw_node_type_register(&rbw_type);
  if (!cw_node_type_find("TestRBWalker3")) cw_node_type_register(&rbw3_type);
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *s[2];
  cw_tree *t[2];
  cw_rollback *rb[2];
  for (int i = 0; i < 2; i++) {
    cw_net_sim_desc sd = { .latency = 0.07, .jitter = 0.03, .loss = 0.1f, .seed = 20u + (uint64_t)i };
    s[i] = cw_net_session_new(&(cw_net_session_desc){ cw_net_sim_new(cw_net_loopback_endpoint(hub, i ? "p1" : "p0"), &sd), i, 0xAC, 0 });
    t[i] = three ? phys_world3(pile) : phys_world(pile);
    rb[i] = cw_rollback_new(&(cw_rollback_desc){ .session = s[i], .tree = t[i], .players = 2, .input_size = 1, .input_delay = 2,
                                                 .max_prediction = 8, .hash_interval = 5, .dt = DT, .sample_input = rbw_sample,
                                                 .no_rollback = no_rollback });
  }
  cw_net_connect(s[1], "loop:p0");
  double now = 0;
  for (int step = 0; step < 600; step++, now += DT) {
    cw_rollback_advance(rb[0], now);
    cw_rollback_advance(rb[1], now);
  }
  rb_run r = { 0 };
  cw_rollback_state_hash(rb[0], 500, &r.hash_a);
  cw_rollback_state_hash(rb[1], 500, &r.hash_b);
  for (int i = 0; i < 2; i++) {
    cw_rollback_stats st = cw_rollback_get_stats(rb[i]);
    r.desyncs += st.desyncs;
    r.rollbacks += st.rollbacks;
    r.resim += st.resim_ticks;
    r.checked += st.hashes_checked;
  }
  for (int i = 0; i < 2; i++) {
    cw_rollback_free(rb[i]);
    cw_net_session_free(s[i]);
    cw_tree_free(t[i]);
  }
  cw_net_loopback_free(hub);
  return r;
}
static void rollback_physics(bool three, bool pile) {
  rb_run ok = run_phys(false, three, pile);
  CHECK(ok.hash_a != 0);
  CHECK_EQ_INT(ok.hash_a, ok.hash_b);
  CHECK_EQ_INT(ok.desyncs, 0);
  CHECK(ok.rollbacks > 10);
  rb_run bad = run_phys(true, three, pile);
  CHECK(bad.desyncs > 0);
  cw_info("net rollback (CharacterBody%s%s): %u rollbacks, %u ticks re-simulated, %u hashes compared, %u desyncs; without rollback %u",
          three ? "3D" : "2D", pile ? " and a rigid body pile" : "", ok.rollbacks, ok.resim, ok.checked, ok.desyncs, bad.desyncs);
  FOLD(ok);
}
static void test_rollback_physics(void) { rollback_physics(false, false); }
static void rb_sensor_count(cw_node n, const cw_value *args, int count, void *user) {
  (void)n;
  (void)args;
  (void)count;
  (*(int *)user)++;
}

static void rollback_sensor3d(void) {
  cw_tree *t = cw_tree_new();
  cw_node root = cw_tree_root(t);
  cw_node floor = cw_node_new("StaticBody3D", "Floor");
  cw_node mesh = cw_node_new("MeshInstance3D", "Mesh");
  cw_value plane = { CW_T_ENUM };
  plane.i = 3;
  cw_node_set(mesh, "primitive", plane);
  cw_node_set(mesh, "size", cw_val_vec3(20, 1, 20));
  cw_node_add_child(floor, mesh);
  cw_node_set(rb_shape3(floor, 4, 1, 1, 1), "mesh", cw_val_string("../Mesh"));
  cw_node_add_child(root, floor);
  cw_node area = cw_node_new("Area3D", "Zone");
  cw_node3d_set_position(area, (t3_vec3){ 0, 1.5f, 0 });
  rb_shape3(area, 0, 2, 0.5f, 2);
  cw_node_add_child(root, area);
  cw_node body = cw_node_new("RigidBody3D", "Box");
  cw_node3d_set_position(body, (t3_vec3){ 0, 3, 0 });
  rb_shape3(body, 0, 1, 1, 1);
  cw_node_add_child(root, body);
  cw_node ball = cw_node_new("RigidBody3D", "Ball");
  cw_node3d_set_position(ball, (t3_vec3){ -3, 4, 0 });
  rb_shape3(ball, 1, 0.5f, 0.5f, 0.5f);
  cw_node_add_child(root, ball);
  cw_node pin = cw_node_new("Joint3D", "Pin");
  cw_node3d_set_position(pin, (t3_vec3){ -4, 4, 0 });
  cw_node_set(pin, "node_b", cw_val_string("../Ball"));
  cw_node_add_child(root, pin);
  int enters = 0, exits = 0;
  cw_connect(area, "body_entered", area, NULL, rb_sensor_count, &enters, 0);
  cw_connect(area, "body_exited", area, NULL, rb_sensor_count, &exits, 0);
  for (int i = 0; i < 120 && !enters; i++) cw_tree_fixed_update(t, DT);
  CHECK_EQ_INT(enters, 1);
  CHECK(cw_area3d_overlaps(area, body));
  cw_state *start = cw_state_new(), *end = cw_state_new();
  cw_state_save(start, t);
  uint64_t uid = cw_node_uid(body);
  uint32_t expected = 0;
  for (int pass = 0; pass < 2; pass++) {
    if (pass) {
      cw_node_free(pin);
      cw_node_free(body);
      cw_state_save(end, t); /* a distinct geometry registry */
      cw_state_load(start, t);
      body = cw_node_by_uid(t, uid);
      CHECK(cw_node_valid(body));
      CHECK(cw_area3d_overlaps(area, body));
      cw_state_save(end, t);
      CHECK_EQ_INT(cw_state_hash(end), cw_state_hash(start));
      cw_state_free(start); /* The restored floor still needs the mesh bytes. */
    }
    enters = exits = 0;
    for (int i = 0; i < 120; i++) cw_tree_fixed_update(t, DT);
    CHECK_EQ_INT(enters, 0);
    CHECK_EQ_INT(exits, 1);
    CHECK(!cw_area3d_overlaps(area, body));
    CHECK(fabsf(cw_node3d_position(body).y - 0.5f) < 0.05f);
    t3_vec3 arm = t3_vec3_sub(cw_node3d_position(ball), (t3_vec3){ -4, 4, 0 });
    CHECK(fabsf(t3_vec3_length(arm) - 1) < 0.05f);
    cw_state_save(end, t);
    if (pass) CHECK_EQ_INT(cw_state_hash(end), expected);
    else expected = cw_state_hash(end);
  }
  cw_state_free(end);
  cw_tree_free(t);
}

static void test_rollback_physics3d(void) {
  int32_t before = b3GetByteCount();
  rollback_sensor3d();
  rollback_physics(true, false);
  rollback_physics(true, true);
  setenv("CW_TEST_NO_PHYS3D_IMAGE", "1", 1);
  rb_run old = run_phys(false, true, true);
  unsetenv("CW_TEST_NO_PHYS3D_IMAGE");
  CHECK(old.desyncs > 0 || old.hash_a != old.hash_b);
  cw_info("net rollback, pile without the Box3D image: %u desyncs", old.desyncs);
  CHECK_EQ_INT(b3GetByteCount(), before);
}
static void test_rollback_physics2d_dynamic(void) {
  rollback_physics(false, true);
  /* the control that must fail: the same run restoring only the nodes (what rollback did before Box2D v3.2 snapshots):
   * a restored pile diverges from one that never rolled back */
  setenv("CW_TEST_NO_PHYS2D_IMAGE", "1", 1);
  rb_run old = run_phys(false, false, true);
  unsetenv("CW_TEST_NO_PHYS2D_IMAGE");
  CHECK(old.desyncs > 0 || old.hash_a != old.hash_b);
  cw_info("net rollback, pile without the Box2D image: %u desyncs (hash %s)", old.desyncs, old.hash_a == old.hash_b ? "equal" : "differs");
}

/* input_delay 0 means no delay (it used to mean 2) */
typedef struct rbp { int pad; } rbp;
static uint8_t rbp_seen[8];
static void rbp_fixed(cw_node n, void *data, double dt) {
  (void)data, (void)dt;
  cw_rollback *rb = cw_rollback_of(cw_node_tree(n));
  uint64_t t = cw_rollback_tick(rb);
  if (t < 8) rbp_seen[t] = ((const uint8_t *)cw_rollback_input(cw_node_tree(n), 0))[0];
}
static cw_node_type rbp_type = { .name = "TestRBProbe", .parent = "Node", .data_size = sizeof(rbp), .fixed_update = rbp_fixed };
static void rbp_sample(cw_rollback *rb, int player, void *out, void *user) {
  (void)player, (void)user;
  ((uint8_t *)out)[0] = (uint8_t)(cw_rollback_tick(rb) + 1); /* sampled at tick T: 1 + T */
}
static int first_input_tick(int delay) {
  if (!cw_node_type_find("TestRBProbe")) cw_node_type_register(&rbp_type);
  memset(rbp_seen, 0, sizeof rbp_seen);
  cw_tree *t = cw_tree_new();
  cw_node_add_child(cw_tree_root(t), cw_node_new("TestRBProbe", "Probe"));
  cw_rollback *rb = cw_rollback_new(&(cw_rollback_desc){ .tree = t, .players = 1, .input_size = 1, .input_delay = delay,
                                                         .dt = DT, .sample_input = rbp_sample });
  for (int i = 0; i < 6; i++) cw_rollback_advance(rb, i * DT);
  cw_rollback_free(rb);
  cw_tree_free(t);
  for (int k = 0; k < 8; k++)
    if (rbp_seen[k] == 1) return k;
  return -1;
}
static void test_rollback_delay(void) {
  CHECK_EQ_INT(first_input_tick(0), 0);
  CHECK_EQ_INT(first_input_tick(2), 2);
  CHECK_EQ_INT(first_input_tick(-1), 0);
}

static bool watch_packet(cw_net_transport *t, int link, const void *data, int len) {
  const uint8_t expected[] = {0, 128, 255, 127};
  return t != NULL && link == 42 && len == 4 && !memcmp(data, expected, sizeof expected);
}

static bool input_packet(cw_net_transport *t, int link, const void *data, int len) {
  const uint8_t expected[] = {0x49, 4, 3, 2, 1, 42};
  return t && link == 3 && len == 6 && !memcmp(data, expected, sizeof expected);
}

static void test_world_batch(void) {
  uint8_t bytes[CW_NET_MAX_PACKET] = {11};
  cw_world_event events[CW_WORLD_BATCH_MAX];
  cw_net_event e = {CW_NET_EV_MESSAGE, 0, bytes, 1};
  for (int i = 0; i < CW_WORLD_BATCH_MAX; ++i) {
    bytes[e.len] = 5;
    bytes[e.len + 2] = CW_WORLD_LEAVE;
    bytes[e.len + 3] = (uint8_t)(i + 1);
    e.len += 7;
  }
  CHECK(cw_net_world_unpack(&e, events, CW_WORLD_BATCH_MAX) == CW_WORLD_BATCH_MAX);
  for (int i = 0; i < CW_WORLD_BATCH_MAX; ++i)
    CHECK(events[i].id == (uint32_t)(i + 1) && events[i].kind == CW_WORLD_LEAVE);
  CHECK(cw_net_world_unpack(&e, events, CW_WORLD_BATCH_MAX - 1) == -1);
  e.len--;
  CHECK(cw_net_world_unpack(&e, events, CW_WORLD_BATCH_MAX) == -1);
  e.len = 15;
  bytes[10] = CW_WORLD_SYNCED;
  CHECK(cw_net_world_unpack(&e, events, 2) == -1);
  bytes[10] = 11;
  CHECK(cw_net_world_unpack(&e, events, 2) == -1);
  bytes[8] = 255;
  CHECK(cw_net_world_unpack(&e, events, 2) == -1);
  e.len = 8;
  CHECK(cw_net_world_unpack(&e, events, 2) == -1);
  e.data += 3;
  e.len = 5;
  CHECK(cw_net_world_unpack(&e, events, 1) == 1 && events[0].id == 1);
  /* 133 nine-byte bodies fill one packet exactly. IDs and spans stay
   * independent even though the group shares the kind and stride. */
  memset(bytes, 0, sizeof bytes);
  e = (cw_net_event){CW_NET_EV_MESSAGE, 0, bytes, sizeof bytes};
  bytes[0] = 12;
  bytes[1] = 9;
  for (int i = 0; i < 133; ++i) {
    uint8_t *body = bytes + 3 + 9*i;
    body[0] = (uint8_t)(i+1);
    body[4] = (uint8_t)(i%2);
    body[6] = 2;
    body[8] = (uint8_t)(255-i);
  }
  CHECK(!cw_net_world_decode(&e, events));
  CHECK(cw_net_world_unpack(&e, events, 133) == 133);
  for (int i = 0; i < 133; ++i)
    CHECK(events[i].kind == CW_WORLD_UPDATE && events[i].x == i%2 && events[i].y == 2 &&
          events[i].id == (uint32_t)i+1 && events[i].len == 1 && events[i].data[0] == 255-i);
  bytes[0] = 13;
  CHECK(cw_net_world_unpack(&e, events, 132) == -1);
  CHECK(cw_net_world_unpack(&e, events, 133) == 133);
  for (int i = 0; i < 133; ++i) {
    cw_world_snapshot state = {.id=(uint32_t)i+1, .len=2};
    CHECK(events[i].kind == CW_WORLD_DELTA && cw_net_world_apply(&state, events+i) &&
          state.data[i%2] == 255-i && !state.data[1-i%2]);
  }
  bytes[1195] = 2; /* Last span crosses the snapshot boundary. */
  CHECK(cw_net_world_unpack(&e, events, 133) == -1);
  bytes[1195] = 0;
  bytes[1191] = 0;
  CHECK(cw_net_world_unpack(&e, events, 133) == -1);
  bytes[1191] = 133;
  e.len--;
  CHECK(cw_net_world_unpack(&e, events, 133) == -1);
  e.len = 12;
  CHECK(cw_net_world_unpack(&e, events, 133) == -1);
  bytes[1] = 0;
  CHECK(cw_net_world_unpack(&e, events, 133) == -1);

}

static void test_authority(void) {
  cw_net_transport t = {.send = input_packet};
  CHECK(cw_net_world_input(&t, 3, 0x01020304, "*", 1));
  CHECK(!cw_net_world_input(&t, 3, 0, NULL, 0));
  CHECK(!cw_net_world_input(&t, 3, 1, NULL, 1));
  CHECK(!cw_net_world_input(&t, 3, 1, "*", 257));
  uint8_t packet[] = {CW_WORLD_SELF, 1,0,0,0, 255,255,2,0, 1,2,3,4, 255,255,255,255, 12};
  cw_net_event e = {.type = CW_NET_EV_MESSAGE, .data = packet, .len = sizeof packet};
  cw_world_event w = {0};
  cw_world_snapshot state = {0};
  CHECK(cw_net_world_decode(&e, &w) && w.tick == 0x04030201 && w.sequence == UINT32_MAX);
  CHECK(cw_net_world_apply(&state, &w) && state.id == 1 && state.x == -1 && state.y == 2 &&
        state.len == 1 && state.data[0] == 12);
  e.len = 16;
  CHECK(!cw_net_world_decode(&e, &w));
}

static void test_spectator(void) {
  cw_net_transport transport = {.send = watch_packet};
  CHECK(cw_net_world_watch(&transport, 42, -32768, 32767));
  CHECK(!cw_net_world_watch(&transport, -1, 0, 0));
  uint8_t packet[5 + CW_WORLD_TICKET_BYTES] = {CW_WORLD_SPECTATOR, 42};
  cw_net_event event = {.type = CW_NET_EV_MESSAGE, .data = packet, .len = sizeof packet};
  cw_world_event w;
  CHECK(cw_net_world_decode(&event, &w) && w.kind == CW_WORLD_SPECTATOR && w.id == 42 &&
        w.len == CW_WORLD_TICKET_BYTES && w.data == packet + 5);
  event.len--;
  CHECK(!cw_net_world_decode(&event, &w));
  event.len = 5;
  CHECK(cw_net_world_decode(&event, &w) && w.kind == CW_WORLD_SPECTATOR && !w.len && !w.data);
  packet[1] = 0;
  CHECK(!cw_net_world_decode(&event, &w));
}

/* Disconnect after wrapping the input ring. Preserve both games but
 * replace one session, then compare every recovered hash to local play. */
static cw_net_session *rejoin_session(cw_net_loopback *hub, int i, const char *url, cw_net_transport **borrowed,
                                     const cw_net_match_ticket *ticket) {
  cw_net_transport *tr;
#if !CW_CART
  if (url) tr = cw_net_relay_new(cw_net_websocket_new());
  else
#endif
    tr = lossy(hub, i ? "returning" : "host", (uint64_t)i + 12, 0.08f);
  *borrowed = tr;
  if (ticket) CHECK(cw_net_relay_resume(tr, ticket));
  cw_net_session *s = cw_net_session_new(&(cw_net_session_desc){ tr, url ? -1 : i, 42, 5 });
  if (url || i) CHECK(cw_net_connect(s, url ? url : "loop:host"));
  return s;
}

static void rejoin_game(const char *url, bool recover) {
  if (!cw_node_type_find("TestRBMover")) cw_node_type_register(&rbm_type);
  cw_net_loopback *hub = cw_net_loopback_new();
  cw_net_session *s[3] = {0};
  cw_tree *tree[3];
  cw_rollback *rb[3];
  cw_net_transport *relay[2];
  cw_net_match_ticket ticket = {0}, rotated;
  const int depth = 48;
  double now = 0;
  for (int i = 0; i < 3; i++) {
    if (i < 2) s[i] = rejoin_session(hub, i, url, &relay[i], NULL);
    tree[i] = cw_tree_new();
    cw_tree_seed(tree[i], 99);
    for (int p = 0; p < 2; p++) {
      cw_node m = cw_node_new("TestRBMover", p ? "P1" : "P0");
      cw_node_set(m, "player", cw_val_int(p));
      cw_node_add_child(cw_tree_root(tree[i]), m);
    }
    rb[i] = cw_rollback_new(&(cw_rollback_desc){ .session = s[i], .tree = tree[i], .players = 2,
      .input_size = CW_ROLLBACK_MAX_INPUT, .input_delay = 2, .max_prediction = depth,
      .hash_interval = 8, .dt = DT, .sample_input = rb_sample, .wait_for_reconnect = recover });
    CHECK(!cw_rollback_rebind(rb[i], NULL));
  }
  for (int step = 0; step < 4000 && cw_rollback_tick(rb[1]) < 300; step++) {
#if !CW_CART
    if (url) SDL_Delay(1);
#endif
    now += url ? 0.001 : DT;
    for (int i = 0; i < 2; i++) cw_rollback_advance(rb[i], now);
  }
  CHECK(cw_rollback_tick(rb[1]) == 300);
  if (cw_rollback_tick(rb[1]) != 300) goto end;
  int slot = cw_net_local_player(s[1]);
  if (url) CHECK(cw_net_relay_ticket(relay[1], &ticket));
  if (recover) {
    CHECK(!cw_rollback_rebind(rb[1], s[0]));
    CHECK(cw_rollback_rebind(rb[1], NULL));
  } else {
    CHECK(!cw_rollback_rebind(rb[1], NULL));
    cw_rollback_free(rb[1]);
    rb[1] = NULL;
  }
  cw_net_session_free(s[1]);
  s[1] = NULL;
  for (int i = 0; i < 400; i++) {
#if !CW_CART
    if (url && i < 20) SDL_Delay(1);
#endif
    now += DT;
    cw_rollback_advance(rb[0], now);
    if (recover) cw_rollback_advance(rb[1], now);
  }
  CHECK(!cw_net_peer_connected(s[0], slot));
  if (!recover) {
    CHECK(cw_rollback_confirmed_tick(rb[0]) > 500); /* original repeat policy */
    goto end;
  }
  CHECK(cw_rollback_tick(rb[1]) == 300);
  CHECK(cw_rollback_confirmed_tick(rb[0]) <= 302);
  CHECK(cw_rollback_tick(rb[0]) == cw_rollback_confirmed_tick(rb[0]) + (uint64_t)depth);
  CHECK(cw_rollback_get_stats(rb[0]).stalls > 100);
  cw_net_session *wrong = cw_net_session_new(&(cw_net_session_desc){
      cw_net_loopback_endpoint(hub, "wrong"), slot, 43, 0 });
  CHECK(!cw_rollback_rebind(rb[1], wrong));
  cw_net_session_free(wrong);
  s[1] = rejoin_session(hub, 1, url, &relay[1], url ? &ticket : NULL);
  if (url) {
    CHECK(!cw_net_relay_ticket(relay[1], &rotated));
    CHECK(!cw_net_relay_resume(relay[1], &ticket));
  }
#if !CW_CART
  if (url) {
    CHECK(!cw_rollback_rebind(rb[1], s[1])); /* awaiting assignment */
    for (int i = 0; i < 2000 && cw_net_local_player(s[1]) < 0; i++) {
      SDL_Delay(1);
      cw_net_poll(s[1], now);
    }
  }
#endif
  CHECK(cw_net_local_player(s[1]) == slot);
  if (url) {
    CHECK(cw_net_relay_ticket(relay[1], &rotated));
    CHECK(memcmp(ticket.bytes, rotated.bytes, CW_MATCH_TICKET_BYTES) != 0);
  }
  CHECK(cw_rollback_rebind(rb[1], s[1]));
  for (int step = 0; step < 5000; step++) {
#if !CW_CART
    if (url) SDL_Delay(1);
#endif
    now += url ? 0.001 : DT;
    for (int i = 0; i < 2; i++) cw_rollback_advance(rb[i], now);
    if (cw_rollback_confirmed_tick(rb[0]) > 560 && cw_rollback_confirmed_tick(rb[1]) > 560) break;
  }
  for (int i = 0; i < 560; i++) cw_rollback_advance(rb[2], i * DT);
  for (int i = 0; i < 2; i++) {
    CHECK(cw_rollback_get_stats(rb[i]).desyncs == 0);
    CHECK(cw_rollback_confirmed_tick(rb[i]) > 560);
    bool matched = true;
    for (uint64_t t = 270; t <= 550; t++) {
      uint32_t expected = 0, actual = 0;
      matched &= cw_rollback_state_hash(rb[2], t, &expected) && cw_rollback_state_hash(rb[i], t, &actual) && actual == expected;
    }
    CHECK(matched);
  }
end:
  for (int i = 0; i < 3; i++) {
    cw_rollback_free(rb[i]);
    if (s[i]) cw_net_session_free(s[i]);
    cw_tree_free(tree[i]);
  }
  cw_net_loopback_free(hub);
}

static void test_rollback_rejoin(void) {
  rejoin_game(NULL, true);
  rejoin_game(NULL, false);
}

#if !CW_CART
/* Enabled only by tests/websocket.mjs, which owns an ephemeral loopback relay. */
static bool next_ws(cw_net_transport *t, cw_net_event *event) {
  double end = cw__net_wall_ms() + 3000;
  while (cw__net_wall_ms() < end)
    if (t->poll(t, 0, event)) return true;
  return false;
}
static void test_world(void) {
  const char *addr = getenv("CW_TEST_WORLD");
  if (!addr) return;
  cw_net_transport *a = cw_net_websocket_new(), *b = cw_net_websocket_new();
  cw_net_event e;
  cw_world_event w = {0};
  CHECK(a && b);
  if (!a || !b) goto end;
  CHECK(a->open(a, addr) == 0 && b->open(b, addr) == 0);
  CHECK(next_ws(a, &e) && e.type == CW_NET_EV_CONNECT && !cw_net_world_decode(&e, &w));
  CHECK(next_ws(a, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_WELCOME);
  uint32_t left = w.id;
  CHECK(next_ws(b, &e) && e.type == CW_NET_EV_CONNECT);
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_WELCOME);
  uint32_t right = w.id;
  CHECK(left && right && left != right);
  uint8_t full[1191] = {42};
  CHECK(!cw_net_world_send(a, 0, 0, 0, full, 1192));
  CHECK(cw_net_world_send(a, 0, -1, 32767, full, sizeof full));
  CHECK(cw_net_world_send(b, 0, 0, 32766, "B", 1));
  CHECK(next_ws(a, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_UPDATE &&
        w.id == right && w.len == 1 && w.data[0] == 'B');
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.id == left &&
        w.x == -1 && w.y == 32767 && w.len == 1191 && !memcmp(w.data, full, sizeof full));
  CHECK(cw_net_world_send(b, 0, 1, 32766, NULL, 0));
  CHECK(next_ws(a, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_LEAVE && w.id == right);
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_LEAVE && w.id == left);
  CHECK(cw_net_world_send(b, 0, -1, 32767, NULL, 0));
  CHECK(next_ws(a, &e) && cw_net_world_decode(&e, &w) && w.id == right && w.kind == CW_WORLD_UPDATE && !w.len);
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.id == left && w.len == 1191);
  /* More than one native receive queue, with maximum-size frames. */
  for (int i = 0; i < 320; i++) {
    full[0] = (uint8_t)i;
    full[1190] = (uint8_t)(i >> 8);
    CHECK(cw_net_world_send(a, 0, -1, 32767, full, sizeof full));
  }
  for (int i = 0; i < 320; i++) {
    bool ok = next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_UPDATE &&
              w.id == left && w.len == 1191 && w.data[0] == (uint8_t)i && w.data[1190] == (i >> 8);
    CHECK(ok);
    if (!ok) goto end;
  }
  /* One new subscriber gets both existing neighbors in the same turn. */
  CHECK(cw_net_world_send(a, 0, -1, 32767, NULL, 0));
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && !w.len);
  cw_net_transport *c = cw_net_websocket_new();
  char url[256];
  snprintf(url, sizeof url, "%s?batch=2", addr);
  CHECK(c && c->open(c, url) == 0);
  if (!c) goto end;
  CHECK(next_ws(c, &e) && e.type == CW_NET_EV_CONNECT);
  CHECK(next_ws(c, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_WELCOME);
  CHECK(cw_net_world_send(c, 0, -1, 32767, NULL, 0));
  cw_world_event pair[2] = {0};
  CHECK(next_ws(c, &e) && e.len == 19 && e.data[0] == 12 && cw_net_world_unpack(&e, pair, 2) == 2);
  CHECK(pair[0].id == left && pair[1].id == right && pair[1].x == -1 && pair[1].y == 32767);
  cw_net_transport_destroy(c);
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_UPDATE);
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_LEAVE);
  cw_net_transport_destroy(a);
  a = NULL;
  CHECK(next_ws(b, &e) && cw_net_world_decode(&e, &w) && w.kind == CW_WORLD_LEAVE && w.id == left);
end:
  cw_net_transport_destroy(a);
  cw_net_transport_destroy(b);
}

static bool world_read(cw_net_transport *t, cw_world_event *w, cw_world_kind kind) {
  cw_net_event e;
  return next_ws(t, &e) && cw_net_world_decode(&e, w) && w->kind == kind;
}

static void test_authority_ws(void) {
  const char *addr = getenv("CW_TEST_AUTHORITY");
  if (!addr) return;
  cw_net_transport *t = cw_net_websocket_new();
  cw_net_event e;
  cw_world_event w = {0};
  CHECK(t && t->open(t, addr) == 0 && next_ws(t, &e) && e.type == CW_NET_EV_CONNECT);
  if (!t) return;
  CHECK(world_read(t, &w, CW_WORLD_PLAYER));
  uint32_t id = w.id;
  CHECK(world_read(t, &w, CW_WORLD_SELF) && w.id == id && !w.sequence);
  int x = w.x;
  uint32_t tick = w.tick;
  uint8_t right = 1;
  CHECK(cw_net_world_input(t, 0, 19, &right, 1));
  CHECK(world_read(t, &w, CW_WORLD_SELF) && w.id == id && w.x == x + 1 &&
        w.sequence == 19 && w.tick > tick);
  char url[128];
  snprintf(url, sizeof url, "%s?batch=1", addr);
  cw_net_transport *b = cw_net_websocket_new();
  CHECK(b && b->open(b, url) == 0 && next_ws(b, &e) && e.type == CW_NET_EV_CONNECT);
  if (b) {
    CHECK(world_read(b, &w, CW_WORLD_PLAYER));
    uint32_t other = w.id;
    cw_world_event batch[2] = {0};
    CHECK(next_ws(b, &e) && cw_net_world_unpack(&e, batch, 2) == 2);
    CHECK(batch[0].kind == CW_WORLD_UPDATE && batch[0].id == id && batch[0].x == x + 1);
    CHECK(batch[1].kind == CW_WORLD_SELF && batch[1].id == other && batch[1].x == x);
    cw_net_transport_destroy(b);
  }
  cw_net_transport_destroy(t);
}

static void test_world_watch(void) {
  const char *addr = getenv("CW_TEST_WATCH");
  if (!addr) return;
  cw_net_transport *cam = cw_net_websocket_new(), *a = cw_net_websocket_new();
  cw_net_event e;
  cw_world_event w = {0};
  char url[128];
  snprintf(url, sizeof url, "%s?spectate=1", addr);
  CHECK(cam && a);
  if (!cam || !a) goto end;
  CHECK(a->open(a, addr) == 0 && next_ws(a, &e) && e.type == CW_NET_EV_CONNECT);
  CHECK(world_read(a, &w, CW_WORLD_WELCOME));
  uint32_t player = w.id;
  CHECK(cam->open(cam, url) == 0 && next_ws(cam, &e) && e.type == CW_NET_EV_CONNECT);
  bool ok = world_read(cam, &w, CW_WORLD_SPECTATOR);
  CHECK(ok && w.id != player && !w.len);
  if (!ok) goto end;
  uint32_t viewer = w.id;
  CHECK(!cw_net_world_watch(NULL, 0, 0, 0));
  CHECK(cw_net_world_watch(cam, 0, -32768, 32767));
  CHECK(world_read(cam, &w, CW_WORLD_SYNCED) && w.id == viewer);
  CHECK(cw_net_world_send(a, 0, -32767, 32766, "ABC", 3));
  CHECK(world_read(cam, &w, CW_WORLD_UPDATE) && w.id == player && w.len == 3);
  cw_world_snapshot state = {0};
  CHECK(cw_net_world_apply(&state, &w));
  CHECK(cw_net_world_send(a, 0, -32767, 32766, "AXC", 3));
  CHECK(world_read(cam, &w, CW_WORLD_DELTA) && cw_net_world_apply(&state, &w));
  CHECK(state.len == 3 && !memcmp(state.data, "AXC", 3));
  CHECK(cw_net_world_watch(cam, 0, 0, 0));
  CHECK(world_read(cam, &w, CW_WORLD_LEAVE) && w.id == player);
  CHECK(world_read(cam, &w, CW_WORLD_SYNCED) && w.id == viewer);
  CHECK(cw_net_world_watch(cam, 0, -32768, 32767));
  CHECK(world_read(cam, &w, CW_WORLD_UPDATE) && w.id == player && w.len == 3 && !memcmp(w.data, "AXC", 3));
  CHECK(world_read(cam, &w, CW_WORLD_SYNCED) && w.id == viewer);
  CHECK(!a->poll(a, 0, &e)); /* no camera updates or leaves */
  cw_net_transport_destroy(a);
  a = NULL;
  CHECK(world_read(cam, &w, CW_WORLD_LEAVE) && w.id == player);
end:
  cw_net_transport_destroy(cam);
  cw_net_transport_destroy(a);
}

static bool world_connect(cw_net_transport *t, const char *addr, const uint8_t *ticket, cw_world_event *w) {
  cw_net_event e;
  return t && t->open(t, addr) == 0 && next_ws(t, &e) && e.type == CW_NET_EV_CONNECT &&
         world_read(t, w, CW_WORLD_READY) && !w->id && !w->len &&
         !cw_net_world_join(t, 0, ticket, 1) &&
         cw_net_world_join(t, 0, ticket, ticket ? CW_WORLD_TICKET_BYTES : 0) &&
         world_read(t, w, ticket ? CW_WORLD_RESUMED : CW_WORLD_WELCOME) &&
         w->id && w->len == CW_WORLD_TICKET_BYTES;
}

static void test_world_resume(void) {
  const char *addr = getenv("CW_TEST_RESUME");
  if (!addr) return;
  cw_net_transport *a = cw_net_websocket_new(), *b = cw_net_websocket_new();
  cw_world_event w = {0};
  uint8_t ticket[CW_WORLD_TICKET_BYTES], full[1191] = {33};
  uint8_t packet[21] = {CW_WORLD_READY, 1};
  cw_net_event bad = {.type = CW_NET_EV_MESSAGE, .data = packet, .len = 5};
  CHECK(!cw_net_world_decode(&bad, &w)); /* READY has no assigned ID */
  packet[0] = CW_WORLD_RESTORE;
  CHECK(!cw_net_world_decode(&bad, &w));
  packet[0] = CW_WORLD_RESUMED;
  CHECK(!cw_net_world_decode(&bad, &w));
  bad.len = 20;
  CHECK(!cw_net_world_decode(&bad, &w));
  packet[0] = CW_WORLD_WELCOME;
  CHECK(!cw_net_world_decode(&bad, &w));
  packet[0] = CW_WORLD_SYNCED;
  CHECK(!cw_net_world_decode(&bad, &w));
  bool ok = world_connect(a, addr, NULL, &w);
  CHECK(ok);
  if (!ok) goto end;
  uint32_t self = w.id;
  memcpy(ticket, w.data, sizeof ticket);
  ok = world_connect(b, addr, NULL, &w);
  CHECK(ok);
  if (!ok) goto end;
  uint32_t peer = w.id;
  cw_world_snapshot snapshot = {0};
  CHECK(cw_net_world_send(a, 0, -32768, 7, full, sizeof full));
  CHECK(cw_net_world_send(b, 0, -32767, 8, "B", 1));
  CHECK(world_read(a, &w, CW_WORLD_UPDATE) && w.id == peer);
  CHECK(world_read(b, &w, CW_WORLD_UPDATE) && w.id == self && cw_net_world_apply(&snapshot, &w));
  const int edits[] = { 0, 600, 1190, -1 };
  for (int i = 0; i < 4; ++i) {
    if (edits[i] >= 0) full[edits[i]]++;
    CHECK(cw_net_world_send(a, 0, -32768, 7, full, sizeof full));
    CHECK(world_read(b, &w, CW_WORLD_DELTA) && w.id == self && w.len == (i == 3 ? 4 : 5));
    cw_world_snapshot wrong = { .id = peer, .len = sizeof full };
    CHECK(!cw_net_world_apply(&wrong, &w));
    wrong.id = self;
    wrong.len--;
    CHECK(!cw_net_world_apply(&wrong, &w));
    CHECK(cw_net_world_apply(&snapshot, &w) && snapshot.x == -32768 && snapshot.y == 7 &&
          snapshot.len == sizeof full && !memcmp(snapshot.data, full, sizeof full));
  }
  /* Patches cannot run past the baseline, even on malformed input. */
  uint8_t invalid[] = {CW_WORLD_DELTA, 1, 0, 0, 0, 4, 0, 4, 0, 1};
  bad.data = invalid;
  bad.len = sizeof invalid;
  CHECK(!cw_net_world_decode(&bad, &w));
  invalid[8] = 255;
  CHECK(!cw_net_world_decode(&bad, &w));
  bad.len = 8;
  CHECK(!cw_net_world_decode(&bad, &w));
  cw_net_transport_destroy(a);
  a = cw_net_websocket_new();
  ok = world_connect(a, addr, ticket, &w);
  CHECK(ok);
  if (!ok) goto end;
  CHECK(w.id == self && memcmp(ticket, w.data, sizeof ticket));
  CHECK(world_read(a, &w, CW_WORLD_RESTORE) && w.id == self && w.x == -32768 && w.y == 7 &&
        w.len == 1191 && !memcmp(full, w.data, sizeof full));
  CHECK(world_read(a, &w, CW_WORLD_UPDATE) && w.id == peer && w.len == 1 && w.data[0] == 'B');
  CHECK(world_read(a, &w, CW_WORLD_SYNCED) && w.id == self && !w.len);
  CHECK(cw_net_world_send(a, 0, -32767, 7, "A", 1));
  CHECK(world_read(b, &w, CW_WORLD_UPDATE) && w.id == self && w.len == 1 && w.data[0] == 'A');
end:
  cw_net_transport_destroy(a);
  cw_net_transport_destroy(b);
}

static void test_match_sessions(void) {
  const char *addr = getenv("CW_TEST_MATCH_SESSIONS");
  if (!addr) return;
  cw_net_session *sessions[CW_NET_MAX_PEERS] = {0};
  for (int i = 0; i < CW_NET_MAX_PEERS; ++i) {
    cw_net_transport *room = cw_net_relay_new(cw_net_websocket_new());
    sessions[i] = cw_net_session_new(&(cw_net_session_desc){ room, -1, 42, 3.0 });
    CHECK(sessions[i] && cw_net_connect(sessions[i], addr));
    if (!sessions[i]) goto end;
  }
  double start = cw__net_wall_ms();
  int connected;
  do {
    connected = 0;
    for (int i = 0; i < CW_NET_MAX_PEERS; ++i) {
      cw_net_poll(sessions[i], (cw__net_wall_ms() - start) / 1000.0);
      if (cw_net_peer_count(sessions[i]) == CW_NET_MAX_PEERS - 1) connected++;
    }
  } while (connected < CW_NET_MAX_PEERS && cw__net_wall_ms() - start < 5000);
  CHECK(connected == CW_NET_MAX_PEERS);
  int mask = 0;
  for (int i = 0; i < CW_NET_MAX_PEERS; ++i) {
    int slot = cw_net_local_player(sessions[i]);
    if (slot >= 0 && slot < CW_NET_MAX_PEERS) mask |= 1 << slot;
  }
  CHECK(mask == (1 << CW_NET_MAX_PEERS) - 1);
  /* One host streams a full snapshot to the seven others. Send a gameplay
   * message after the first batch of fragments, while all queues are busy. */
  if (connected != CW_NET_MAX_PEERS) goto end;
  transfer_probe receivers[CW_NET_MAX_PEERS] = { 0 };
  uint8_t *snapshot = cw_alloc(CW_NET_MAX_LARGE_MESSAGE, CW_MEM_CORE);
  for (int i = 0; i < CW_NET_MAX_LARGE_MESSAGE; i++) snapshot[i] = (uint8_t)(i ^ (i >> 10));
  uint32_t expected = cw_hash32(snapshot, CW_NET_MAX_LARGE_MESSAGE, CW_HASH32_INIT);
  for (int i = 1; i < CW_NET_MAX_PEERS; i++) {
    receivers[i].expected = expected;
    cw_net_on_bulk(sessions[i], 66, on_block, &receivers[i]);
    cw_net_on_message(sessions[i], 66, on_priority, &receivers[i]);
  }
  CHECK(cw_net_send_bulk(sessions[0], CW_NET_ALL, 66, snapshot, CW_NET_MAX_LARGE_MESSAGE));
  cw_free(snapshot);
  cw_net_flush(sessions[0]);
  const uint8_t marker = 0;
  CHECK(cw_net_send(sessions[0], CW_NET_ALL, CW_NET_RELIABLE, 66, &marker, 1));
  double deadline = cw__net_wall_ms() + 8000;
  int finished = 0;
  for (int step = 1; finished < CW_NET_MAX_PEERS - 1 && cw__net_wall_ms() < deadline; step++) {
    finished = 0;
    for (int i = 0; i < CW_NET_MAX_PEERS; i++) {
      receivers[i].tick = step;
      cw_net_poll(sessions[i], (cw__net_wall_ms() - start) / 1000.0);
      if (!i) continue;
      cw_net_peer_stats st = cw_net_get_peer_stats(sessions[0], cw_net_local_player(sessions[i]));
      if (receivers[i].blocks && !st.pending_bulk && !st.pending_reliable) finished++;
    }
    SDL_Delay(1);
  }
  CHECK_EQ_INT(finished, CW_NET_MAX_PEERS - 1);
  for (int i = 1; i < CW_NET_MAX_PEERS; i++) {
    CHECK_EQ_INT(receivers[i].markers, 1);
    CHECK_EQ_INT(receivers[i].blocks, 1);
    CHECK(receivers[i].first < receivers[i].last);
    CHECK(cw_net_peer_connected(sessions[0], cw_net_local_player(sessions[i])));
  }
end:
  for (int i = 0; i < CW_NET_MAX_PEERS; ++i)
    if (sessions[i]) cw_net_session_free(sessions[i]);
}

static void test_match_ws(void) {
  const char *addr = getenv("CW_TEST_MATCH");
  if (!addr) return;
  cw_net_transport *a = cw_net_relay_new(cw_net_websocket_new());
  cw_net_transport *b = cw_net_relay_new(cw_net_websocket_new());
  cw_net_event e;
  CHECK(a && b);
  if (!a || !b) goto end;
  CHECK(!cw_net_relay_ready(a, true) && !cw_net_relay_lobby(NULL).required);
  CHECK(a->open(a, addr) >= 0 && b->open(b, addr) >= 0);
  double deadline = cw__net_wall_ms() + 3000;
  while ((cw_net_relay_lobby(a).waiting != 2 || cw_net_relay_lobby(b).waiting != 2) &&
         cw__net_wall_ms() < deadline) {
    a->poll(a, 0, &e);
    b->poll(b, 0, &e);
  }
  cw_net_lobby lobby = cw_net_relay_lobby(a);
  CHECK(lobby.waiting == 2 && lobby.ready == 0 && lobby.required == 2 && !lobby.self_ready);
  CHECK(a->assigned_slot(a) == -1 && cw_net_relay_ready(b, true));
  while ((!cw_net_relay_lobby(b).self_ready || !cw_net_relay_lobby(a).ready) &&
         cw__net_wall_ms() < deadline) {
    a->poll(a, 0, &e);
    b->poll(b, 0, &e);
  }
  CHECK(cw_net_relay_lobby(b).self_ready && cw_net_relay_lobby(a).ready == 1);
  CHECK(cw_net_relay_ready(a, true));
  CHECK(next_ws(a, &e) && e.type == CW_NET_EV_CONNECT && e.link == 0);
  CHECK(next_ws(b, &e) && e.type == CW_NET_EV_CONNECT && e.link == 1);
  CHECK(a->assigned_slot(a) == 1 && b->assigned_slot(b) == 0);
  CHECK(!cw_net_relay_lobby(a).required && !cw_net_relay_ready(b, false));
  CHECK(b->send(b, 1, "ok", 2));
  CHECK(next_ws(a, &e) && e.type == CW_NET_EV_MESSAGE && e.len == 2 && !memcmp(e.data, "ok", 2));
end:
  cw_net_transport_destroy(a);
  cw_net_transport_destroy(b);
}

static void test_resume_ws(const char *addr) {
  resume_probe p = { .bulk = true, .length = 524305 };
  p.data = cw_alloc((size_t)p.length, CW_MEM_CORE);
  for (int i = 0; i < p.length; i++) p.data[i] = (uint8_t)(i ^ (i >> 10));
  cw_net_transport *ra, *rb;
  cw_net_session *a = rejoin_session(NULL, 0, addr, &ra, NULL);
  cw_net_session *b = rejoin_session(NULL, 1, addr, &rb, NULL);
  cw_net_match_ticket ticket = { 0 };
  double now = 0;
  for (int phase = 0; phase < 2; phase++) {
    for (int i = 0; i < 3000 && (!cw_net_peer_count(a) || !cw_net_peer_count(b)); i++) {
      now += .001;
      cw_net_poll(a, now); cw_net_poll(b, now);
      SDL_Delay(1);
    }
    if (!phase && cw_net_local_player(a) == 1) {
      cw_net_session *swap = a; a = b; b = swap;
      cw_net_transport *tmp = ra; ra = rb; rb = tmp;
    }
    CHECK(cw_net_peer_connected(a, 1) && cw_net_peer_connected(b, 0));
    if (!cw_net_peer_connected(a, 1) || !cw_net_peer_connected(b, 0)) break;
    if (!phase) {
      CHECK(cw_net_relay_ticket(ra, &ticket));
      cw_net_on_bulk(b, 70, resumed, &p);
      cw_net_on_peer(b, save_on_leave, &p);
      CHECK(cw_net_send_bulk(a, 1, 70, p.data, p.length));
      p.full = (int)cw_net_get_peer_stats(a, 1).pending_bulk;
      for (int i = 0; i < 1500 && cw_net_get_peer_stats(b, 0).bulk_assembling_bytes < 131072; i++) {
        now += .001;
        cw_net_poll(a, now); cw_net_poll(b, now);
        SDL_Delay(1);
      }
      cw_net_session_free(a);
      for (int i = 0; i < 1500 && cw_net_peer_count(b); i++) {
        now += .001;
        cw_net_poll(b, now);
        SDL_Delay(1);
      }
      CHECK(p.saved && p.received == 0);
      cw_net_off_peer(b, save_on_leave, &p);
      a = rejoin_session(NULL, 0, addr, &ra, &ticket);
    } else {
      cw_net_on_message(a, 71, send_suffix, &p);
      CHECK(cw_net_transfer_request(b, 0, 71, p.saved));
      p.prefix = (int)cw_net_get_peer_stats(b, 0).bulk_assembling_bytes;
      CHECK(p.prefix >= 131072 && p.prefix < p.length);
      for (int i = 0; i < 3000 && !p.received; i++) {
        now += .001;
        cw_net_poll(a, now); cw_net_poll(b, now);
        SDL_Delay(1);
      }
      CHECK_EQ_INT(p.requests, 1);
      CHECK_EQ_INT(p.received, 1);
      CHECK_EQ_INT(p.queued, p.full - p.prefix / 1091);
      cw_info("ws transfer: restored %d bytes and sent %d of %d fragments", p.prefix, p.queued, p.full);
    }
  }
  cw_net_session_free(a);
  cw_net_session_free(b);
  cw_net_checkpoint_free(p.saved);
  cw_free(p.data);
}

#include "webtransport.inc"

static void test_websocket(void) {
  if (getenv("CW_TEST_WEBTRANSPORT")) browser_channels();
  if (getenv("CW_TEST_TRANSFER_REJOIN")) test_resume_ws(getenv("CW_TEST_TRANSFER_REJOIN"));
  if (getenv("CW_TEST_REJOIN")) rejoin_game(getenv("CW_TEST_REJOIN"), true);
  test_match_ws();
  test_match_sessions();
  test_world();
  test_world_resume();
  test_authority_ws();
  test_world_watch();
  const char *addr = getenv("CW_TEST_WS_ROOM");
  if (!addr) return;
  cw_net_transport *a = cw_net_relay_new(cw_net_websocket_new());
  cw_net_transport *b = cw_net_relay_new(cw_net_websocket_new());
  cw_net_transport *extra = cw_net_websocket_new();
  CHECK(a && b && extra);
  if (!a || !b || !extra) goto end;
  CHECK(a->open(a, "wss://localhost/room") < 0);
  CHECK(a->open(a, "ws://localhost/room\r\n") < 0);
  CHECK(a->open(a, addr) >= 0 && b->open(b, addr) >= 0);
  CHECK(b->open(b, addr) < 0);
  cw_net_event e;
  double deadline = cw__net_wall_ms() + 3000;
  int left = -1, right = -1;
  while ((left < 0 || right < 0) && cw__net_wall_ms() < deadline) {
    if (a->poll(a, 0, &e) && e.type == CW_NET_EV_CONNECT) right = e.link;
    if (b->poll(b, 0, &e) && e.type == CW_NET_EV_CONNECT) left = e.link;
  }
  CHECK(left >= 0 && right >= 0 && left != right);
  if (left < 0 || right < 0) goto end;
  CHECK(a->assigned_slot(a) == left && b->assigned_slot(b) == right);
  CHECK(extra->open(extra, addr) >= 0);
  CHECK(next_ws(extra, &e) && e.type == CW_NET_EV_DISCONNECT);
  uint8_t packet[CW_NET_MAX_PACKET+1];
  for (int i = 0; i <= CW_NET_MAX_PACKET; ++i) packet[i] = (uint8_t)i;
  CHECK(!a->send(a, right, packet, CW_NET_MAX_PACKET+1));
  const int sizes[] = { 1, 125, 126, CW_NET_MAX_PACKET };
  for (int i = 0; i < 4; ++i) {
    int n = sizes[i];
    CHECK(a->send(a, right, packet, n));
    CHECK(next_ws(b, &e) && e.type == CW_NET_EV_MESSAGE && e.link == left && e.len == n && !memcmp(e.data, packet, n));
  }
  cw_net_transport_destroy(a);
  a = NULL;
  CHECK(next_ws(b, &e) && e.type == CW_NET_EV_DISCONNECT && e.link == left);
  CHECK(extra->open(extra, addr) >= 0);
  CHECK(next_ws(extra, &e) && e.type == CW_NET_EV_CONNECT);
  CHECK(next_ws(b, &e) && e.type == CW_NET_EV_CONNECT && e.link == left);
end:
  cw_net_transport_destroy(a);
  cw_net_transport_destroy(b);
  cw_net_transport_destroy(extra);
}
#endif

#if CW_CART
#define WS_TEST
#else
#define WS_TEST { "websocket", test_websocket },
#endif
CW_TEST_SUITE("net", WS_TEST { "uplink", test_uplink }, { "world_batch", test_world_batch }, { "authority", test_authority }, { "spectator", test_spectator }, { "channels", test_channels }, { "large", test_large }, { "bulk", test_bulk }, { "bulk_rate", test_bulk_rate }, { "transfer_resume", test_transfer_resume }, { "large_limits", test_large_limits }, { "state", test_state }, { "replication", test_replication }, { "static_authority", test_static_authority },
              { "rollback", test_rollback }, { "rollback_replay", test_rollback_replay }, { "rollback_physics", test_rollback_physics },
              { "rollback_physics3d", test_rollback_physics3d }, { "rollback_physics2d_dynamic", test_rollback_physics2d_dynamic },
              { "rollback_rejoin", test_rollback_rejoin }, { "rollback_mesh", test_rollback_mesh }, { "rollback_delay", test_rollback_delay })
