/* cartwheel networking: transports, sessions, channels, RPC, replication,
 * tree snapshots and rollback netcode.
 *
 * Layers, bottom up:
 *
 *   transport   moves datagrams over LINKS (one link per remote endpoint):
 *               UDP sockets (native), WebSocket, the wasmcart peer connection
 *               (wc_peer_*, carts), an in-process loopback hub (tests, local
 *               split-screen), a room relay on top of any of them, and a
 *               deterministic network simulator wrapping any of them
 *               (latency, jitter, loss, duplication).
 *   session     players by SLOT (0..CW_NET_MAX_PEERS-1) instead of links: a
 *               handshake, reliable-ordered and unreliable channels, acks,
 *               resends, RTT, timeouts. Games send typed messages.
 *   scene       RPC on nodes (methods called by name on every peer),
 *               authority per node, NetSynchronizer (replicates reflected
 *               properties) and NetSpawner (replicates node creation and
 *               removal).
 *   state       a snapshot of a whole tree through reflection (structure,
 *               every writable property, the tree's tick and random state),
 *               restorable in place, with a host-stable hash.
 *   rollback    GGPO-style netcode on the deterministic fixed step: input
 *               delay, prediction (repeat the last input), rollback +
 *               re-simulation from a tree snapshot when a prediction was
 *               wrong, time sync, and in-band desync detection by hashing
 *               confirmed states.
 *
 * The wire format is engine-defined and the same on every host, so a native
 * build and a cart talk to each other wherever a transport reaches both.
 * Everything here runs on the main thread. Times are seconds on whatever
 * clock the caller passes to cw_net_poll (a test passes a virtual clock, so
 * a simulated network is reproducible bit for bit).
 *
 * Tree snapshots retain the local Box2D and Box3D worlds, including velocities, contact caches,
 * sleeping islands and sensor overlaps. Restore into the same tree between ticks. The desync
 * check uses each solver's state hash because the images contain process-local data. See
 * tests/unit/test_net.c for rigid body piles and controls that omit each solver image. */
#ifndef CW_NET_H
#define CW_NET_H

#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

#define CW_NET_MAX_PEERS 8       /* player slots per session */
#define CW_NET_MAX_PACKET 1200   /* bytes per packet (check the transport limit) */
#define CW_NET_MAX_MESSAGE 1100  /* bytes per ordinary message payload */
#define CW_NET_MAX_LARGE_MESSAGE 1048576 /* bytes per large reliable game message */

/* ── transports ──────────────────────────────────────────────────────────
 * A transport moves whole datagrams between LINKS (small non-negative
 * ints). open() dials an address (its grammar is the transport's) and
 * returns a link at once; a CONNECT event follows when the link is usable.
 * Endpoints that reach us first appear as a CONNECT on a new link.
 * poll() returns the next event (data valid until the next poll), false
 * when none is queued. Bring your own by filling the table. */
typedef enum { CW_NET_EV_CONNECT, CW_NET_EV_MESSAGE, CW_NET_EV_DISCONNECT } cw_net_event_type;
typedef struct cw_net_event {
  cw_net_event_type type;
  int link;
  const uint8_t *data;
  int len;
} cw_net_event;

enum { CW_NET_TRANSPORT_RELIABLE = 1, CW_NET_TRANSPORT_ORDERED = 2 };

typedef struct cw_net_transport cw_net_transport;
struct cw_net_transport {
  const char *name;
  uint32_t props; /* CW_NET_TRANSPORT_* the transport guarantees (0 = datagram semantics) */
  int (*open)(cw_net_transport *t, const char *addr);                  /* link, or -1 */
  bool (*send)(cw_net_transport *t, int link, const void *data, int len);
  bool (*poll)(cw_net_transport *t, double now, cw_net_event *out);
  void (*close)(cw_net_transport *t, int link);
  void (*destroy)(cw_net_transport *t);
  /* optional: the player slot an intermediary assigned us (relay), -1 = none */
  int (*assigned_slot)(cw_net_transport *t);
};
void cw_net_transport_destroy(cw_net_transport *t); /* calls t->destroy (closes links, frees t); NULL is a no-op */

/* In-process loopback: a hub joins endpoints by name, "loop:<name>". Delivery
 * is immediate and in order; wrap an endpoint in the simulator for latency
 * and loss. Endpoints are destroyed with cw_net_transport_destroy, the hub
 * after all of them. */
