/* Sessions: player slots over transport links, a handshake, reliable-ordered
 * and unreliable messages in shared packets, acks, resends, RTT, timeouts.
 *
 * Packet: [u8 0xC7][u8 from_slot][u8 flags][u8 capabilities][u16 seq][u16 ack][u32 ack_bits]
 *         then messages: [u8 type][u8 channel][u16 len][u16 rseq if reliable][payload]
 * flags bit 0: the sender has our HELLO (we stop repeating it); bit 1: an
 * unsequenced HELLO to a link no slot is bound to yet.
 * ack / ack_bits: the newest packet seq received from the destination and a
 * bit per each of the 32 before it. A reliable message is resent until a
 * packet carrying it is acked, and delivered in rseq order exactly once per channel. */
#include <stdio.h>
#include <stdlib.h>

#include "net_internal.h"
#include "cartwheel/core.h"

#define MAGIC 0xC7
#define HDR 12
#define PKT_RING 256
#define REL_WINDOW 256
#define REL_QUEUE 4096
#define CAP_TRANSFERS 1 /* supports both ordered and background transfers */
#define BULK_CHANNEL 2 /* wire only, restricted to fragments */
#define BULK_PACKETS 4
enum { GAME, BULK, STREAMS };
#define FRAGMENT_HEADER 9 /* game type, total bytes, offset */
#define FRAGMENT_BYTES (CW_NET_MAX_MESSAGE - FRAGMENT_HEADER)
#define MAX_LINKS 256
#define KEEPALIVE 0.1
#define ACK_DELAY 0.03

typedef struct pend_msg {
  uint16_t rseq;
  uint8_t type;
  int len;
  uint8_t *data;
  double last_sent;
  bool sent;
} pend_msg;
typedef struct unrel_msg {
  uint8_t type;
  int len;
  uint8_t *data;
} unrel_msg;
typedef struct pkt_rec {
  bool used, acked;
  uint16_t seq;
  double time;
  int stream, nrel;
  uint16_t rseqs[48];
} pkt_rec;
typedef struct rel_slot {
  bool has;
  uint8_t type;
  int len;
  uint8_t *data;
} rel_slot;

typedef struct assembly {
  uint8_t *data;
  uint32_t total, used;
  uint8_t type;
  bool awaiting_resume;
} assembly;

typedef struct reliable_stream {
  uint16_t rel_next, rel_expect;
  CW_ARRAY(pend_msg) pending;
  rel_slot inbox[REL_WINDOW];
  assembly incoming;
} reliable_stream;

typedef struct peer {
  bool connected, they_know_us;
  int link;
  double last_recv, last_sent;
  double bulk_credit, bulk_time;
  uint16_t send_seq;
  bool any_recv, ack_owed;
  uint16_t recv_max;
  uint32_t recv_bits;
  reliable_stream streams[STREAMS];
  CW_ARRAY(unrel_msg) unrel;
  pkt_rec ring[PKT_RING];
  double rtt;
  bool rtt_init;
  cw_net_peer_stats st;
} peer;

typedef struct link_rec {
  bool open;
  int slot;        /* -1 until a HELLO bound it */
  double last_hello;
  bool refused_logged;
} link_rec;

struct cw_net_session {
  cw_net_transport *tr;
  int local;
  uint32_t protocol;
  double timeout, now;
  peer peers[CW_NET_MAX_PEERS];
  const assembly *leaving;
  int leaving_slot;
  link_rec links[MAX_LINKS];
  struct { cw_net_msg_fn fn; void *user; } handlers[256], large[STREAMS][256];
  struct { cw_net_peer_fn fn; void *user; } peer_fns[8];
  cw_tree *tree;
  cw_node root;
  cw_map authority; /* node uid -> player + 1 */
  void *repl;
  uint8_t pkt[CW_NET_MAX_PACKET];
};

static inline bool seq_newer(uint16_t a, uint16_t b) { return (int16_t)(a - b) > 0; }

static void discard(assembly *a) {
  cw_free(a->data);
  *a = (assembly){ 0 };
}

static void peer_reset(peer *p) {
  for (int k = 0; k < STREAMS; k++) {
    reliable_stream *q = &p->streams[k];
    discard(&q->incoming);
    for (int i = 0; i < q->pending.count; i++) cw_free(q->pending.data[i].data);
    cw_array_free(&q->pending);
    for (int i = 0; i < REL_WINDOW; i++) cw_free(q->inbox[i].data);
  }
  for (int i = 0; i < p->unrel.count; i++) cw_free(p->unrel.data[i].data);
  cw_array_free(&p->unrel);
  memset(p, 0, sizeof *p);
  p->link = -1;
  p->send_seq = 1; /* A peer with no packets received yet sends ack zero. */
  p->rtt = 0.2;
}

