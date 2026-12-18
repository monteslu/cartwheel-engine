/* Transports that need no OS: the in-process loopback hub and the
 * deterministic network simulator. */
#include <stdio.h>
#include <stdlib.h>

#include "net_internal.h"
#include "cartwheel/core.h"

void cw_net_transport_destroy(cw_net_transport *t) {
  if (t && t->destroy) t->destroy(t);
}

/* ── an event queue with owned payloads (shared by the transports) ───── */
typedef struct evq_item {
  cw_net_event_type type;
  int link, len;
  uint8_t *data;
} evq_item;
typedef struct evq {
  CW_ARRAY(evq_item) items;
  int head;
  uint8_t *last; /* payload handed out by the previous pop (freed on the next) */
} evq;
static void evq_push(evq *q, cw_net_event_type type, int link, const void *data, int len) {
  evq_item it = { type, link, len, NULL };
  if (len > 0) {
    it.data = cw_alloc((size_t)len, CW_MEM_CORE);
    memcpy(it.data, data, (size_t)len);
  }
  cw_array_push(&q->items, it);
}
static bool evq_pop(evq *q, cw_net_event *out) {
  cw_free(q->last);
  q->last = NULL;
  if (q->head >= q->items.count) {
    q->items.count = q->head = 0;
    return false;
  }
  evq_item it = q->items.data[q->head++];
  q->last = it.data;
  *out = (cw_net_event){ it.type, it.link, it.data, it.len };
  return true;
}
static void evq_free(evq *q) {
  for (int i = q->head; i < q->items.count; i++) cw_free(q->items.data[i].data);
  cw_free(q->last);
  cw_array_free(&q->items);
}

/* ── loopback ─────────────────────────────────────────────────────────── */
typedef struct loop_ep loop_ep;
struct cw_net_loopback {
  CW_ARRAY(loop_ep *) eps;
};
typedef struct loop_link {
  loop_ep *to;
  int remote_link; /* the link id on the other side */
  bool open;
} loop_link;
struct loop_ep {
  cw_net_transport t;
  cw_net_loopback *hub;
  const char *name;
  CW_ARRAY(loop_link) links;
  evq q;
};

cw_net_loopback *cw_net_loopback_new(void) { return cw_calloc(1, sizeof(cw_net_loopback), CW_MEM_CORE); }
void cw_net_loopback_free(cw_net_loopback *hub) {
  if (!hub) return;
  CW_ASSERT(hub->eps.count == 0, "destroy every loopback endpoint before its hub");
  cw_array_free(&hub->eps);
  cw_free(hub);
}