typedef struct cw_net_loopback cw_net_loopback;
cw_net_loopback *cw_net_loopback_new(void); /* an empty hub; free with cw_net_loopback_free */
void cw_net_loopback_free(cw_net_loopback *hub); /* asserts every endpoint is destroyed first; NULL is a no-op */
/* Joins hub as "loop:<name>" (reliable + ordered). The session that takes it destroys it. */
cw_net_transport *cw_net_loopback_endpoint(cw_net_loopback *hub, const char *name);

/* UDP (native): bound to `port` on every interface (0 = any free port);
 * open("udp:host:port" or "host:port"), IPv4. A datagram from an unknown
 * address opens a new link. NULL in carts (no sockets) and on bind failure. */
cw_net_transport *cw_net_udp_new(int port);
/* Same as cw_net_udp_new, bound only to 127.0.0.1 for local peers. */
cw_net_transport *cw_net_udp_loopback_new(int port);
int cw_net_udp_port(cw_net_transport *t); /* the bound port */

/* The wasmcart peer connection (carts): open() is wc_peer_open (the host
 * interprets the address: "ws://..." on the reference hosts, gated by the
 * manifest's net.domains), and peers the host registers itself appear as
 * CONNECT events. One per cart (the peer exports are global). The app must
 * set cw_app_desc.net. NULL natively. */
cw_net_transport *cw_net_wcpeer_new(void);

/* A WebSocket client for relay rooms. Native builds support one ws:// IPv4
 * connection per transport, with synchronous DNS and nonblocking TCP. No TLS.
 * Carts delegate to the host peer API and require a manifest net grant. */
cw_net_transport *cw_net_websocket_new(void);

/* Size of the private ticket on a resumable spatial link. */
#define CW_WORLD_TICKET_BYTES 16

/* Spatial relay (cwrelay --world), directly over a WebSocket link.
 * The relay assigns a nonzero 32-bit id. Track neighbors by id, replacing
 * their entire state on each UPDATE and removing them on LEAVE. */
typedef enum {
  CW_WORLD_WELCOME, CW_WORLD_UPDATE, CW_WORLD_LEAVE,
  CW_WORLD_READY, CW_WORLD_RESUMED, CW_WORLD_RESTORE, CW_WORLD_SYNCED, CW_WORLD_DELTA,
  CW_WORLD_SPECTATOR, CW_WORLD_PLAYER, CW_WORLD_SELF
} cw_world_kind;
typedef struct cw_world_event {
  cw_world_kind kind;
  uint32_t id;
  int16_t x, y; /* grid cell, UPDATE, SELF or RESTORE */
  const uint8_t *data; /* borrowed until the next transport poll */
  int len;
  uint32_t tick, sequence; /* SELF only, server step and last consumed input */
} cw_world_event;

/* One complete snapshot per visible ID for spatial worlds with --delta. */
typedef struct cw_world_snapshot {
  uint32_t id;
  int16_t x, y;
  int len;
  uint8_t data[CW_NET_MAX_PACKET - 9];
} cw_world_snapshot;

/* Apply each UPDATE, SELF, RESTORE or DELTA in receive order. A full event initializes
 * the snapshot. A delta requires the matching ID and size. Returns false
 * without modifying the snapshot if the event or baseline is invalid. */
bool cw_net_world_apply(cw_world_snapshot *snapshot, const cw_world_event *event);

/* Reply only to CW_WORLD_READY. Use NULL, 0 for a new player, or the
 * CW_WORLD_TICKET_BYTES copied from the most recent WELCOME, PLAYER, SPECTATOR or RESUMED.
 * After RESUMED restore your own snapshot on RESTORE, rebuild neighbors
 * from UPDATE events, and wait for SYNCED before publishing again. */
bool cw_net_world_join(cw_net_transport *t, int link, const void *ticket, int len);

/* Move a read-only camera after CW_WORLD_SPECTATOR on a ?spectate=1 link.
 * Apply neighbor updates and leaves until CW_WORLD_SYNCED confirms the view.
 * With recovery, resume on the same spectator URL and restore the camera cell. */
bool cw_net_world_watch(cw_net_transport *t, int link, int16_t x, int16_t y);

/* Send 0..256 bytes of controls after CW_WORLD_PLAYER. Use increasing
 * nonzero sequences. Each step consumes only the newest pending command.
 * Apply CW_WORLD_SELF for your own state, including on resume. */