cw_net_session *cw_net_session_new(const cw_net_session_desc *d) {
  if (!d->transport) {
    cw_error("cw_net_session_new: no transport (cw_net_udp_new / cw_net_wcpeer_new / cw_net_loopback_endpoint)");
    return NULL;
  }
  CW_ASSERT(d->local_player >= -1 && d->local_player < CW_NET_MAX_PEERS, "local_player is a slot 0..CW_NET_MAX_PEERS-1, or -1");
  cw_net_session *s = cw_calloc(1, sizeof *s, CW_MEM_CORE);
  s->tr = d->transport;
  s->local = d->local_player;
  s->protocol = d->protocol;
  s->timeout = d->timeout > 0 ? d->timeout : 5.0;
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) peer_reset(&s->peers[i]);
  for (int i = 0; i < MAX_LINKS; i++) s->links[i].slot = -1;
  cw_map_init(&s->authority, CW_MEM_CORE);
  cw__net_replicate_init(s);
  return s;
}

static void send_bye(cw_net_session *s);
void cw_net_session_free(cw_net_session *s) {
  if (!s) return;
  send_bye(s);
  if (s->tree && cw_tree_slot(s->tree, "cw.net") == s) cw_tree_set_slot(s->tree, "cw.net", NULL, NULL);
  cw__net_replicate_free(s);
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) peer_reset(&s->peers[i]);
  cw_map_free(&s->authority);
  cw_net_transport_destroy(s->tr);
  cw_free(s);
}

bool cw_net_connect(cw_net_session *s, const char *addr) {
  if (!s) {
    cw_error("cw_net_connect: no session (cw_net_session_new returned NULL: check its transport)");
    return false;
  }
  int l = s->tr->open(s->tr, addr);
  if (l < 0) {
    cw_warn("net: cannot open '%s' on the %s transport", addr, s->tr->name);
    return false;
  }
  return true;
}

uint32_t cw__net_protocol(cw_net_session *s) { return s->protocol; }
bool cw__net_rollback_available(cw_net_session *s) {
  if (s->handlers[CW__NM_RB_INPUT].fn || s->handlers[CW__NM_RB_HASH].fn) return false;
  for (int i = 0; i < 8; i++) if (!s->peer_fns[i].fn) return true;
  return false;
}

double cw_net_now(cw_net_session *s) { return s->now; }
int cw_net_local_player(cw_net_session *s) { return s->local; }
bool cw_net_peer_connected(cw_net_session *s, int p) { return p >= 0 && p < CW_NET_MAX_PEERS && s->peers[p].connected; }
int cw_net_peer_count(cw_net_session *s) {
  int n = 0;
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) n += s->peers[i].connected;
  return n;
}
cw_net_peer_stats cw_net_get_peer_stats(cw_net_session *s, int p) {
  if (p < 0 || p >= CW_NET_MAX_PEERS) return (cw_net_peer_stats){ 0 };
  cw_net_peer_stats st = s->peers[p].st;
  st.rtt = s->peers[p].rtt;
  st.pending_reliable = (uint32_t)s->peers[p].streams[GAME].pending.count;
  st.assembling_bytes = s->peers[p].streams[GAME].incoming.used;
  st.pending_bulk = (uint32_t)s->peers[p].streams[BULK].pending.count;
  st.bulk_assembling_bytes = s->peers[p].streams[BULK].incoming.used;
  return st;
}
void cw_net_on_message(cw_net_session *s, uint8_t type, cw_net_msg_fn fn, void *user) {
  s->handlers[type].fn = fn;
  s->handlers[type].user = user;
}
static void peer_event(cw_net_session *s, int slot, bool connected) {
  for (int i = 0; i < 8; i++)
    if (s->peer_fns[i].fn) s->peer_fns[i].fn(s, slot, connected, s->peer_fns[i].user);
}
void cw_net_on_peer(cw_net_session *s, cw_net_peer_fn fn, void *user) {
  for (int i = 0; i < 8; i++)
    if (s->peer_fns[i].fn == fn && s->peer_fns[i].user == user) return;
  for (int i = 0; i < 8; i++)
    if (!s->peer_fns[i].fn) {
      s->peer_fns[i].fn = fn;
      s->peer_fns[i].user = user;
      return;
    }
  cw_error("cw_net_on_peer: 8 listeners already");
}
void cw_net_off_peer(cw_net_session *s, cw_net_peer_fn fn, void *user) {
  for (int i = 0; i < 8; i++)
    if (s->peer_fns[i].fn == fn && s->peer_fns[i].user == user) s->peer_fns[i].fn = NULL;
}

static void on_transfer(cw_net_session *s, int stream, uint8_t type, cw_net_msg_fn fn, void *user) {
  if (!s || type < CW_NET_MSG_GAME) return;
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) {
    assembly *a = &s->peers[i].streams[stream].incoming;
    if (a->type == type) discard(a);
  }
  s->large[stream][type].fn = fn;
  s->large[stream][type].user = user;
}