static int loop_open(cw_net_transport *t, const char *addr) {
  loop_ep *e = (loop_ep *)t;
  const char *name = !strncmp(addr, "loop:", 5) ? addr + 5 : addr;
  loop_ep *to = NULL;
  for (int i = 0; i < e->hub->eps.count; i++)
    if (!strcmp(e->hub->eps.data[i]->name, name)) to = e->hub->eps.data[i];
  if (!to || to == e) return -1;
  int a = e->links.count, b = to->links.count;
  cw_array_push(&e->links, ((loop_link){ to, b, true }));
  cw_array_push(&to->links, ((loop_link){ e, a, true }));
  evq_push(&e->q, CW_NET_EV_CONNECT, a, NULL, 0);
  evq_push(&to->q, CW_NET_EV_CONNECT, b, NULL, 0);
  return a;
}
static bool loop_send(cw_net_transport *t, int link, const void *data, int len) {
  loop_ep *e = (loop_ep *)t;
  if (link < 0 || link >= e->links.count || !e->links.data[link].open) return false;
  loop_link *l = &e->links.data[link];
  evq_push(&l->to->q, CW_NET_EV_MESSAGE, l->remote_link, data, len);
  return true;
}
static bool loop_poll(cw_net_transport *t, double now, cw_net_event *out) {
  (void)now;
  return evq_pop(&((loop_ep *)t)->q, out);
}
static void loop_close(cw_net_transport *t, int link) {
  loop_ep *e = (loop_ep *)t;
  if (link < 0 || link >= e->links.count || !e->links.data[link].open) return;
  loop_link *l = &e->links.data[link];
  l->open = false;
  if (l->to) {
    l->to->links.data[l->remote_link].open = false;
    evq_push(&l->to->q, CW_NET_EV_DISCONNECT, l->remote_link, NULL, 0);
  }
}
static void loop_destroy(cw_net_transport *t) {
  loop_ep *e = (loop_ep *)t;
  for (int i = 0; i < e->links.count; i++) loop_close(t, i);
  /* forget us on every other endpoint's links */
  for (int i = 0; i < e->hub->eps.count; i++) {
    loop_ep *o = e->hub->eps.data[i];
    for (int k = 0; k < o->links.count; k++)
      if (o->links.data[k].to == e) o->links.data[k].to = NULL;
  }
  for (int i = 0; i < e->hub->eps.count; i++)
    if (e->hub->eps.data[i] == e) {
      for (int k = i; k + 1 < e->hub->eps.count; k++) e->hub->eps.data[k] = e->hub->eps.data[k + 1];
      e->hub->eps.count--;
      break;
    }
  cw_array_free(&e->links);
  evq_free(&e->q);
  cw_free(e);
}

cw_net_transport *cw_net_loopback_endpoint(cw_net_loopback *hub, const char *name) {
  loop_ep *e = cw_calloc(1, sizeof *e, CW_MEM_CORE);
  e->t = (cw_net_transport){ .name = "loopback", .props = CW_NET_TRANSPORT_RELIABLE | CW_NET_TRANSPORT_ORDERED,
                             .open = loop_open, .send = loop_send, .poll = loop_poll, .close = loop_close,
                             .destroy = loop_destroy };
  e->hub = hub;
  e->name = cw_intern(name);
  cw_array_push(&hub->eps, e);
  return &e->t;
}

/* ── the network simulator ─────────────────────────────────────────── */
typedef struct sim_pkt {
  double at;
  uint64_t order; /* ties leave in send order */
  int link, len;
  uint8_t *data;
} sim_pkt;
/* One FIFO transmitter shared by all links. Keep its reservations separate
 * from the arrival heap: propagation delay never occupies the upload queue. */
typedef struct sim_tx {
  double finish;
  int len;
} sim_tx;
typedef struct sim_t {
  cw_net_transport t;
  cw_net_transport *base;
  cw_net_sim_desc d;
  cw_rng rng;
  double now;
  uint64_t order;
  CW_ARRAY(sim_pkt) q;
  CW_ARRAY(sim_tx) tx;
  int head;
  cw_net_sim_stats stats;
} sim_t;

static void sim_drain(sim_t *s) {
  while (s->head < s->tx.count && s->tx.data[s->head].finish <= s->now)
    s->stats.queued_bytes -= (uint64_t)s->tx.data[s->head++].len;
  if (s->head && s->head >= s->tx.count - s->head) {
    s->tx.count -= s->head;
    memmove(s->tx.data, s->tx.data + s->head, (size_t)s->tx.count * sizeof(sim_tx));
    s->head = 0;
  }
}

static bool sim_earlier(const sim_pkt *a, const sim_pkt *b) {
  return a->at < b->at || (a->at == b->at && a->order < b->order);
}