bool cw_net_world_input(cw_net_transport *t, int link, uint32_t sequence, const void *data, int len);

/* Publish a complete snapshot (0..1191 bytes) to players within one cell
 * on both axes. Moving into range exchanges the latest snapshots. */
bool cw_net_world_send(cw_net_transport *t, int link, int16_t x, int16_t y, const void *data, int len);
/* Decode one transport MESSAGE. Returns false for other events or invalid packets. */
bool cw_net_world_decode(const cw_net_event *event, cw_world_event *out);

/* Maximum events in one 1200-byte spatial packet (one tag and at least
 * two length bytes plus a five-byte header per event). */
#define CW_WORLD_BATCH_MAX ((CW_NET_MAX_PACKET - 1) / 7)

/* Decode a single message or a ?batch=1 or ?batch=2 group into borrowed events in wire
 * order. Returns the count or -1 on invalid input or insufficient capacity.
 * Discard the entire output on error. Consume before the next poll. */
int cw_net_world_unpack(const cw_net_event *event, cw_world_event *out, int capacity);

/* Room relay client over a base transport (tools/cwrelay.mjs is the server):
 * open() dials the relay through `base`; the relay assigns this endpoint a
 * slot (assigned_slot) and announces the other members, each of which
 * appears as a link whose id is its slot. Datagrams are forwarded as-is. Owns
 * `base`. */
cw_net_transport *cw_net_relay_new(cw_net_transport *base);

/* Waiting pool counts from cwrelay --match. A matched or disconnected
 * relay reports zeroes. Poll the relay (or owning session) to refresh. */
typedef struct cw_net_lobby {
  int waiting, ready, required;
  bool self_ready;
} cw_net_lobby;

/* Inspect a direct relay transport while waiting for a match. */
cw_net_lobby cw_net_relay_lobby(cw_net_transport *relay);

/* Set readiness while queued. Returns true if the request was sent.
 * The next lobby update or slot assignment confirms the server decision. */
bool cw_net_relay_ready(cw_net_transport *relay, bool ready);

#define CW_MATCH_TICKET_BYTES 16
typedef struct cw_net_match_ticket {
  uint8_t bytes[CW_MATCH_TICKET_BYTES];
} cw_net_match_ticket;

/* Copy the private ticket after assignment on a --match --resume-ms relay.
 * Available until transport destruction. Refresh after every successful return. */
bool cw_net_relay_ticket(cw_net_transport *relay, cw_net_match_ticket *out);

/* Before connecting a replacement relay to the same pool, request only
 * the original match. Success here stages the request, not admission. */
bool cw_net_relay_resume(cw_net_transport *relay, const cw_net_match_ticket *ticket);

/* Deterministic network simulator around `base` (owned): every outgoing
 * datagram is dropped with probability `loss`, duplicated with `dup`, and
 * otherwise handed to `base` after upload time + latency + uniform(0, jitter) seconds (so
 * jitter reorders). The random stream is seeded, and time is whatever the
 * owner passes to poll, so the same calls give the same network. */
typedef struct cw_net_sim_desc {
  double latency; /* seconds, one way */
  double jitter;  /* seconds, uniform 0..jitter added per datagram */
  float loss;     /* 0..1 */
  float dup;      /* 0..1 */
  uint64_t seed;
  uint32_t bytes_per_second; /* shared outgoing datagram rate, zero for unlimited */
  uint32_t queue_bytes;      /* includes the packet being sent, zero for unlimited */
} cw_net_sim_desc;
/* Copies desc; NULL when base is NULL. */
cw_net_transport *cw_net_sim_new(cw_net_transport *base, const cw_net_sim_desc *desc);
typedef struct cw_net_sim_stats {
  uint32_t sent, dropped, duplicated, delivered;
  uint32_t congested; /* subset of dropped rejected by the upload queue */
  uint64_t queued_bytes, peak_queued_bytes; /* excludes packets in propagation */
} cw_net_sim_stats;
cw_net_sim_stats cw_net_sim_get_stats(cw_net_transport *sim); /* zeros when sim is not a simulator */
void cw_net_sim_set(cw_net_transport *sim, const cw_net_sim_desc *desc); /* keeps RNG and existing packet deadlines */