void cw_net_on_large(cw_net_session *s, uint8_t type, cw_net_msg_fn fn, void *user) {
  on_transfer(s, GAME, type, fn, user);
}
void cw_net_on_bulk(cw_net_session *s, uint8_t type, cw_net_msg_fn fn, void *user) {
  on_transfer(s, BULK, type, fn, user);
}

/* Reserve sequence space, including holes left by out-of-order ACKs.
 * Never wrap onto a live sequence. Check all recipients before queuing. */
static bool reliable_space(cw_net_session *s, int player, int stream, int count, bool transfer) {
  bool any = false;
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) {
    peer *p = &s->peers[i];
    if (!p->connected || (player != CW_NET_ALL && player != i)) continue;
    reliable_stream *q = &p->streams[stream];
    if (transfer && !p->st.supports_transfers) return false;
    int span = q->pending.count ? (uint16_t)(q->rel_next - q->pending.data[0].rseq) : 0;
    if (span + count > REL_QUEUE) return false;
    any = true;
  }
  return any;
}

static bool enqueue(cw_net_session *s, int player, int stream, uint8_t type, const void *data, int len) {
  bool any = false;
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) {
    if (!s->peers[i].connected || (player != CW_NET_ALL && player != i)) continue;
    peer *p = &s->peers[i];
    uint8_t *copy = cw_alloc((size_t)CW_MAX(len, 1), CW_MEM_CORE);
    if (len) memcpy(copy, data, (size_t)len);
    if (stream >= 0) {
      reliable_stream *q = &p->streams[stream];
      cw_array_push(&q->pending, ((pend_msg){ q->rel_next++, type, len, copy, 0, false }));
    } else cw_array_push(&p->unrel, ((unrel_msg){ type, len, copy }));
    any = true;
  }
  return any;
}

bool cw_net_send(cw_net_session *s, int player, cw_net_channel ch, uint8_t type, const void *data, int len) {
  if (!s || (len && !data)) return false;
  if (len < 0 || len > CW_NET_MAX_MESSAGE) {
    cw_error("cw_net_send: %d bytes is over CW_NET_MAX_MESSAGE (%d): use cw_net_send_large for larger game messages", len, CW_NET_MAX_MESSAGE);
    return false;
  }
  if (ch == CW_NET_RELIABLE && !reliable_space(s, player, GAME, 1, false)) return false;
  return enqueue(s, player, ch == CW_NET_RELIABLE ? GAME : -1, type, data, len);
}

static bool send_transfer(cw_net_session *s, int player, int stream, uint8_t type, const void *data, int len, int start) {
  if (!s || !data || type < CW_NET_MSG_GAME || len <= 0 || len > CW_NET_MAX_LARGE_MESSAGE) return false;
  int count = (len - start + FRAGMENT_BYTES - 1) / FRAGMENT_BYTES;
  if (!reliable_space(s, player, stream, count, true)) return false;
  /* No callbacks or peer changes between the reservation and the last
   * enqueue. Fragments are consecutive on the ordered channel. */
  uint8_t buf[CW_NET_MAX_MESSAGE];
  for (int offset = start; offset < len; offset += FRAGMENT_BYTES) {
    cw__wbuf w = { buf, 0, sizeof buf, false };
    cw__w_u8(&w, type);
    cw__w_u32(&w, (uint32_t)len);
    cw__w_u32(&w, (uint32_t)offset);
    cw__w_bytes(&w, (const uint8_t *)data + offset, CW_MIN(len - offset, FRAGMENT_BYTES));
    enqueue(s, player, stream, CW__NM_FRAGMENT, buf, w.len);
  }
  return true;
}

bool cw_net_send_large(cw_net_session *s, int player, uint8_t type, const void *data, int len) {
  return send_transfer(s, player, GAME, type, data, len, 0);
}
bool cw_net_send_bulk(cw_net_session *s, int player, uint8_t type, const void *data, int len) {
  return send_transfer(s, player, BULK, type, data, len, 0);
}

/* A game opts into a resume by registering a request message. Fragment
 * headers stay unchanged. The application decides who may request an asset. */
struct cw_net_checkpoint {
  uint32_t protocol, total, used;
  uint8_t type, stream;
  uint8_t prefix[];
};

cw_net_checkpoint *cw_net_transfer_save(cw_net_session *s, int from, bool bulk, uint8_t type) {
  if (!s || from < 0 || from >= CW_NET_MAX_PEERS || type < CW_NET_MSG_GAME) return NULL;
  int stream = bulk ? BULK : GAME;
  const assembly *a = &s->peers[from].streams[stream].incoming;
  if (!s->peers[from].connected && s->leaving && s->leaving_slot == from) a = &s->leaving[stream];
  if (a->type != type || !a->used || a->used >= a->total) return NULL;
  cw_net_checkpoint *c = cw_alloc(sizeof *c + a->used, CW_MEM_CORE);
  c->protocol = s->protocol;
  c->type = type;
  c->stream = (uint8_t)stream;
  c->total = a->total;
  c->used = a->used;
  memcpy(c->prefix, a->data, a->used);
  return c;
}