static void sim_enqueue(sim_t *s, int link, const void *data, int len, bool lost) {
  double delay = s->d.latency;
  if (!lost && s->d.jitter > 0) delay += s->d.jitter * (double)cw_rng_float(&s->rng);
  double finish = s->tx.count ? s->tx.data[s->tx.count-1].finish : s->now;
  if (s->d.bytes_per_second) finish += (double)len / s->d.bytes_per_second;
  if (finish > s->now) {
    uint64_t bytes = s->stats.queued_bytes + (uint64_t)len;
    if (s->d.queue_bytes && bytes > s->d.queue_bytes) {
      s->stats.congested++;
      s->stats.dropped++;
      return;
    }
    sim_tx tx = { finish, len };
    cw_array_push(&s->tx, tx);
    s->stats.queued_bytes = bytes;
    if (bytes > s->stats.peak_queued_bytes) s->stats.peak_queued_bytes = bytes;
  }
  if (lost) {
    s->stats.dropped++;
    return;
  }
  sim_pkt p = { finish + delay, s->order++, link, len, cw_alloc((size_t)CW_MAX(len, 1), CW_MEM_CORE) };
  if (len) memcpy(p.data, data, (size_t)len);
  cw_array_push(&s->q, p);
  int i = s->q.count - 1;
  while (i && sim_earlier(&p, &s->q.data[(i-1)/2])) {
    s->q.data[i] = s->q.data[(i-1)/2];
    i = (i-1)/2;
  }
  s->q.data[i] = p;
}
static int sim_open(cw_net_transport *t, const char *addr) { return ((sim_t *)t)->base->open(((sim_t *)t)->base, addr); }
static bool sim_send(cw_net_transport *t, int link, const void *data, int len) {
  sim_t *s = (sim_t *)t;
  if (len < 0 || (len && !data)) return false;
  s->stats.sent++;
  float lr = cw_rng_float(&s->rng), dr = cw_rng_float(&s->rng);
  bool lost = lr < s->d.loss;
  sim_enqueue(s, link, data, len, lost);
  if (!lost && dr < s->d.dup) {
    s->stats.duplicated++;
    sim_enqueue(s, link, data, len, false);
  }
  return true;
}
static void sim_release(sim_t *s) {
  sim_drain(s);
  while (s->q.count && s->q.data[0].at <= s->now) {
    sim_pkt p = s->q.data[0], tail = s->q.data[--s->q.count];
    int i = 0;
    while (i < s->q.count / 2) {
      int child = 2*i + 1;
      if (child+1 < s->q.count && sim_earlier(&s->q.data[child+1], &s->q.data[child])) child++;
      if (!sim_earlier(&s->q.data[child], &tail)) break;
      s->q.data[i] = s->q.data[child];
      i = child;
    }
    if (s->q.count) s->q.data[i] = tail;
    s->base->send(s->base, p.link, p.data, p.len);
    s->stats.delivered++;
    cw_free(p.data);
  }
}
static bool sim_poll(cw_net_transport *t, double now, cw_net_event *out) {
  sim_t *s = (sim_t *)t;
  if (now > s->now) s->now = now;
  sim_release(s);
  return s->base->poll(s->base, now, out);
}
static void sim_close(cw_net_transport *t, int link) { ((sim_t *)t)->base->close(((sim_t *)t)->base, link); }
static int sim_slot(cw_net_transport *t) {
  sim_t *s = (sim_t *)t;
  return s->base->assigned_slot ? s->base->assigned_slot(s->base) : -1;
}
static void sim_destroy(cw_net_transport *t) {
  sim_t *s = (sim_t *)t;
  for (int i = 0; i < s->q.count; i++) cw_free(s->q.data[i].data);
  cw_array_free(&s->q);
  cw_array_free(&s->tx);
  cw_net_transport_destroy(s->base);
  cw_free(s);
}