/* ── sessions ────────────────────────────────────────────────────────────
 * Players are slots. Every peer announces its slot and the game's protocol
 * id in a handshake; a peer with another protocol, or a slot already taken,
 * is refused (logged). Messages carry a type: 0..31 are the engine's,
 * 32..255 the game's. RELIABLE messages arrive exactly once, in order;
 * UNRELIABLE ones may be lost or reordered (sequence them yourself if order
 * matters). Messages are queued and leave in packets on cw_net_flush (or at
 * the end of cw_net_poll); acks ride on every packet and a keepalive goes
 * out every 0.1 s, so RTT and loss are measured continuously. */
typedef struct cw_net_session cw_net_session;
typedef enum { CW_NET_RELIABLE = 0, CW_NET_UNRELIABLE = 1 } cw_net_channel;
#define CW_NET_MSG_GAME 32
#define CW_NET_ALL (-1)

typedef struct cw_net_session_desc {
  cw_net_transport *transport; /* owned by the session from now on */
  int local_player;            /* this peer's slot; -1 = take the slot the transport assigns (relay) */
  uint32_t protocol;           /* the game's protocol id + version */
  double timeout;              /* seconds without a packet before a peer drops (5) */
} cw_net_session_desc;

/* Takes ownership of desc->transport. NULL (logged) without a transport. Free with cw_net_session_free. */
cw_net_session *cw_net_session_new(const cw_net_session_desc *desc);
void cw_net_session_free(cw_net_session *s); /* says goodbye, destroys the transport */
bool cw_net_connect(cw_net_session *s, const char *addr); /* open a link; the handshake runs in poll */
/* Pump the transport: handshakes, acks, resends, timeouts, received messages
 * (handlers run in here), replication (NetSynchronizer / NetSpawner of an
 * attached tree), then flush. `now` in seconds, monotonic. */
void cw_net_poll(cw_net_session *s, double now);
void cw_net_flush(cw_net_session *s); /* send queued messages to every connected peer now */
double cw_net_now(cw_net_session *s); /* the last poll's time */

int cw_net_local_player(cw_net_session *s); /* -1 until a relay assigned one */
bool cw_net_peer_connected(cw_net_session *s, int player); /* handshake done and not timed out; false out of range */
int cw_net_peer_count(cw_net_session *s); /* connected remote peers */
typedef struct cw_net_peer_stats {
  double rtt;                    /* smoothed round trip, seconds */
  uint32_t packets_sent, packets_received, packets_lost; /* lost: never acked */
  uint32_t resends;              /* reliable messages sent again */
  uint32_t bytes_sent, bytes_received;
  uint32_t pending_reliable;     /* queued reliable messages, counting each fragment */
  uint32_t assembling_bytes;     /* bytes of a large message received in order */
  uint32_t large_delivered;      /* complete messages handed to a large-message handler */
  uint32_t pending_bulk;         /* unacknowledged background fragments */
  uint32_t bulk_assembling_bytes; /* contiguous bytes received on the background channel */
  uint32_t bulk_delivered;       /* completed background callbacks */
  bool supports_transfers;       /* peer advertised large and bulk message support at handshake */
  uint32_t bulk_rate;            /* configured per-peer bytes per second, zero for unlimited */
  uint32_t bulk_burst;           /* maximum saved credit in bytes */
  uint64_t bulk_bytes_sent;      /* full background packets including headers and retransmits */
} cw_net_peer_stats;
cw_net_peer_stats cw_net_get_peer_stats(cw_net_session *s, int player); /* zeros for an out-of-range player */

/* player = CW_NET_ALL for every connected peer. false when the payload is
 * too big, the reliable queue is full or no such peer is connected. */
bool cw_net_send(cw_net_session *s, int player, cw_net_channel ch, uint8_t type, const void *data, int len);
/* One handler per message type (a later call replaces it; NULL removes it).
 * data is valid during the call only. */
typedef void (*cw_net_msg_fn)(cw_net_session *s, int from, const uint8_t *data, int len, void *user);
/* Handler for one message type (see above). Types below CW_NET_MSG_GAME belong to the engine: replacing
 * one (rollback uses some) breaks that feature. */
void cw_net_on_message(cw_net_session *s, uint8_t type, cw_net_msg_fn fn, void *user);
/* Queue 1..CW_NET_MAX_LARGE_MESSAGE bytes of game data (type 32..255)
 * in reliable order. Copies the bytes before returning. False on invalid
 * input, no recipient, a peer without transfer support or insufficient
 * queue space at any destination.
 * CW_NET_ALL queues for every connected peer or none. Both ends must
 * support large messages and agree on a game protocol version. */