void cw_net_checkpoint_free(cw_net_checkpoint *checkpoint) { cw_free(checkpoint); }

#define RESUME_BYTES 18 /* game type, stream, total, offset, prefix hash */

bool cw_net_transfer_request(cw_net_session *s, int from, uint8_t request_type, const cw_net_checkpoint *c) {
  if (!s || !c || request_type < CW_NET_MSG_GAME || !cw_net_peer_connected(s, from) ||
      c->protocol != s->protocol || !s->peers[from].st.supports_transfers || !s->large[c->stream][c->type].fn)
    return false;
  assembly *a = &s->peers[from].streams[c->stream].incoming;
  if (a->data) return false;
  uint8_t buf[RESUME_BYTES];
  cw__wbuf w = { buf, 0, sizeof buf, false };
  cw__w_u8(&w, c->type);
  cw__w_u8(&w, c->stream);
  cw__w_u32(&w, c->total);
  cw__w_u32(&w, c->used);
  cw__w_u64(&w, cw_hash_bytes(c->prefix, c->used, 0));
  if (!cw_net_send(s, from, CW_NET_RELIABLE, request_type, buf, w.len)) return false;
  *a = (assembly){ cw_alloc(c->total, CW_MEM_CORE), c->total, c->used, c->type, true };
  memcpy(a->data, c->prefix, c->used);
  return true;
}

bool cw_net_transfer_resume(cw_net_session *s, int player, bool bulk, uint8_t type, const void *data, int len,
                            const uint8_t *request, int request_len) {
  if (!s || !data || !request || request_len != RESUME_BYTES || len <= 0 || len > CW_NET_MAX_LARGE_MESSAGE ||
      type < CW_NET_MSG_GAME || !cw_net_peer_connected(s, player)) return false;
  int stream = bulk ? BULK : GAME;
  cw__rbuf r = { request, request_len, 0, false };
  if (cw__r_u8(&r) != type || cw__r_u8(&r) != stream || cw__r_u32(&r) != (uint32_t)len) return false;
  uint32_t offset = cw__r_u32(&r);
  if (!offset || offset >= (uint32_t)len || offset % FRAGMENT_BYTES ||
      cw__r_u64(&r) != cw_hash_bytes(data, offset, 0)) return false;
  return send_transfer(s, player, stream, type, data, len, (int)offset);
}

/* ── packets out ─────────────────────────────────────────────────────── */

static void write_header(cw__wbuf *w, cw_net_session *s, peer *p, uint16_t seq, int flags) {
  cw__w_u8(w, MAGIC);
  cw__w_u8(w, (uint8_t)s->local);
  cw__w_u8(w, (uint8_t)flags);
  cw__w_u8(w, CAP_TRANSFERS);
  cw__w_u16(w, seq);
  cw__w_u16(w, p ? p->recv_max : 0);
  cw__w_u32(w, p && p->any_recv ? p->recv_bits : 0);
}
static void write_hello(cw__wbuf *w, cw_net_session *s) {
  cw__w_u8(w, CW__NM_HELLO);
  cw__w_u8(w, CW_NET_UNRELIABLE);
  cw__w_u16(w, 5);
  cw__w_u32(w, s->protocol);
  cw__w_u8(w, (uint8_t)s->local);
}

/* a HELLO-only packet to a link no slot is bound to yet */
static void send_link_hello(cw_net_session *s, int link) {
  cw__wbuf w = { s->pkt, 0, sizeof s->pkt, false };
  write_header(&w, s, NULL, 0, 2); /* unsequenced */
  write_hello(&w, s);
  s->tr->send(s->tr, link, w.p, w.len);
  s->links[link].last_hello = s->now;
}

static void refill_bulk(peer *p, double now) {
  if (!p->st.bulk_rate || now <= p->bulk_time) return;
  double credit = p->bulk_credit + (now - p->bulk_time) * p->st.bulk_rate;
  p->bulk_credit = CW_MIN(credit, p->st.bulk_burst);
  p->bulk_time = now;
}

bool cw_net_set_bulk_rate(cw_net_session *s, int player, uint32_t bytes_per_second, uint32_t burst_bytes) {
  if (!s || !cw_net_peer_connected(s, player)) return false;
  if (bytes_per_second ? burst_bytes < CW_NET_MAX_PACKET : burst_bytes != 0) return false;
  peer *p = &s->peers[player];
  refill_bulk(p, s->now);
  if (!p->st.bulk_rate || p->bulk_credit > burst_bytes) p->bulk_credit = burst_bytes;
  p->bulk_time = s->now;
  p->st.bulk_rate = bytes_per_second;
  p->st.bulk_burst = burst_bytes;
  return true;
}