cw_net_transport *cw_net_sim_new(cw_net_transport *base, const cw_net_sim_desc *desc) {
  if (!base) return NULL;
  sim_t *s = cw_calloc(1, sizeof *s, CW_MEM_CORE);
  s->t = (cw_net_transport){ .name = "netsim", .props = 0, .open = sim_open, .send = sim_send, .poll = sim_poll,
                             .close = sim_close, .destroy = sim_destroy, .assigned_slot = sim_slot };
  s->base = base;
  s->d = *desc;
  cw_rng_seed(&s->rng, desc->seed);
  return &s->t;
}
cw_net_sim_stats cw_net_sim_get_stats(cw_net_transport *sim) {
  return sim && sim->destroy == sim_destroy ? ((sim_t *)sim)->stats : (cw_net_sim_stats){ 0 };
}
void cw_net_sim_set(cw_net_transport *sim, const cw_net_sim_desc *desc) {
  if (sim && sim->destroy == sim_destroy) {
    uint64_t seed = ((sim_t *)sim)->d.seed;
    ((sim_t *)sim)->d = *desc;
    ((sim_t *)sim)->d.seed = seed;
  }
}

/* ── the room relay client ────────────────────────────────────────────
 * Server -> client: [0xFF 'W' slot count] welcome (our slot), [0xFF 'J' slot]
 * a member joined, [0xFF 'L' slot] a member left, [src_slot payload...] data.
 * Client -> server: [dst_slot payload...] (dst 0xFE = every member). */
typedef struct relay_t {
  cw_net_transport t;
  cw_net_transport *base;
  int base_link;
  int slot;
  bool member[256];
  cw_net_lobby lobby;
  cw_net_match_ticket ticket;
  bool have_ticket, resume_requested, challenged;
  evq q;
  uint8_t buf[CW_NET_MAX_PACKET + 1];
} relay_t;

static int relay_open(cw_net_transport *t, const char *addr) {
  relay_t *r = (relay_t *)t;
  if (r->base_link >= 0) return -1; /* one relay per transport */
  r->challenged = false;
  r->base_link = r->base->open(r->base, addr);
  return r->base_link >= 0 ? 0x7fff : -1; /* the members appear as their own links */
}
static bool relay_send(cw_net_transport *t, int link, const void *data, int len) {
  relay_t *r = (relay_t *)t;
  if (r->base_link < 0 || link < 0 || link > 0xfd || !data || len < 1 || len > CW_NET_MAX_PACKET || !r->member[link]) return false;
  r->buf[0] = (uint8_t)link;
  memcpy(r->buf + 1, data, (size_t)len);
  return r->base->send(r->base, r->base_link, r->buf, len + 1);
}
static bool relay_poll(cw_net_transport *t, double now, cw_net_event *out) {
  relay_t *r = (relay_t *)t;
  cw_net_event e;
  while (r->base->poll(r->base, now, &e)) {
    if (e.link != r->base_link) continue;
    if (e.type == CW_NET_EV_DISCONNECT) {
      for (int i = 0; i < 256; i++)
        if (r->member[i]) {
          r->member[i] = false;
          evq_push(&r->q, CW_NET_EV_DISCONNECT, i, NULL, 0);
        }
      r->base_link = r->slot = -1;
      r->lobby = (cw_net_lobby){0};
      continue;
    }
    if (e.type != CW_NET_EV_MESSAGE || e.len < 2) continue;
    uint8_t h = e.data[0];
    if (r->slot < 0 && h == 0xff && e.data[1] == 'T' && e.len == 2 && !r->challenged && !r->lobby.required) {
      uint8_t response[2 + CW_MATCH_TICKET_BYTES] = {0xff, 'T'};
      if (r->resume_requested) memcpy(response + 2, r->ticket.bytes, CW_MATCH_TICKET_BYTES);
      if (!r->base->send(r->base, r->base_link, response, r->resume_requested ? sizeof response : 2))
        goto reject;
      r->challenged = true;
      continue;
    }
    /* A replacement must never enter the queue or accept a fresh slot. */
    if (r->resume_requested && !(r->challenged && h == 0xff && e.data[1] == 'R')) goto reject;
    if (h == 0xff) {
      int slot = e.data[2 < e.len ? 2 : 1];
      if (e.data[1] == 'W' || e.data[1] == 'R') {
        if (r->slot >= 0 || (e.data[1] == 'R') != r->resume_requested ||
            (r->challenged ? e.len != 4 + CW_MATCH_TICKET_BYTES : e.len < 3 || e.len > 4))
          goto reject;
        r->have_ticket = r->challenged;
        if (r->have_ticket) memcpy(r->ticket.bytes, e.data + 4, CW_MATCH_TICKET_BYTES);
        r->resume_requested = false;
        r->slot = e.data[2];
        r->lobby = (cw_net_lobby){0};
      } else if (e.data[1] == 'Q' && e.len == 6 && r->slot < 0 &&
                 e.data[2] && e.data[3] <= e.data[2] && e.data[3] < e.data[4] &&
                 e.data[4] >= 2 && e.data[4] <= CW_NET_MAX_PEERS && e.data[5] <= 1) {
        r->lobby = (cw_net_lobby){ e.data[2], e.data[3], e.data[4], e.data[5] != 0 };
      } else if (e.data[1] == 'J' && e.len >= 3 && slot != r->slot && !r->member[slot]) {
        r->member[slot] = true;
        evq_push(&r->q, CW_NET_EV_CONNECT, slot, NULL, 0);
      } else if (e.data[1] == 'L' && e.len >= 3 && r->member[slot]) {
        r->member[slot] = false;
        evq_push(&r->q, CW_NET_EV_DISCONNECT, slot, NULL, 0);
      }
      continue;
    }
    if (!r->member[h]) { /* data from a member we were not told about yet: it is one */
      r->member[h] = true;
      evq_push(&r->q, CW_NET_EV_CONNECT, h, NULL, 0);
    }
    evq_push(&r->q, CW_NET_EV_MESSAGE, h, e.data + 1, e.len - 1);
    continue;
  reject:
    r->base->close(r->base, r->base_link);
    r->base_link = r->slot = -1;
    r->lobby = (cw_net_lobby){0};
  }
  return evq_pop(&r->q, out);
}
static void relay_close(cw_net_transport *t, int link) {
  relay_t *r = (relay_t *)t;
  if (link >= 0 && link < 256) r->member[link] = false;
}
cw_net_lobby cw_net_relay_lobby(cw_net_transport *t) {
  return t && t->poll == relay_poll ? ((relay_t *)t)->lobby : (cw_net_lobby){0};
}