bool cw_net_send_large(cw_net_session *s, int player, uint8_t type, const void *data, int len);
/* Register a separate handler for large messages of this game type.
 * Receives complete messages only. Data is valid during the call.
 * Replacing or removing the handler discards partial data for this type. */
void cw_net_on_large(cw_net_session *s, uint8_t type, cw_net_msg_fn fn, void *user);
/* Queue 1..CW_NET_MAX_LARGE_MESSAGE bytes on the independent background
 * channel. Same copy, broadcast and failure rules as cw_net_send_large.
 * Ordered only relative to other bulk sends. Version the game protocol. */
bool cw_net_send_bulk(cw_net_session *s, int player, uint8_t type, const void *data, int len);
/* Limit background packets for one connected peer. Credit starts full and
 * refills on the poll clock. Reserve at least CW_NET_MAX_PACKET burst bytes.
 * Set both values to zero to disable. Gameplay and ACKs remain unpaced.
 * Returns false for an invalid pair or disconnected peer. */
bool cw_net_set_bulk_rate(cw_net_session *s, int player, uint32_t bytes_per_second, uint32_t burst_bytes);
/* Receive complete background messages of this game type. Bytes live
 * only during the call. Replacing or removing the handler (NULL) drops
 * partial background data for the type. */
void cw_net_on_bulk(cw_net_session *s, uint8_t type, cw_net_msg_fn fn, void *user);
/* An owned copy of one contiguous, incomplete receive. A checkpoint is
 * local to this process and survives session destruction. */
typedef struct cw_net_checkpoint cw_net_checkpoint;
/* Save a large (bulk=false) or background (bulk=true) receive of type.
 * Call between polls or from the departing peer's leave callback. NULL
 * if no prefix is available. The transfer itself continues unchanged. */
cw_net_checkpoint *cw_net_transfer_save(cw_net_session *s, int from, bool bulk, uint8_t type);
/* Free a checkpoint. NULL is allowed. */
void cw_net_checkpoint_free(cw_net_checkpoint *checkpoint);
/* After reconnecting to the same trusted source, restore the prefix and
 * queue one reliable game message of request_type (32..255). The game
 * chooses a dedicated type identifying the asset and version. Register
 * the receive handler first. False leaves the stream untouched. On success
 * keep or free the checkpoint. Start before other transfers on this stream. */
bool cw_net_transfer_request(cw_net_session *s, int from, uint8_t request_type, const cw_net_checkpoint *checkpoint);
/* In the request handler, supply the original complete payload and pass
 * through the request bytes. Queue only the remaining fragments for one
 * player. False on a prefix, type, stream or length mismatch, invalid
 * request or queue failure. The prefix hash detects stale data. It cannot
 * authenticate peers or replace application-level payload validation. */
bool cw_net_transfer_resume(cw_net_session *s, int player, bool bulk, uint8_t type, const void *data, int len,
                            const uint8_t *request, int request_len);

/* Peer joined / left listeners (up to 8; adding the same fn + user twice is one). */
typedef void (*cw_net_peer_fn)(cw_net_session *s, int player, bool connected, void *user);
void cw_net_on_peer(cw_net_session *s, cw_net_peer_fn fn, void *user); /* see above; logs when all 8 are taken */
/* Removes that fn + user pair; absent = no-op. */
void cw_net_off_peer(cw_net_session *s, cw_net_peer_fn fn, void *user);

/* ── the scene side: authority, RPC, replication ─────────────────────────
 * Attach a session to a tree: node paths on the wire are relative to `root`
 * (null = the tree root), so both peers must build the same tree under it.
 * One session per tree; the tree is found from any node in it. */
void cw_net_attach(cw_net_session *s, cw_tree *t, cw_node root);
cw_net_session *cw_net_session_of(cw_tree *t); /* the attached session, or NULL */

/* Authority: which player owns a node (simulates it, may change its
 * replicated state). Inherited from the parent; the session root defaults
 * to player 0 (the host). Setting it is local: every peer
 * makes the same call (a NetSpawner's children carry theirs with the spawn). */
void cw_net_set_authority(cw_node n, int player);
int cw_net_authority(cw_node n); /* nearest set authority up the parents; 0 when none or no session */
bool cw_net_is_authority(cw_node n); /* authority == the local player */