static bool flush_peer(cw_net_session *s, int slot, bool force) {
  peer *p = &s->peers[slot];
  double rto = CW_MAX(0.05, p->rtt * 1.25 + 0.02);
  /* Packet ACKs are unconditional. Never send a sequence the receiver
   * might have to discard because an older message is still missing.
   * The queue stays in sequence order even when ACKs leave holes. */
  int ready[STREAMS] = { 0 };
  bool due[STREAMS] = { false };
  for (int k = 0; k < STREAMS; k++) {
    reliable_stream *q = &p->streams[k];
    for (int i = 0; i < q->pending.count; i++) {
      pend_msg *m = &q->pending.data[i];
      if ((uint16_t)(m->rseq - q->pending.data[0].rseq) >= REL_WINDOW) break;
      ready[k]++;
      if (!m->sent || s->now - m->last_sent >= rto) due[k] = true;
    }
  }
  /* Reserve space for a whole packet before changing sequence or retry
   * state. If bulk has to wait, keep the ordinary ACK timer running. */
  refill_bulk(p, s->now);
  if (p->st.bulk_rate && p->bulk_credit < CW_NET_MAX_PACKET) due[BULK] = false;
  due[GAME] |= force || p->unrel.count || !p->they_know_us;
  if (!due[GAME] && !due[BULK]) {
    if (s->now - p->last_sent < (p->ack_owed ? ACK_DELAY : KEEPALIVE)) return false;
    due[GAME] = true;
  }

  /* Keep packet ACKs unambiguous: a packet carries only one sequence
   * space. Give gameplay first use, but reserve the last slot for bulk
   * when both queues are continuously busy. */
  int bulk_packets = 0;
  for (int round = 0; round < 16 && (due[GAME] || due[BULK]); round++) {
    int stream = due[BULK] && (!due[GAME] || round == 15) ? BULK : GAME;
    reliable_stream *q = &p->streams[stream];
    uint16_t seq = p->send_seq++;
    pkt_rec *rec = &p->ring[seq % PKT_RING];
    if (rec->used && !rec->acked) p->st.packets_lost++;
    *rec = (pkt_rec){ .used = true, .stream = stream, .seq = seq, .time = s->now };
    cw__wbuf w = { s->pkt, 0, sizeof s->pkt, false };
    write_header(&w, s, p, seq, 1);
    if (!p->they_know_us) write_hello(&w, s);
    bool more = false;
    /* reliable first (oldest first), then unreliable */
    for (int i = 0; i < ready[stream]; i++) {
      pend_msg *m = &q->pending.data[i];
      if (m->sent && s->now - m->last_sent < rto) continue;
      if (rec->nrel == (int)CW_ARRAY_LEN(rec->rseqs) || w.len + 6 + m->len > w.cap) { more = true; continue; }
      cw__w_u8(&w, m->type);
      cw__w_u8(&w, stream == BULK ? BULK_CHANNEL : CW_NET_RELIABLE);
      cw__w_u16(&w, (uint16_t)m->len);
      cw__w_u16(&w, m->rseq);
      cw__w_bytes(&w, m->data, m->len);
      if (m->sent) p->st.resends++;
      m->sent = true;
      m->last_sent = s->now;
      rec->rseqs[rec->nrel++] = m->rseq;
    }
    int kept = 0;
    for (int i = 0; i < p->unrel.count; i++) {
      unrel_msg *m = &p->unrel.data[i];
      if (w.len + 4 + m->len > w.cap) {
        p->unrel.data[kept++] = *m;
        more = true;
        continue;
      }
      cw__w_u8(&w, m->type);
      cw__w_u8(&w, CW_NET_UNRELIABLE);
      cw__w_u16(&w, (uint16_t)m->len);
      cw__w_bytes(&w, m->data, m->len);
      cw_free(m->data);
    }
    p->unrel.count = kept;
    s->tr->send(s->tr, p->link, w.p, w.len);
    p->st.packets_sent++;
    p->st.bytes_sent += (uint32_t)w.len;
    p->last_sent = s->now;
    p->ack_owed = false;
    due[stream] = more;
    if (stream == BULK) {
      p->st.bulk_bytes_sent += (uint64_t)w.len;
      if (p->st.bulk_rate) {
        p->bulk_credit -= w.len;
        if (p->bulk_credit < CW_NET_MAX_PACKET) due[BULK] = false;
      }
      if (++bulk_packets == BULK_PACKETS) due[BULK] = false;
    }
  }
  return true;
}