bool cw_net_relay_ready(cw_net_transport *t, bool ready) {
  if (!cw_net_relay_lobby(t).required) return false;
  relay_t *r = (relay_t *)t;
  const uint8_t command[] = {0xff, 'R', ready ? 1 : 0};
  return r->base->send(r->base, r->base_link, command, sizeof command);
}

bool cw_net_relay_ticket(cw_net_transport *t, cw_net_match_ticket *out) {
  if (!t || t->poll != relay_poll || !out || !((relay_t *)t)->have_ticket) return false;
  *out = ((relay_t *)t)->ticket;
  return true;
}

bool cw_net_relay_resume(cw_net_transport *t, const cw_net_match_ticket *ticket) {
  if (!t || t->poll != relay_poll || !ticket) return false;
  relay_t *r = (relay_t *)t;
  if (r->base_link >= 0) return false;
  r->ticket = *ticket;
  r->have_ticket = false;
  r->resume_requested = true;
  return true;
}

static int relay_slot(cw_net_transport *t) { return ((relay_t *)t)->slot; }
static void relay_destroy(cw_net_transport *t) {
  relay_t *r = (relay_t *)t;
  if (r->base_link >= 0) r->base->close(r->base, r->base_link);
  cw_net_transport_destroy(r->base);
  evq_free(&r->q);
  cw_free(r);
}
cw_net_transport *cw_net_relay_new(cw_net_transport *base) {
  if (!base) return NULL;
  relay_t *r = cw_calloc(1, sizeof *r, CW_MEM_CORE);
  r->t = (cw_net_transport){ .name = "relay", .props = base->props, .open = relay_open, .send = relay_send,
                             .poll = relay_poll, .close = relay_close, .destroy = relay_destroy, .assigned_slot = relay_slot };
  r->base = base;
  r->base_link = -1;
  r->slot = -1;
  return &r->t;
}