/* Slot 0 reliably assigns a static scene node below the session root to
 * itself or a connected player. Keep the path stable and identical on all
 * peers. Late joiners receive the current owner. The host takes control
 * back on disconnect. For NetSpawner children use cw_net_transfer_authority.
 * Returns false for an invalid request without changing ownership. */
bool cw_net_assign_authority(cw_node n, int player);

/* Reliably assign an already announced NetSpawner child to a connected
 * player (or the local slot). Only the spawner authority may do this.
 * Returns false without changing the owner if the transfer cannot be sent.
 * Poll the session after spawning before transferring. */
bool cw_net_transfer_authority(cw_node spawner, cw_node child, int player);

/* RPC: a node method (cw_node_type_add_method) callable from other peers.
 * Only configured methods are callable remotely. AUTHORITY: only the node's
 * authority may call it; ANY_PEER: anyone. call_local: cw_net_rpc also runs
 * it here. */
typedef enum { CW_RPC_AUTHORITY, CW_RPC_ANY_PEER } cw_rpc_mode;
/* Marks type.method as an RPC (subtypes inherit it); calling again replaces the config. Same on every peer. */
void cw_net_rpc_config(const char *type, const char *method, cw_rpc_mode mode, cw_net_channel ch, bool call_local);
/* Call on every connected peer (and locally when configured). false when the
 * method is not configured, the node is not under the session root, or the
 * local player may not call it. */
bool cw_net_rpc(cw_node n, const char *method, const cw_value *args, int argc);
/* One player only, never run locally; false (logged) when that player is not connected. */
bool cw_net_rpc_to(cw_node n, int player, const char *method, const cw_value *args, int argc);
/* Inside an RPC: the calling player (the local player for a local call); -1 outside. */
int cw_net_rpc_sender(void);

/* Node types registered by cw_net_register_types() (also called by
 * cw_net_attach):
 *
 *   NetSynchronizer  root_path ("..")     the node whose properties replicate
 *                    properties ("position")  comma-separated property names
 *                    interval (0)          seconds between updates (0 = every poll)
 *                    reliable (false)      channel
 *     The authority of the root node sends the listed properties; every
 *     other peer applies them (newer updates only).
 *
 *   NetSpawner       spawn_path ("..")     the node whose children replicate
 *                    spawnable ("")        comma-separated scene asset paths
 *                                          (*.cwscene) or node type names
 *                    spawn_properties ("") properties sent with each spawn
 *     When the spawner's authority adds a child instanced from a listed
 *     scene (or of a listed type) under spawn_path, every peer creates the
 *     same child with the same name; freeing it frees it everywhere. Peers
 *     that join later receive every live child. */
/* Call before loading scenes that contain these types (cw_net_attach calls
 * it; the scene module does not, so games without networking link none of it). */
void cw_net_register_types(void);

/* ── tree snapshots ─────────────────────────────────────────────────────
 * Save: every node (type, name, parent, child index), every writable
 * reflected property of every node (except Node.name, which is structure),
 * the tree's tick and random state.
 * Load: frees nodes the snapshot does not have, recreates (by type) nodes it
 * has and the tree lost, restores order, names and properties (a property is
 * written only when it differs, so an unchanged tree costs reads only). Node
 * identity is the node uid; node-valued properties are remapped. Must not be
 * called while the tree is processing. The hash covers types, structure and
 * values (not uids, names or pointers): equal on every host for equal state. */
typedef struct cw_state cw_state;
cw_state *cw_state_new(void); /* empty; cw_state_save fills it, cw_state_free frees it */
void cw_state_free(cw_state *st); /* NULL is a no-op */
void cw_state_save(cw_state *st, cw_tree *t); /* overwrites st (buffers reused); applies deferred tree changes first */
void cw_state_load(const cw_state *st, cw_tree *t); /* see above; asserts st was saved from this tree (same root uid) */
uint32_t cw_state_hash(const cw_state *st); /* FNV-1a; host-stable (see above) */
size_t cw_state_bytes(const cw_state *st); /* memory held */
int cw_state_node_count(const cw_state *st); /* nodes in the snapshot, root included */
/* Text form (one line per node and per value) for diffing two peers' states
 * after a desync. snprintf contract: returns the full length, writes at most
 * cap - 1 bytes + NUL (buf may be NULL to measure). */