void cw_net_flush(cw_net_session *s) {
  for (int i = 0; i < CW_NET_MAX_PEERS; i++)
    if (s->peers[i].connected) flush_peer(s, i, false);
}

static void send_bye(cw_net_session *s) {
  for (int i = 0; i < CW_NET_MAX_PEERS; i++) {
    peer *p = &s->peers[i];
    if (!p->connected) continue;
    cw__wbuf w = { s->pkt, 0, sizeof s->pkt, false };
    write_header(&w, s, p, p->send_seq++, 1);
    cw__w_u8(&w, CW__NM_BYE);
    cw__w_u8(&w, CW_NET_UNRELIABLE);
    cw__w_u16(&w, 0);
    s->tr->send(s->tr, p->link, w.p, w.len);
  }
}

/* ── packets in ──────────────────────────────────────────────────────── */

static void peer_disconnect(cw_net_session *s, int slot, const char *why) {
  peer *p = &s->peers[slot];
  if (!p->connected) return;
  cw_info("net: player %d left (%s)", slot, why);
  if (p->link >= 0 && p->link < MAX_LINKS) s->links[p->link].slot = -1;
  /* Keep the public disconnected state during callbacks. Retain only
   * the contiguous prefixes until the last listener has returned. */
  assembly leaving[STREAMS];
  for (int k = 0; k < STREAMS; k++) {
    leaving[k] = p->streams[k].incoming;
    p->streams[k].incoming = (assembly){ 0 };
  }
  peer_reset(p);
  cw__net_replicate_peer_left(s, slot);
  const assembly *previous = s->leaving;
  int previous_slot = s->leaving_slot;
  s->leaving = leaving;
  s->leaving_slot = slot;
  peer_event(s, slot, false);
  s->leaving = previous;
  s->leaving_slot = previous_slot;
  for (int k = 0; k < STREAMS; k++) discard(&leaving[k]);
}

static void deliver(cw_net_session *s, int from, uint8_t type, const uint8_t *data, int len) {
  if (type == CW__NM_BYE) {
    peer_disconnect(s, from, "goodbye");
    return;
  }
  if (s->handlers[type].fn) s->handlers[type].fn(s, from, data, len, s->handlers[type].user);
}

/* Only ordered deliveries can enter here. One buffer per sender per stream
 * suffices, including when transfers overlap in the transport. */
static void ordered(cw_net_session *s, int from, int stream, uint8_t type, const uint8_t *data, int len) {
  peer *p = &s->peers[from];
  assembly *a = &p->streams[stream].incoming;
  if (type != CW__NM_FRAGMENT) {
    if (a->data && !a->awaiting_resume) discard(a);
    deliver(s, from, type, data, len);
    return;
  }
  cw__rbuf r = { data, len, 0, false };
  uint8_t game = cw__r_u8(&r);
  uint32_t total = cw__r_u32(&r), offset = cw__r_u32(&r);
  if (r.bad || game < CW_NET_MSG_GAME || !s->large[stream][game].fn ||
      total > CW_NET_MAX_LARGE_MESSAGE || offset >= total ||
      (uint32_t)(len - r.pos) != CW_MIN(total - offset, (uint32_t)FRAGMENT_BYTES)) {
    discard(a);
    return;
  }
  if (!offset) {
    discard(a);
    *a = (assembly){ cw_alloc(total, CW_MEM_CORE), total, 0, game, false };
  }
  if (a->type != game || a->total != total || a->used != offset) {
    discard(a);
    return;
  }
  a->awaiting_resume = false;
  memcpy(a->data + offset, data + r.pos, (size_t)(len - r.pos));
  a->used += (uint32_t)(len - r.pos);
  if (a->used == total) {
    uint8_t *complete = a->data;
    *a = (assembly){ 0 }; /* the handler can unregister itself */
    if (stream == BULK) p->st.bulk_delivered++;
    else p->st.large_delivered++;
    s->large[stream][game].fn(s, from, complete, (int)total, s->large[stream][game].user);
    cw_free(complete);
  }
}

static void bind_peer(cw_net_session *s, int link, int slot, uint8_t capabilities) {
  peer *p = &s->peers[slot];
  peer_reset(p);
  p->st.supports_transfers = (capabilities & CAP_TRANSFERS) != 0;
  p->connected = true;
  p->link = link;
  p->last_recv = s->now;
  p->last_sent = s->now - KEEPALIVE; /* answer at once */
  s->links[link].slot = slot;
  cw_info("net: player %d joined over %s (link %d)", slot, s->tr->name, link);
  peer_event(s, slot, true);
  cw__net_replicate_peer_joined(s, slot);
}