void cw__net_evq_push(void *q, cw_net_event_type type, int link, const void *data, int len) { evq_push(q, type, link, data, len); }
bool cw__net_evq_pop(void *q, cw_net_event *out) { return evq_pop(q, out); }
void *cw__net_evq_new(void) { return cw_calloc(1, sizeof(evq), CW_MEM_CORE); }
void cw__net_evq_free(void *q) {
  if (!q) return;
  evq_free(q);
  cw_free(q);
}

/* Spatial relay. Integers on the wire are little endian. */
bool cw_net_world_join(cw_net_transport *t, int link, const void *ticket, int len) {
  if (!t || !t->send || link < 0 || len != (ticket ? CW_WORLD_TICKET_BYTES : 0)) return false;
  const uint8_t fresh = 0;
  return t->send(t, link, ticket ? ticket : &fresh, ticket ? len : 1);
}

bool cw_net_world_send(cw_net_transport *t, int link, int16_t x, int16_t y, const void *data, int len) {
  if (!t || !t->send || link < 0 || len < 0 || len > CW_NET_MAX_PACKET - 9 || (len && !data)) return false;
  uint8_t packet[CW_NET_MAX_PACKET - 5] = { (uint8_t)x, (uint8_t)((uint16_t)x >> 8),
                                           (uint8_t)y, (uint8_t)((uint16_t)y >> 8) };
  if (len) memcpy(packet + 4, data, (size_t)len);
  return t->send(t, link, packet, len + 4);
}

bool cw_net_world_input(cw_net_transport *t, int link, uint32_t sequence, const void *data, int len) {
  if (!t || !t->send || link < 0 || !sequence || len < 0 || len > 256 || (len && !data)) return false;
  uint8_t packet[261] = { 0x49, (uint8_t)sequence, (uint8_t)(sequence >> 8),
                          (uint8_t)(sequence >> 16), (uint8_t)(sequence >> 24) };
  if (len) memcpy(packet + 5, data, (size_t)len);
  return t->send(t, link, packet, len + 5);
}

bool cw_net_world_watch(cw_net_transport *t, int link, int16_t x, int16_t y) {
  return cw_net_world_send(t, link, x, y, NULL, 0);
}

static bool world_span(const uint8_t *data, int len, int *offset, int *size) {
  if (!data || len < 4 || len > CW_NET_MAX_PACKET - 5) return false;
  *offset = data[0] | (data[1] << 8);
  *size = data[2] | (data[3] << 8);
  return *size <= CW_NET_MAX_PACKET - 9 && *offset + len - 4 <= *size;
}

bool cw_net_world_apply(cw_world_snapshot *snapshot, const cw_world_event *event) {
  if (!snapshot || !event || !event->id) return false;
  if (event->kind == CW_WORLD_DELTA) {
    int offset, size;
    if (!world_span(event->data, event->len, &offset, &size) ||
        snapshot->id != event->id || snapshot->len != size) return false;
    if (event->len > 4) memcpy(snapshot->data + offset, event->data + 4, (size_t)(event->len - 4));
    return true;
  }
  if ((event->kind != CW_WORLD_UPDATE && event->kind != CW_WORLD_RESTORE && event->kind != CW_WORLD_SELF) ||
      event->len < 0 || event->len > CW_NET_MAX_PACKET - 9 || (event->len && !event->data)) return false;
  snapshot->id = event->id;
  snapshot->x = event->x;
  snapshot->y = event->y;
  snapshot->len = event->len;
  if (event->len) memcpy(snapshot->data, event->data, (size_t)event->len);
  return true;
}