size_t cw_state_dump(const cw_state *st, char *buf, size_t cap);
/* Leave a property out of snapshots and hashes (derived or cosmetic state). */
void cw_state_skip_prop(const char *type, const char *prop);
/* Private (unreflected) state a type keeps: save writes at most cap bytes
 * and returns the count; load gets them back. */
typedef int (*cw_state_save_fn)(cw_node n, void *data, uint8_t *out, int cap);
typedef void (*cw_state_load_fn)(cw_node n, void *data, const uint8_t *in, int len);
/* One pair per type (replaces); save gets cap 1024; up to 64 types. */
void cw_state_type_hook(const char *type, cw_state_save_fn save, cw_state_load_fn load);

/* ── rollback ───────────────────────────────────────────────────────────
 * Drives a tree's fixed step from inputs. Each player's input for a tick is
 * input_size opaque bytes (the game packs buttons and quantized axes). The
 * local input for tick T + input_delay is sampled at tick T and sent to every
 * peer (redundantly, unreliable); a remote input not yet received is
 * predicted as that player's last received one. When a received input
 * differs from the prediction a past tick used, the tree is restored to the
 * snapshot before that tick and re-simulated up to now. The local sim never
 * runs more than max_prediction ticks past the last tick whose inputs are
 * all known (it stalls instead), and slows down a tick when it is ahead of
 * the remote by more than one (time sync). Every confirmed state is hashed;
 * every hash_interval ticks the hash is exchanged and compared (desyncs).
 *
 * Inside the simulation (node fixed_update), cw_rollback_input(tree, p)
 * returns player p's input for the tick being simulated: never sample
 * devices there, and keep every random number on the tree (cw_tree_rng). */
#define CW_ROLLBACK_MAX_INPUT 32
typedef struct cw_rollback cw_rollback;
typedef struct cw_rollback_desc {
  cw_net_session *session; /* NULL: every player is local (sample_input is asked for each) */
  cw_tree *tree;
  int players;          /* 1..CW_NET_MAX_PEERS, slots 0..players-1 */
  int input_size;       /* bytes per player per tick, 1..CW_ROLLBACK_MAX_INPUT */
  int input_delay;      /* ticks; 0 = none (every prediction can miss); 2 hides 2 ticks of latency */
  int max_prediction;   /* ticks (8) */
  int hash_interval;    /* ticks between desync checks (10) */
  double dt;            /* fixed step seconds (1/60) */
  /* the local player's input for the tick about to be scheduled */
  void (*sample_input)(cw_rollback *rb, int player, void *out, void *user);
  void *user;
  bool no_rollback;     /* test control: wrong predictions are never corrected */
  bool wait_for_reconnect; /* keep missing input provisional and stall at max_prediction on disconnect */
} cw_rollback_desc;

/* Asserts on a bad desc. Defaults apply for 0 fields except input_delay, where 0 means no delay.
 * Hooks the session's rollback messages and becomes the tree's cw_rollback_of. */
cw_rollback *cw_rollback_new(const cw_rollback_desc *desc);
/* Replay the bytes from cw netreplay against a fresh matching world.
 * Copies the recording. NULL for invalid data, mismatched layout or dt,
 * or a tree with an active rollback. Advance locally and inspect desyncs
 * and first_desync_tick with cw_rollback_get_stats. Free with cw_rollback_free. */
cw_rollback *cw_rollback_replay_new(cw_tree *tree, int players, int input_size, double dt, const void *data, size_t bytes);
/* Number of recorded steps, zero on a live rollback. After the last step
 * cw_rollback_advance returns zero and leaves the final pose available. */
uint32_t cw_rollback_replay_ticks(cw_rollback *rb);
/* Offline playback only. Request up to 256 evenly spaced extra snapshots
 * before playback starts. Tick zero is always retained. Passing zero clears
 * the extra slots. Storage grows as the replay visits each checkpoint. */
bool cw_rollback_replay_index(cw_rollback *rb, uint32_t extra);
/* Restore the state after tick steps. Re-simulates from a retained snapshot
 * with effects suppressed. Disable trace output before seeking. Invalid
 * targets and live sessions return false without changing playback. */
bool cw_rollback_replay_seek(cw_rollback *rb, uint32_t tick);
/* Override one player's input at tick (affects state tick+1). Seek back
 * first if tick has already played. Pass NULL and zero to undo the edit.
 * The original inputs remain available even for a loaded branch. */