static void acks_in(cw_net_session *s, peer *p, uint16_t ack, uint32_t bits) {
  /* All newly acknowledged messages fit in the current send window.
   * Compact once per packet even if it acknowledges a whole burst. */
  bool received[STREAMS][REL_WINDOW] = { { false } };
  bool changed[STREAMS] = { false };
  for (int k = 0; k <= 32; k++) {
    if (k > 0 && !(bits & (1u << (k - 1)))) continue;
    uint16_t seq = (uint16_t)(ack - k);
    pkt_rec *rec = &p->ring[seq % PKT_RING];
    if (!rec->used || rec->acked || rec->seq != seq) continue;
    rec->acked = true;
    double sample = s->now - rec->time;
    if (!p->rtt_init) {
      p->rtt = sample;
      p->rtt_init = true;
    } else p->rtt += (sample - p->rtt) * 0.1;
    int kstream = rec->stream;
    reliable_stream *q = &p->streams[kstream];
    if (!q->pending.count) continue;
    for (int r = 0; r < rec->nrel; r++) {
      uint16_t offset = (uint16_t)(rec->rseqs[r] - q->pending.data[0].rseq);
      if (offset < REL_WINDOW) received[kstream][offset] = changed[kstream] = true;
    }
  }
  for (int k = 0; k < STREAMS; k++) {
    if (!changed[k]) continue;
    reliable_stream *q = &p->streams[k];
    uint16_t first = q->pending.data[0].rseq;
    int kept = 0;
    for (int i = 0; i < q->pending.count; i++) {
      pend_msg *m = &q->pending.data[i];
      uint16_t offset = (uint16_t)(m->rseq - first);
      if (offset < REL_WINDOW && received[k][offset]) cw_free(m->data);
      else q->pending.data[kept++] = *m;
    }
    q->pending.count = kept;
  }
}

/* true when the packet is new (its messages are to be delivered) */
static bool note_received(peer *p, uint16_t seq) {
  if (!p->any_recv) {
    p->any_recv = true;
    p->recv_max = seq;
    p->recv_bits = 0;
    return true;
  }
  if (seq == p->recv_max) return false;
  if (seq_newer(seq, p->recv_max)) {
    int d = (uint16_t)(seq - p->recv_max);
    p->recv_bits = d >= 32 ? 0 : (p->recv_bits << d);
    if (d <= 32) p->recv_bits |= 1u << (d - 1);
    p->recv_max = seq;
    return true;
  }
  int d = (uint16_t)(p->recv_max - seq);
  if (d > 32) return false; /* too old to tell: treat as seen */
  uint32_t bit = 1u << (d - 1);
  if (p->recv_bits & bit) return false;
  p->recv_bits |= bit;
  return true;
}

static void packet_in(cw_net_session *s, int link, const uint8_t *data, int len) {
  if (link < 0 || link >= MAX_LINKS) return;
  cw__rbuf r = { data, len, 0, false };
  if (len < HDR || cw__r_u8(&r) != MAGIC) return;
  int from = cw__r_u8(&r);
  uint8_t flags = cw__r_u8(&r);
  uint8_t capabilities = cw__r_u8(&r);
  uint16_t seq = cw__r_u16(&r), ack = cw__r_u16(&r);
  uint32_t bits = cw__r_u32(&r);
  if (from >= CW_NET_MAX_PEERS || s->local < 0) return;
  link_rec *lr = &s->links[link];
  lr->open = true;
  peer *p = lr->slot == from ? &s->peers[from] : NULL;
  if (!p) {
    /* unbound link: only a HELLO binds it */
    int pos = r.pos;
    while (r.pos + 4 <= len) {
      uint8_t type = cw__r_u8(&r), ch = cw__r_u8(&r);
      uint16_t ml = cw__r_u16(&r);
      if (ch == CW_NET_RELIABLE || ch == BULK_CHANNEL) cw__r_u16(&r);
      if (r.bad || r.pos + ml > len) break;
      if (type == CW__NM_HELLO && ml >= 5) {
        cw__rbuf h = { data + r.pos, ml, 0, false };
        uint32_t proto = cw__r_u32(&h);
        int slot = cw__r_u8(&h);
        if (proto != s->protocol || slot != from || slot == s->local || (s->peers[slot].connected && s->peers[slot].link != link)) {
          if (!lr->refused_logged)
            cw_warn("net: refused link %d: protocol %08x (ours %08x), slot %d (ours %d)%s", link, proto, s->protocol, slot,
                    s->local, s->peers[slot].connected ? ", slot taken" : "");
          lr->refused_logged = true;
          return;
        }
        bind_peer(s, link, slot, capabilities);
        p = &s->peers[slot];
        break;
      }
      r.pos += ml;
    }
    if (!p) return;
    r.pos = pos;
  }
  p->last_recv = s->now;
  if (flags & 2) return; /* a link HELLO: not part of the sequence */
  p->st.packets_received++;
  p->st.bytes_received += (uint32_t)len;
  if (flags & 1) p->they_know_us = true;
  acks_in(s, p, ack, bits);
  if (!note_received(p, seq)) return; /* a duplicate: acks only */
  p->ack_owed = true;
  while (r.pos + 4 <= len && p->connected) {
    uint8_t type = cw__r_u8(&r), ch = cw__r_u8(&r);
    uint16_t ml = cw__r_u16(&r);
    if (ch > BULK_CHANNEL) break;
    uint16_t rseq = ch != CW_NET_UNRELIABLE ? cw__r_u16(&r) : 0;
    if (r.bad || r.pos + ml > len) break;
    const uint8_t *payload = data + r.pos;
    r.pos += ml;
    if (type == CW__NM_HELLO) continue;
    if (ch == CW_NET_UNRELIABLE) {
      if (type != CW__NM_FRAGMENT) deliver(s, from, type, payload, ml);
      continue;
    }
    int stream = ch == BULK_CHANNEL ? BULK : GAME;
    if (stream == BULK && type != CW__NM_FRAGMENT) continue;
    reliable_stream *q = &p->streams[stream];
    int ahead = (uint16_t)(rseq - q->rel_expect);
    if (ahead >= REL_WINDOW) continue; /* already delivered (or absurdly far ahead) */
    if (ahead > 0) {
      rel_slot *b = &q->inbox[rseq % REL_WINDOW];
      if (!b->has) {
        b->has = true;
        b->type = type;
        b->len = ml;
        b->data = cw_alloc((size_t)CW_MAX(ml, 1), CW_MEM_CORE);
        memcpy(b->data, payload, ml);
      }
      continue;
    }
    q->rel_expect++;
    ordered(s, from, stream, type, payload, ml);
    while (p->connected) {
      rel_slot *b = &q->inbox[q->rel_expect % REL_WINDOW];
      if (!b->has) break;
      uint8_t *d = b->data;
      uint8_t t = b->type;
      int l = b->len;
      *b = (rel_slot){ 0 };
      q->rel_expect++;
      ordered(s, from, stream, t, d, l);
      cw_free(d);
    }
  }
}