static uint32_t world_u32(const uint8_t *p) {
  return p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

/* Both single and compact messages store the body starting at the ID. */
static bool world_body(uint8_t kind, const uint8_t *p, int len, cw_world_event *out) {
  if (len < 4) return false;
  uint32_t id = world_u32(p);
  if (kind > CW_WORLD_SELF || (id == 0) != (kind == CW_WORLD_READY)) return false;
  if (kind == CW_WORLD_UPDATE || kind == CW_WORLD_RESTORE || kind == CW_WORLD_SELF) {
    bool self = kind == CW_WORLD_SELF;
    int header = self ? 16 : 8;
    if (len < header) return false;
    *out = (cw_world_event){ (cw_world_kind)kind, id, (int16_t)(p[4] | (p[5] << 8)),
                            (int16_t)(p[6] | (p[7] << 8)), p + header, len - header,
                            self ? world_u32(p + 8) : 0, self ? world_u32(p + 12) : 0 };
  } else if (kind == CW_WORLD_DELTA) {
    int offset, size;
    if (!world_span(p + 4, len - 4, &offset, &size)) return false;
    *out = (cw_world_event){ .kind = CW_WORLD_DELTA, .id = id, .data = p + 4, .len = len - 4 };
  } else if (kind == CW_WORLD_RESUMED || ((kind == CW_WORLD_WELCOME || kind == CW_WORLD_PLAYER || kind == CW_WORLD_SPECTATOR) && len != 4)) {
    if (len != 4 + CW_WORLD_TICKET_BYTES) return false;
    *out = (cw_world_event){ .kind = (cw_world_kind)kind, .id = id, .data = p + 4, .len = CW_WORLD_TICKET_BYTES };
  } else {
    if (len != 4) return false;
    *out = (cw_world_event){ .kind = (cw_world_kind)kind, .id = id };
  }
  return true;
}

bool cw_net_world_decode(const cw_net_event *event, cw_world_event *out) {
  if (!event || !out || event->type != CW_NET_EV_MESSAGE || !event->data ||
      event->len < 5 || event->len > CW_NET_MAX_PACKET) return false;
  return world_body(event->data[0], event->data + 1, event->len - 1, out);
}

int cw_net_world_unpack(const cw_net_event *event, cw_world_event *out, int capacity) {
  if (!event || !out || capacity < 1 || event->type != CW_NET_EV_MESSAGE ||
      !event->data || event->len < 5 || event->len > CW_NET_MAX_PACKET) return -1;
  if (event->data[0] == 12 || event->data[0] == 13) {
    int stride = event->data[1] | (event->data[2] << 8);
    int size = event->len - 3;
    if (stride < 8 || size % stride || size / stride < 2 || size / stride > capacity) return -1;
    uint8_t kind = event->data[0] == 12 ? CW_WORLD_UPDATE : CW_WORLD_DELTA;
    for (int i = 0; i < size / stride; ++i)
      if (!world_body(kind, event->data + 3 + i * stride, stride, out + i)) return -1;
    return size / stride;
  }
  if (event->data[0] != 11) return cw_net_world_decode(event, out) ? 1 : -1;
  int count = 0;
  for (int i = 1; i < event->len;) {
    if (count == capacity || event->len - i < 2) return -1;
    int len = event->data[i] | (event->data[i + 1] << 8);
    i += 2;
    if (len < 5 || len > event->len - i) return -1;
    cw_net_event part = {CW_NET_EV_MESSAGE, event->link, event->data + i, len};
    if (!cw_net_world_decode(&part, out + count)) return -1;
    cw_world_kind kind = out[count].kind;
    if (kind != CW_WORLD_UPDATE && kind != CW_WORLD_DELTA &&
        kind != CW_WORLD_LEAVE && kind != CW_WORLD_SELF) return -1;
    count++;
    i += len;
  }
  return count >= 2 ? count : -1;
}