bool cw_rollback_replay_edit(cw_rollback *rb, uint32_t tick, int player, const void *data, size_t bytes);
/* Branch differences from the recording after the first edit are separate
 * from unexpected desyncs in the unedited prefix. */
typedef struct cw_rollback_replay_info {
  int64_t first_edit, first_difference; /* input tick, state tick, -1 when absent */
  uint32_t edits, different_states;
  uint32_t checkpoints, seek_from, seek_steps; /* includes tick zero, last seek source and cost */
  size_t checkpoint_bytes; /* sum of cw_state_bytes for retained checkpoints */
} cw_rollback_replay_info;
cw_rollback_replay_info cw_rollback_replay_get_info(cw_rollback *rb); /* zero counts and -1 ticks outside replay */
void cw_rollback_free(cw_rollback *rb); /* unhooks the session and tree; frees neither. NULL is a no-op */
/* For a started network game with wait_for_reconnect on every peer.
 * Pass NULL before freeing the old session to detach and freeze advancement.
 * Pass a replacement session with the same protocol and assigned local slot
 * to resume. Does not free either session. Call outside poll and advance.
 * Requires the original rollback, tree and input history on every peer.
 * False leaves the current binding unchanged. */
bool cw_rollback_rebind(cw_rollback *rb, cw_net_session *session);
/* The desc's no_rollback test control, set after creation (a gate's switch that arrives in play: cw_test_env).
 * NULL is a no-op. */
void cw_rollback_set_no_rollback(cw_rollback *rb, bool on);
/* One platform tick: poll the session (at `now` seconds), correct
 * mispredictions (restore + re-simulate), then simulate one new tick unless
 * stalled. Returns the number of NEW ticks simulated (0 or 1). */
int cw_rollback_advance(cw_rollback *rb, double now);
/* The player's input_size bytes; all zero without a rollback or for a bad player. */
const void *cw_rollback_input(cw_tree *t, int player);
cw_rollback *cw_rollback_of(cw_tree *t); /* the tree's rollback, or NULL */
bool cw_rollback_resimulating(cw_rollback *rb); /* inside a re-simulation (skip effects) */
uint64_t cw_rollback_tick(cw_rollback *rb);           /* ticks simulated (the tree's current tick) */
uint64_t cw_rollback_confirmed_tick(cw_rollback *rb); /* every input before it is known */
/* One borrowed JSON line per newly confirmed snapshot, including a newline.
 * Copy or consume before returning. Do not advance or destroy rb from here. */
typedef void (*cw_rollback_trace_fn)(const char *line, size_t bytes, void *user);
/* Record an inclusive range for cw desync. Start before first is hashed.
 * NULL disables tracing. Returns false for a reversed or already started range. */
bool cw_rollback_set_trace(cw_rollback *rb, uint64_t first, uint64_t last, cw_rollback_trace_fn fn, void *user);
/* The hash of the confirmed state after `tick` ticks; false when not
 * confirmed yet or already out of the history (1024 ticks). */
bool cw_rollback_state_hash(cw_rollback *rb, uint64_t tick, uint32_t *hash);
/* The snapshot of the state after `tick` ticks while it is still in the ring
 * (the last max_prediction + 3 ticks), NULL otherwise: cw_state_dump it to
 * diff two peers after a desync. */
const cw_state *cw_rollback_saved_state(cw_rollback *rb, uint64_t tick);

typedef struct cw_rollback_stats {
  uint32_t rollbacks;      /* restores */
  uint32_t resim_ticks;    /* ticks re-simulated */
  uint32_t max_depth;      /* deepest rollback, ticks */
  uint32_t stalls;         /* ticks not advanced: prediction window full */
  uint32_t sync_waits;     /* ticks not advanced: time sync */
  uint32_t mispredictions; /* received inputs that differed from the prediction used */
  uint32_t hashes_checked, desyncs;
  int64_t first_desync_tick; /* -1 = none */
  double rollback_ms_total, rollback_ms_max; /* restore + re-simulation wall time */
  double save_ms_total;    /* snapshot wall time */
  uint32_t frames;         /* advance calls */
  uint32_t state_bytes;    /* last snapshot's size */
} cw_rollback_stats;
cw_rollback_stats cw_rollback_get_stats(cw_rollback *rb); /* replay seeks restore verification counts to the cursor */

#ifdef __cplusplus
}
#endif
#endif