void cw_net_poll(cw_net_session *s, double now) {
  if (now > s->now) s->now = now;
  if (s->local < 0 && s->tr->assigned_slot) {
    int a = s->tr->assigned_slot(s->tr);
    if (a >= 0 && a < CW_NET_MAX_PEERS) {
      s->local = a;
      cw_info("net: the %s assigned us player %d", s->tr->name, a);
    }
  }
  cw_net_event e;
  while (s->tr->poll(s->tr, s->now, &e)) {
    if (e.link < 0 || e.link >= MAX_LINKS) continue;
    link_rec *lr = &s->links[e.link];
    if (e.type == CW_NET_EV_CONNECT) {
      lr->open = true;
      lr->last_hello = -1;
    } else if (e.type == CW_NET_EV_DISCONNECT) {
      lr->open = false;
      if (lr->slot >= 0) peer_disconnect(s, lr->slot, "transport closed");
      lr->slot = -1;
    } else packet_in(s, e.link, e.data, e.len);
  }
  for (int i = 0; i < CW_NET_MAX_PEERS; i++)
    if (s->peers[i].connected && s->now - s->peers[i].last_recv > s->timeout) peer_disconnect(s, i, "timed out");
  if (s->local >= 0)
    for (int l = 0; l < MAX_LINKS; l++)
      if (s->links[l].open && s->links[l].slot < 0 && s->now - s->links[l].last_hello >= KEEPALIVE) send_link_hello(s, l);
  cw__net_replicate_poll(s);
  cw_net_flush(s);
}

/* ── the scene side's view ───────────────────────────────────────────── */

static void free_nothing(void *p) { (void)p; }
void cw_net_attach(cw_net_session *s, cw_tree *t, cw_node root) {
  cw_net_register_types();
  s->tree = t;
  s->root = cw_node_valid(root) ? root : cw_tree_root(t);
  cw_tree_set_slot(t, "cw.net", s, free_nothing);
}
cw_net_session *cw_net_session_of(cw_tree *t) { return t ? cw_tree_slot(t, "cw.net") : NULL; }
cw_node cw__net_root(cw_net_session *s) { return s->tree && cw_node_valid(s->root) ? s->root : (cw_node){ 0 }; }
cw_tree *cw__net_tree(cw_net_session *s) { return s->tree; }
void *cw__net_replicate_state(cw_net_session *s) { return s->repl; }
void cw__net_set_replicate_state(cw_net_session *s, void *st) { s->repl = st; }
int cw__net_authority_get(cw_net_session *s, uint64_t uid, bool *found) {
  uint64_t v;
  *found = cw_map_get(&s->authority, uid, &v);
  return *found ? (int)v - 1 : 0;
}
void cw__net_authority_set(cw_net_session *s, uint64_t uid, int player) { cw_map_set(&s->authority, uid, (uint64_t)(player + 1)); }
