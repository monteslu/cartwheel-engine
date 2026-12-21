# Networking

`cartwheel/net.h` moves datagrams between peers, turns them into players with reliable and unreliable channels, replicates nodes, snapshots whole scene trees and runs rollback netcode on the deterministic fixed step. The wire format is the engine's and the same on every host, so a native build and a cart speak the same protocol.

For a step-by-step build of a rollback game, follow the [multiplayer tutorial](tutorial:multiplayer-rollback). This page explains the layers, what each costs and where the edges are.

## The layers

| Layer | What it gives you | Main API |
|---|---|---|
| transport | datagrams between *links* (one link per remote endpoint) | [cw_net_transport](api:cw_net_transport) |
| session | players by *slot* (0 to 7), a handshake, reliable-ordered and unreliable channels, acks, resends, RTT, timeouts | [cw_net_session_new](api:cw_net_session_new) |
| scene | authority per node, RPC, the `NetSynchronizer` and `NetSpawner` node types | [cw_net_attach](api:cw_net_attach) |
| state | a snapshot of a whole tree through reflection, restorable in place, with a host-stable hash | [cw_state_save](api:cw_state_save) |
| rollback | input delay, prediction, restore and re-simulate, time sync, desync detection | [cw_rollback_new](api:cw_rollback_new) |

Each layer only uses the one below it. A game that wants plain messages stops at the session; a turn-based game may use RPC and replication; an action game with tight timing uses rollback on top of a session. Everything runs on the main thread, and every time value is whatever clock the caller passes to [cw_net_poll](api:cw_net_poll). A test passes a virtual clock, which is what makes a simulated network reproducible bit for bit.

The full reference is [net.h](header:net.h).

## Transports

A transport is a table of five functions (`open`, `send`, `poll`, `close`, `destroy`). `open` dials an address and returns a link at once; a `CONNECT` event follows when the link is usable, and endpoints that reach you first appear as a `CONNECT` on a new link. You can bring your own by filling the table. The engine ships these:

- **UDP** ([cw_net_udp_new](api:cw_net_udp_new)): native builds only, IPv4, POSIX sockets and Winsock. Bind a port (0 picks a free one) and open `"host:port"`. A datagram from an unknown address opens a new link. Returns NULL in a cart and on bind failure.
- **WebSocket** ([cw_net_websocket_new](api:cw_net_websocket_new)) connects native games and carts to the same room. Native clients use one connection per transport. Address resolution runs during open. TCP connection and handshake progress during polling. Carts use the host peer connection with the same domain grants as below.
- **wasmcart peer connection** ([cw_net_wcpeer_new](api:cw_net_wcpeer_new)): carts only, on the host's `wc_peer_*` imports. The host interprets the address (`ws://...` on the reference hosts). The app must set `.net = true` in its `cw_app_desc`, and the cart's manifest must grant the domain: in a CMake build that is `cw_add_app(name ... NET localhost)`. Without the grant `open` is refused and the log says why. One per cart, because the peer exports are global.
- **Loopback** ([cw_net_loopback_new](api:cw_net_loopback_new)): an in-process hub that joins endpoints by name (`"loop:a"`). Delivery is immediate and in order. Use it for tests, local split screen, and to run both peers of a match in one process.
- **Room relay** ([cw_net_relay_new](api:cw_net_relay_new)): a client for `tools/cwrelay.mjs`, layered on any base transport. Every URL path on the relay is a room; the relay assigns each member the lowest free slot and announces the others, each of which appears as a link whose id is its slot. It forwards datagrams as-is and never parses game traffic.
- **Network simulator** ([cw_net_sim_new](api:cw_net_sim_new)): wraps any transport and drops, duplicates, delays and jitters outgoing datagrams from a seeded random stream. Jitter reorders. Because time is whatever you pass to `poll`, the same calls give the same network on every host. [cw_net_sim_set](api:cw_net_sim_set) changes the conditions mid-run. [Simulate a constrained uplink](#pace-snapshots-on-a-slow-uplink) to test congestion.

The relay is a dependency-free Node script:

```sh
node tools/cwrelay.mjs --port 47731 --verbose
```

## Test WebTransport packet sizes

WebTransport is an optional browser experiment. For shipping games use
the transports above. The test needs Python 3.11 or newer, Chromium
and a native build. It opens two temporary loopback ports, creates a
short-lived certificate in memory and pins it in the browser.

```sh
ninja -C build/native unit_net
python3 -m venv out/wt
out/wt/bin/pip install aioquic==1.9.3 playwright==1.66.0
out/wt/bin/python -m playwright install chromium
out/wt/bin/python tests/webtransport.py
```

Set `CHROMIUM` to an installed executable to skip the browser download.
The [browser API](https://www.w3.org/TR/webtransport/) reports a datagram
limit at runtime. In our Chromium 149 and 151 runs both endpoints
reported 1,024 bytes. A {{name}} packet can reach 1,200 bytes, including
its session header. The test uses datagrams up to the smaller reported
limit and sends each larger packet over a separate unidirectional stream.
Each stream ends after one packet. The receiving relay bounds its buffer
and waits for the complete packet before forwarding it.

The first control compares both directions at seven sizes. The second
bridges two native [sessions](api:cw_net_session_new) through two browser
connections and the Python HTTP/3 relay. It drops one reliable packet,
checks retransmission and ordered delivery of eight messages, then checks
all 20,000 bytes of a fragmented transfer. In both browser runs the relay
forwarded 18 datagrams and 18 streams during the session control.

The bridge serializes transfers and advances a virtual clock. These
counts establish packet compatibility only. A runtime adapter would need
independent receive queues for streams and datagrams, a bound on pending
writes, cancellation on disconnect, and a policy for bypassing stale
updates. Keep the session's reliable and ordered transport flags clear
because a mixed link can lose or reorder packets. Test concurrent senders
and network loss before using the approach in a game.

## Deploy and select a regional relay

Use Node 24 and a trusted network. Choose a deployment label for each
compatible set of game and relay builds. The operator assigns this label.
The relay does not verify the game binary. To try two regions locally,
run each command in a separate terminal from a source checkout or SDK.

```sh
node tools/cwrelay.mjs --region west --deployment race-v7 --port 47731 --match 2 --resume-ms 10000
node tools/cwrelay.mjs --region east --deployment race-v7 --port 47732 --match 2 --resume-ms 10000
```

Save the following as `regions.json`. Use addresses reachable by all
players when the relays run on different hosts.

```json
{
  "deployment": "race-v7",
  "mode": "match",
  "players": 2,
  "room": "race-42",
  "timeoutMs": 1500,
  "maxRttMs": 100,
  "regions": [
    {"region": "west", "url": "ws://127.0.0.1:47731"},
    {"region": "east", "url": "ws://127.0.0.1:47732"}
  ]
}
```

Run `node tools/relay-select.mjs regions.json` once from the party leader
or matchmaking service. Share the returned `url` with the group. Independent
selections can split players across servers. For `match`, the room names
a waiting pool. Use a unique pool per party if strangers should not pair
with it. Keep the selected endpoint for reconnects. Tickets and game state
live on that process. Reselect only for a new session.

- Use a trusted list of 1–16 distinct WebSocket origins. The selector
  probes the corresponding HTTP or HTTPS origins concurrently without
  following redirects. Use `ws://` for the native client. The bundled
  relay speaks plain WebSockets.
- Specify `mesh`, `match`, `world` or `authority`. The selector checks
  the region, deployment, mode, readiness and configured player count.
  Match size must agree exactly. Other modes require at least the requested
  capacity for a fresh room. Selection does not reserve seats or check
  occupancy of an existing room.
- The lowest median of three HTTP readiness round trips wins. This includes
  connection setup on the first request. It estimates proximity from the
  selector host. Measure actual gameplay delivery separately. Each probe
  defaults to a 1,500 ms timeout. The optional `maxRttMs` limits the median.
  Inspect `results` for exclusions. If all regions fail, the command exits
  1 with `NO_RELAY`.

### Drain a deployment

Supplying both labels enables `GET /.well-known/cartwheel-relay`.
The endpoint returns 200 when ready and 503 when draining. It reports
aggregate room and pending handshake counts without room paths or tickets.
On Unix send `SIGUSR2` to the labelled CLI process to begin draining.
Embedded hosts can call `relay.drain()` and inspect `relay.readiness()`.

Draining closes waiting lobbies and rejects new admissions. Active games
continue. With recovery enabled, a player may still present a valid ticket.
Wait until `rooms` and `pending` both reach zero before stopping the
process. Disconnected slots can keep a room alive until the resume deadline.
A drain lasts until process exit. Start a replacement on a separate host
or port before draining the old instance.

### Run a Linux relay as a user service

The SDK includes `deploy/cartwheel-relay@.service`. Place the extracted SDK
at `~/cartwheel-sdk`, make Node 24 available on the service path and copy
the template to `~/.config/systemd/user/`. Create
`~/.config/cartwheel-relay/west.env` with these settings. Replace the
loopback host with the machine's private interface for a shared test.

```ini
DEPLOYMENT=race-v7
HOST=127.0.0.1
PORT=47731
PLAYERS=2
RESUME_MS=10000
```

```sh
systemctl --user daemon-reload
systemctl --user start cartwheel-relay@west
curl -fsS http://127.0.0.1:47731/.well-known/cartwheel-relay
```

For a planned rollout use
`systemctl --user kill --signal=SIGUSR2 cartwheel-relay@west`.
Read the 503 response body with `curl -sS` while draining. Once empty,
run `systemctl --user stop cartwheel-relay@west`. A crash restart starts
with empty rooms. The example does not provide persistent sessions or
player authentication.

## Matchmaking and ready checks

Start a relay that pairs players in ready order. For example, to run
two-player matches on a trusted test network

```sh
node tools/cwrelay.mjs --match 2 --port 47731
```

Each URL path names a waiting pool. Use a distinct path per game version,
mode and region so compatible players can find one another. Each group
starts in an isolated mesh room. Further arrivals on the same path form
a new match, even if someone leaves an existing game. Games can use
2–8 players, up to the relay's slot limit. For automatic pairing, connect
both Net Arena peers to the same `/arena` path as usual.

For a lobby with a Ready button, add `?ready=0`. Retain a borrowed pointer
to the relay transport when creating the session.

```c
cw_net_transport *relay = cw_net_relay_new(cw_net_websocket_new());
cw_net_session *session = cw_net_session_new(&(cw_net_session_desc){ relay, -1, 42, 3.0 });
if (session) cw_net_connect(session, "ws://127.0.0.1:47731/race-v42?ready=0");
```

Each frame, poll the session and read [cw_net_relay_lobby](api:cw_net_relay_lobby).
On a button press use [cw_net_relay_ready](api:cw_net_relay_ready) to join
or leave the ready queue. Leaving that queue keeps the player in the lobby.

```c
cw_net_poll(session, now);
cw_net_lobby lobby = cw_net_relay_lobby(relay);
if (lobby.required && ready_pressed)
    cw_net_relay_ready(relay, !lobby.self_ready);
```

Display `lobby.ready` of `lobby.required` and the total `lobby.waiting`,
which includes ready players. A successful send means the request was
sent. The server confirms a change through the next lobby update or
starts the match immediately. Unready players can stay in the pool while
other groups start. A player who toggles back to ready goes to the end
of the queue. Once assigned, lobby counts clear. Wait for a local slot
and the expected remote peer count before running gameplay.

Free the session to leave. Each pool allows 64 waiting connections and
each connection has two minutes to match by default. Set the duration
with `--wait-ms N` in milliseconds. After timeout, reconnect with
a fresh session. Pools are in memory and use ready order only. There
are no accounts, persistent rankings or skill ratings. This mode is
separate from spatial worlds.

`node tests/matchmaker.mjs` checks pool and match isolation. The native
WebSocket tests also connect eight sessions in one match. Pass `--match`
to `tests/net.mjs` to run its WebSocket rollback checks through matchmaking.

## Sessions

A session ([cw_net_session_new](api:cw_net_session_new)) owns its transport. Each peer announces its slot and the game's `protocol` id (put a version in it) in a handshake; a peer with another protocol, or a slot that is already taken, is refused and the refusal is logged. Pass `local_player = -1` to take the slot a relay assigns.

Messages carry a type byte: 0 to 31 are the engine's, `CW_NET_MSG_GAME` (32) to 255 are yours. Register one handler per type with [cw_net_on_message](api:cw_net_on_message) and send with [cw_net_send](api:cw_net_send) to one slot or `CW_NET_ALL`.

- `CW_NET_RELIABLE` messages arrive exactly once and in order.
- `CW_NET_UNRELIABLE` messages may be lost or reordered: sequence them yourself if order matters.

Messages are queued and leave in packets on [cw_net_flush](api:cw_net_flush) or at the end of `cw_net_poll`. Acks ride on every packet and a keepalive goes out every 0.1 s, so RTT and loss are always measured: [cw_net_get_peer_stats](api:cw_net_get_peer_stats) reports smoothed RTT, packets lost, resends and bytes. A peer that sends nothing for `timeout` seconds (5 by default) is dropped, and [cw_net_on_peer](api:cw_net_on_peer) listeners hear about joins and leaves.

A datagram holds up to `CW_NET_MAX_PACKET` (1200) bytes. A single `cw_net_send` payload is limited to `CW_NET_MAX_MESSAGE` (1100) bytes.

### Large game messages

For a level or a join snapshot, use [cw_net_send_large](api:cw_net_send_large) for 1 byte through 1 MiB (`CW_NET_MAX_LARGE_MESSAGE`). Bump the game protocol id when adopting this feature so older clients cannot join. Encode portable game data and validate it before applying it. Local pointers and raw physics memory are unsuitable for the wire.

```c
/* Receiver, before polling. install_level has the cw_net_msg_fn signature. */
cw_net_on_large(session, 66, install_level, game);

/* Sender, after the handshake. */
bool queued = cw_net_send_large(session, player, 66, encoded, size);
```

The sender copies the bytes and queues consecutive reliable fragments. A successful return means queued locally. To confirm installation, have the receiver reply after validating the level. [cw_net_on_large](api:cw_net_on_large) uses a separate handler for game types 32 through 255, even for a one-byte transfer. The callback receives the complete payload once and the data is valid only during the call. Each peer has at most one partial receive buffer per reliable channel. Disconnecting or replacing the handler discards the partial message. [Save a checkpoint](#resume-a-partial-transfer) to resume after reconnecting.

The reliable queue has 4,096 sequence slots per destination, including gaps awaiting earlier acknowledgements. A fragment carries up to 1,091 data bytes. If any selected queue lacks space, a reliable broadcast returns false before adding anything. Check the destination and size, keep polling and retry once space opens. Inspect `pending_reliable` (messages including fragments), `assembling_bytes` (contiguous bytes currently received) and `large_delivered` (completed callbacks) with `cw_net_get_peer_stats`.

### Background transfers

Choose [cw_net_send_bulk](api:cw_net_send_bulk) for a join snapshot, map or replay that can arrive independently of gameplay. Use `cw_net_send_large` when later reliable events must wait for the payload. Both APIs copy the data, accept 1 byte through 1 MiB and require a matching game handler. The handshake exposes `supports_transfers` for each peer. If any recipient lacks engine support, either transfer API returns false without queuing fragments. The flag cannot tell you whether a game registered a handler.

```c
/* Receiver, before polling. install_snapshot has the cw_net_msg_fn signature. */
cw_net_on_bulk(session, 67, install_snapshot, game);

/* Sender, after the handshake. */
cw_net_peer_stats peer = cw_net_get_peer_stats(session, player);
bool queued = peer.supports_transfers &&
              cw_net_send_bulk(session, player, 67, encoded, size);
```

Background messages arrive in order relative to each other. A reliable game event can overtake them. Include a simulation tick in the snapshot so the receiver can reconcile newer events before installing it. [cw_net_on_bulk](api:cw_net_on_bulk) is independent of the normal and large handlers even for the same type. Replacing it discards partial background data for that type.

Each peer gets an independent 4,096-slot background queue and a 256-fragment receive window. Track `pending_bulk`, `bulk_assembling_bytes` and `bulk_delivered` with `cw_net_get_peer_stats`. Gameplay gets first use of each flush. Background traffic uses up to four of the sixteen packets per peer and gets the last packet when both queues stay busy. The channels share the transport and its bandwidth.

In the `unit-net` test with 18% simulated loss, a 1 MiB transfer and 120 one-byte gameplay messages, the first gameplay message arrived on tick 4 with background delivery and tick 303 with ordered delivery. The snapshot finished on ticks 353 and 303 respectively. These are virtual ticks for fixed seeds at 60 Hz. Run `node tests/websocket.mjs` with the native `unit_net` executable built to check delivery order on a local eight-client relay.

Sessions do not forward traffic between peers. With UDP, every peer connects to every other peer it plays with; through a relay, every member of a room already has a link to every other member.

### Pace snapshots on a slow uplink

For a bandwidth-limited sender, set a rate for each connected peer before
calling [cw_net_send_bulk](api:cw_net_send_bulk). This example reserves
8,000 bytes per second for other traffic on a 128,000 B/s upload with one
receiver. Divide the available rate among receivers sharing the same link.

```c
bool queued = cw_net_set_bulk_rate(session, player, 120000, 3600) &&
              cw_net_send_bulk(session, player, 67, encoded, size);
```

[cw_net_set_bulk_rate](api:cw_net_set_bulk_rate) starts with a full burst
allowance. Credit refills with virtual time in `cw_net_poll`. A background
packet needs at least `CW_NET_MAX_PACKET` bytes of credit to start and
spends its actual length, including headers and retries. Repeated flushes
at the same time share the allowance. Leave room in the burst for several
packets if the game polls infrequently. Gameplay, acknowledgments and
keepalives continue when credit runs out. Check `bulk_rate`, `bulk_burst`
and cumulative `bulk_bytes_sent` in [cw_net_get_peer_stats](api:cw_net_get_peer_stats).
Set both limits to zero to disable pacing. Reapply the policy on reconnect.

To reproduce congestion, wrap a transport in [cw_net_sim_new](api:cw_net_sim_new).

```c
cw_net_sim_desc link = {
  .seed = 27, .latency = 0.05, .jitter = 0.03,
  .bytes_per_second = 128000, .queue_bytes = 6000
};
cw_net_transport *upload = cw_net_sim_new(base, &link);
```

All destinations on this simulator share a FIFO transmitter. The byte
count includes the whole datagram currently transmitting and excludes
packets already in propagation. A packet that cannot fit is dropped.
Each duplicate competes for space. Random loss still consumes upload
time. [cw_net_sim_get_stats](api:cw_net_sim_get_stats) reports
`queued_bytes`, `peak_queued_bytes` and `congested` (part of `dropped`).
Both limits default to zero for unlimited service. Changing the rate
preserves deadlines for previously accepted packets.

The `unit-net` test transfers 1 MiB alongside 120 reliable gameplay
messages. It uses the upload above and a return path with 18% random
loss. These are deterministic virtual ticks at 60 Hz.

| Delivery | First gameplay tick | Snapshot tick | Queue drops | Retransmissions |
|---|---:|---:|---:|---:|
| Ordered | 739 | 739 | 4,020 | 4,226 |
| Background | 4 | 522 | 1,031 | 1,050 |
| Background paced at 120,000 B/s | 4 | 548 | 0 | 16 |

For rollback, run `node tests/net.mjs --only pair` with the native
`net_arena` built. The constrained run sets `CW_NET_BYTES_PER_SECOND=4000`
and `CW_NET_QUEUE_BYTES=96` per peer. Check `net.match` and `net.done`
alongside `net.sim.congested`. The arena sums queued bytes and drops across
peers and reports the largest individual queue as `net.sim.peak_queued_bytes`.

### Resume a partial transfer

When a player reconnects during a map download, keep the contiguous
prefix already received. The game decides when it is safe to reconnect
to the same source and which version of the map to request. Reserve a
reliable game message for the request and bump the game protocol ID on
both ends. The original fragment format is unchanged.

In this example, `map` is immutable for the match. Each receiving client
maintains one checkpoint for its map source. Use separate state per
source when downloading from multiple peers.

```c
enum { MAP = 70, REQUEST_MAP = 71 };
typedef struct { int source; cw_net_checkpoint *saved; } download;

static void peer_changed(cw_net_session *s, int slot, bool joined, void *user) {
  download *d = user;
  if (joined || slot != d->source) return;
  cw_net_checkpoint_free(d->saved);
  d->saved = cw_net_transfer_save(s, slot, true, MAP);
}

/* Call after verifying the source and map version on the new connection.
   Register the map handler before restoring. */
static bool request_rest(download *d, cw_net_session *s, int source) {
  d->source = source;
  if (!cw_net_transfer_request(s, source, REQUEST_MAP, d->saved)) return false;
  cw_net_checkpoint_free(d->saved);
  d->saved = NULL;
  return true;
}
```

Register `peer_changed` with [cw_net_on_peer](api:cw_net_on_peer) and the
map handler with [cw_net_on_bulk](api:cw_net_on_bulk). During a leave
callback, the peer is already disconnected but the prefix is still
available. If closing the local session yourself, call
[cw_net_transfer_save](api:cw_net_transfer_save) before freeing it.
The returned copy survives session replacement. It is local to the
process. Free unused copies with [cw_net_checkpoint_free](api:cw_net_checkpoint_free).

Register the following handler with `cw_net_on_message` on the sender.
Supply the complete original bytes, including the part already sent.

```c
typedef struct { const uint8_t *bytes; int size; } map_data;
static void request_map(cw_net_session *s, int from, const uint8_t *request,
                        int len, void *user) {
  map_data *map = user;
  /* First check the player's permission and the requested map version. */
  if (!cw_net_transfer_resume(s, from, true, MAP, map->bytes, map->size, request, len)) {
    /* Reject invalid requests. For a legitimate stale checkpoint, queue
       a full cw_net_send_bulk instead. Retry later if the queue is full. */
  }
}
```

[cw_net_transfer_request](api:cw_net_transfer_request) copies the prefix
back into an empty receiver and queues an 18-byte request. Ordinary
reliable events may still arrive while it waits. A new whole transfer
on that stream replaces the prefix. Coordinate one download at a time.
[cw_net_transfer_resume](api:cw_net_transfer_resume) checks the stream,
type, length, fragment boundary and prefix hash before queuing the rest.
A matching prefix alone cannot identify a version whose later bytes
changed. Validate the full payload before installation. Set `bulk` to
`false` on both ends and use `cw_net_on_large` for the ordered channel.

Run `node tests/websocket.mjs` after building `unit_net` to interrupt a
snapshot over a local WebSocket relay, reconnect with a match ticket
and check the restored bytes, queued fragment count and complete message.

## Authority, RPC and replication

[cw_net_attach](api:cw_net_attach) ties a session to a scene tree. Node paths on the wire are relative to the attach root, so both peers must build the same tree under it. Attaching also registers the network node types; a game that never attaches links none of that code, and a game that loads scenes containing them before attaching calls [cw_net_register_types](api:cw_net_register_types) first.

**Authority** says which player simulates a node and may change its replicated state. It is inherited from the parent, and the session root defaults to player 0. [cw_net_set_authority](api:cw_net_set_authority) is local: every peer makes the same call, except for children a `NetSpawner` creates, which carry their authority with the spawn.

**RPC**: a node method registered with `cw_node_type_add_method` becomes callable from other peers once [cw_net_rpc_config](api:cw_net_rpc_config) names it. `CW_RPC_AUTHORITY` methods are accepted only from the node's authority (others are refused and logged); `CW_RPC_ANY_PEER` methods from anyone. [cw_net_rpc](api:cw_net_rpc) calls it on every connected peer (and locally when `call_local` is set), [cw_net_rpc_to](api:cw_net_rpc_to) on one. Inside the method, [cw_net_rpc_sender](api:cw_net_rpc_sender) is the caller's slot. Arguments are reflected values; the whole call must fit in one message.

**[NetSynchronizer](node:NetSynchronizer)** replicates reflected properties of the node at `root_path` (its parent by default). The authority sends the comma-separated `properties` every `interval` seconds (0 means every poll), on the unreliable channel unless `reliable` is set; the other peers apply only updates newer than the last one they applied, and only from that node's authority.

**[NetSpawner](node:NetSpawner)** replicates creation and removal of the children of `spawn_path`. When its authority adds a child instanced from a listed `*.cwscene` (or of a listed node type), every peer creates the same child with the same name and the `spawn_properties`; freeing it frees it everywhere. Peers that join later receive every live child.

For a live child, call [cw_net_transfer_authority](api:cw_net_transfer_authority)
on the peer that owns the spawner. For example, the host can let a player
drive a spawned vehicle and take it back when the driver exits.

```c
// Run after the spawner has announced the vehicle in cw_net_poll.
bool assigned = cw_net_transfer_authority(spawner, vehicle, driver_slot);
```

A successful call sets the local owner immediately and queues a reliable
change for each connected peer. Drive the vehicle only while
`cw_net_is_authority(vehicle)` is true. Keep the spawner and child names
stable. The target must be a connected slot or the local player. The call
fails for unannounced children and callers who do not own the spawner.
The peer that owns the child can differ from the peer that owns the spawner.
Updates may pause while the transfer travels between peers. Each synchronizer
orders incoming updates separately by sender. Use matching engine versions
on all peers. Ownership of the spawner itself stays fixed.

### Hand off a static node

For a vehicle already in the same scene on every peer, slot 0 can grant
control with [cw_net_assign_authority](api:cw_net_assign_authority).
Unlike the local setter, this call announces the change to all connected
peers and sends the current assignment to late joiners.

```c
// The host receives a request from a connected driver.
bool granted = cw_net_assign_authority(vehicle, driver_slot);
// Each peer runs this check before simulating the vehicle.
if (cw_net_is_authority(vehicle)) drive(vehicle);
```

Use a stable path below the session root. Keep the root, spawners and
their ancestors fixed. For a spawned child use the spawner transfer API
above. Descendants inherit a grant until they have their own explicit
owner. Avoid mixing the local setter and network assignments on one node.
The host reclaims the node when its session detects the driver's departure.

Ownership changes travel reliably. The host updates immediately and other
peers switch when the message arrives. A synchronizer update or authority-only
RPC reaching a third peer ahead of the grant can be discarded. Coordinate
one-shot actions through the host, which already knows the assignment.
After a handoff the receiver checks the assignment generation as well as
the sender, so an old packet cannot regain validity if the same player
gets control again. The generation costs four bytes inside the message
limit. Use matching builds and a distinct game protocol identifier when
introducing this feature.

### Orbital Dispatch

[Orbital Dispatch](repo:samples/net_dispatch/main.c) runs a station and
pilot in one process. Send a launch request, observe the two copies of
the courier as its position replicates and watch a parcel appear through
`NetSpawner` when the pilot reports arrival. Both sessions use a simulated
lossy link. No relay or graphics device is needed for the recorded test.

```sh
ninja -C build/native net_dispatch
./cw test tests/playtests/dispatch.json --out out/dispatch
./cw inspect out/dispatch 360
./cw verify out/dispatch
```

At frame 360 the pilot owns the second flight and both cargo counts are
one. At frame 600 the station owns the courier and each peer has two
parcels. The [paired assertions](playtesting.md#compare-two-fields-in-a-replay)
allow a 50-unit gap between `host.x` and `pilot.x` in flight. Frames
560 through 600 require identical position, owner and cargo. During handoffs
the replay allows up to 20 consecutive frames of ownership disagreement and
six for cargo. [Measure the observed intervals](playtesting.md#measure-disagreement-in-a-recording)
before changing those limits. The
`dispatch.dropped` and `dispatch.retries` counters distinguish packet
loss from reliable retransmission. See the
[sample instructions](repo:samples/net_dispatch/README.md) for controls.

Run `node tests/dispatch.mjs` after building the sample for a 72,000-frame
test. Cargo counts stop changing at five. Each peer reports the newest
parcel serial in `host.latest` or `pilot.latest` after checking the sequence
and slot positions. This catches a missed replacement even when both counts
remain five. The longer test requires all 200 deliveries and 400 authority
changes to converge within 60 frames each on the seeded link.

## Tree snapshots

A [cw_state](api:cw_state) is the whole tree through reflection: every node's type, name, parent and child index, every writable reflected property, the tree's tick and its random state. [cw_state_load](api:cw_state_load) frees nodes the snapshot does not have, recreates the ones it has, and writes a property only when it differs, so restoring an unchanged tree costs reads only. Node identity is the node uid, and node-valued properties are remapped.

[cw_state_hash](api:cw_state_hash) covers types, structure and values (not uids, names or pointers), so it is equal on every host for equal state. Leave derived or cosmetic properties out of snapshots and hashes with [cw_state_skip_prop](api:cw_state_skip_prop), and save state a type keeps outside its reflected properties with [cw_state_type_hook](api:cw_state_type_hook). The physics nodes use that hook to save character mover state and floor outputs. Snapshots also capture the tree’s Box2D and Box3D worlds. Each solver contributes its state hash. Its raw image can contain pointers, so restore into the original tree in the same process.


When two peers disagree, [cw_state_dump](api:cw_state_dump) writes a snapshot as text, one line per node and per value, so you can diff the two.

## Rollback

[cw_rollback_new](api:cw_rollback_new) drives a tree's fixed step from inputs. Each player's input for a tick is `input_size` opaque bytes (at most 32) that the game packs: buttons, quantized axes. The typical frame:

1. The game calls [cw_rollback_advance](api:cw_rollback_advance) once per platform tick with the current time.
2. It polls the session. Received remote inputs are compared with the predictions already used; if one differs, the tree is restored to the snapshot before that tick and re-simulated up to now.
3. It asks `sample_input` for the local input of tick `T + input_delay` and sends it to every peer, redundantly, on the unreliable channel.
4. It simulates one new tick, predicting each missing remote input as that player's last received one. It stalls instead when it would run more than `max_prediction` ticks past the last fully confirmed tick, and skips a tick when it is more than one tick ahead of the remote (time sync).
5. Every confirmed state is hashed, and every `hash_interval` ticks the hashes are exchanged and compared in-band, so a desync is detected on both sides.

Inside the simulation (a node's `fixed_update`), read inputs only through [cw_rollback_input](api:cw_rollback_input), never from devices, and draw every random number from the tree's `cw_tree_rng`. The rest of the [determinism rules](guide:conventions) apply too: `cw_sin` and friends instead of libm, no clocks. Effects that should not repeat during a re-simulation (sounds, particles) check [cw_rollback_resimulating](api:cw_rollback_resimulating).

The `net_arena` sample's player shows the input side: two bytes per tick, movement bits and an aim angle.

@include samples/net_arena/main.c#player

Its peers are a tree, a session and a rollback each:

@include samples/net_arena/main.c#peer

[cw_rollback_get_stats](api:cw_rollback_get_stats) reports rollbacks, re-simulated ticks, the deepest rollback, stalls, mispredictions, desyncs (and the first desynced tick) and the wall time spent saving and re-simulating. [cw_rollback_saved_state](api:cw_rollback_saved_state) returns the snapshot of a recent tick for `cw_state_dump`. Pass `session = NULL` for local multiplayer: every player is local and `sample_input` is asked for each.

### Find the first rollback difference

Use `cw desync` to compare two confirmed histories offline. It aligns
simulation ticks even when the peers stalled or rolled back on different
frames. The native `net_arena` sample writes one JSON line per confirmed
state from tick 0 through 600. Use a fresh prefix for each run.

```sh
ninja -C build/native net_arena
mkdir -p out
run=$(mktemp -d out/peers.XXXXXX)
CW_SIMULATE=1 CW_FRAMES=800 CW_ASSETS=samples/r2d_assets \
  CW_NET_TRACE="$run/game" CW_NET_DESYNC=1 build/native/samples/net_arena
./cw desync "$run/game-A.jsonl" "$run/game-B.jsonl"
```

The command above intentionally exits 1 with `DIVERGED`. The periodic
check sees a mismatch at tick 310. The trace identifies the first changed
state at tick 301, after input tick 300. Both peers used the same inputs.
`difference.state.left` and `right` identify the path `root/Arena/P0`
and the property `ArenaPlayer.score`, with values `0` and `1`.

| `difference.reason` | Evidence | What to check |
|---|---|---|
| `input` | Peers recorded different confirmed bytes | Input scheduling, seat assignments and recording identity |
| `prediction` | Used bytes disagree with confirmed bytes | Rollback correction and resimulation |
| `state` | Inputs agree but state differs | The first differing property, tree structure, RNG, private hook or physics fingerprint |

For each affected player, `difference.inputs` gives the left and right
hex strings in `known` and `used`. The first differing field follows
snapshot order. It may be a consequence of another change in the same
tick. Node names label paths and do not affect the simulation hash.
Private state and physics expose fingerprints only.

Repeat with a new prefix and `CW_NET_NO_ROLLBACK=1` in place of
`CW_NET_DESYNC=1` to reproduce stale predictions. Omit both controls
to check a healthy pair. Success requires both traces to cover the same
complete inclusive range with matching player counts and input sizes.
The reader streams plain files and `.gz` files. An incomplete matching
prefix fails with `INVALID_TRACE`. Run `node tests/desync.mjs` to exercise
all three diagnoses.

In your own game call [cw_rollback_set_trace](api:cw_rollback_set_trace)
on each peer before the first requested tick is hashed. For example,
`cw_rollback_set_trace(rb, 280, 320, trace_line, user)` captures 41 states.
The callback receives a borrowed line, its byte length including the
newline and your user pointer. Consume or copy the bytes before returning.
A native file sink is shown above in the peer setup. Carts can forward
the bytes to a host sink. Pass a null callback to stop recording. Tracing
is off by default. Use a narrow range for large worlds, since the output
contains reflected gameplay values and raw input bytes for every tick.

### Replay a multiplayer session offline

Convert a full confirmed history starting at tick zero to a compact
replay. The file stores the fixed step, each player's bytes, the initial
state hash and a hash after every step. Recreate the starting world from
the same game data and seed. The file omits the scene itself and network
timing. The arena example above produces a 4,828-byte replay for 600 ticks.

```sh
./cw netreplay "$run/game-A.jsonl" --out "$run/inputs"
CW_SIMULATE=1 CW_FRAMES=600 CW_ASSETS=samples/r2d_assets \
  CW_NET_REPLAY="$run/inputs/game.cwr" CW_NET_TRACE="$run/replayed" \
  build/native/samples/net_arena
./cw desync "$run/game-A.jsonl" "$run/replayed-A.jsonl"
```

This runs locally without the original peers. The expected result is
601 matching states, including tick zero. To check the score fix, replace
`game-A.jsonl` with `game-B.jsonl` only in the conversion command and
use fresh output paths. The healthy game should still match A, while
`net.a.desyncs` reports disagreements with B's recorded hashes.

By default `cw netreplay` takes confirmed inputs. Its `staleTicks` counts
steps where at least one player used different bytes. Pass `--used` to
replay those actual simulation decisions instead. Both modes keep the
original hashes so a change in behavior is visible. Input accepts JSONL
or gzip. The native arena expects exactly 600 ticks. The engine API
accepts other lengths.

For your own game, pass the contents of `game.cwr` and the expected
input layout to [cw_rollback_replay_new](api:cw_rollback_replay_new).
Here each player supplies two bytes. The loader copies the data and
rejects a bad checksum, truncated recording or incompatible layout.

```c
cw_rollback *rb = cw_rollback_replay_new(tree, 2, 2, 1.0 / 60, data, bytes);
if (!rb) return false;
uint32_t steps = cw_rollback_replay_ticks(rb);
for (uint32_t i = 0; i < steps; i++) cw_rollback_advance(rb, i / 60.0);
cw_rollback_stats stats = cw_rollback_get_stats(rb);
cw_rollback_free(rb);
return stats.hashes_checked == steps + 1 && !stats.desyncs;
```

Inspect `stats.first_desync_tick` to locate a regression. For a property
comparison, attach a trace before advancing and run `cw desync` against
the source history. After the final step, further advances return zero.

### Seek and branch a multiplayer replay

To find out whether one player's decision mattered, replay the same
inputs for everyone else. Use the healthy arena trace from the example
above. Here player 0 releases all controls and aims at angle zero for one
simulation step. State 300 is the last state before this input takes effect.

```sh
echo '[{"tick":300,"player":0,"hex":"0000"}]' > "$run/edits.json"
./cw netreplay "$run/game-A.jsonl" --edits "$run/edits.json" --out "$run/branch"
CW_SIMULATE=1 CW_FRAMES=600 CW_ASSETS=samples/r2d_assets \
  CW_NET_REPLAY="$run/branch/game.cwr" CW_NET_TRACE="$run/changed" \
  build/native/samples/net_arena
./cw desync "$run/game-A.jsonl" "$run/changed-A.jsonl"
```

Expect `DIVERGED` with `difference.reason` set to `input` at state tick
301. The arena verifies the original hashes from 0 through 300 inclusive.
After that, it counts differences against the original recording separately
in `net.replay.different_states`. Check `net.done`, `net.a.desyncs` and
`net.replay.first_difference` together. An intentional change can give
`net.match=0` with zero desyncs. Convert the changed trace without edits
to make the new outcome a fully verified baseline.

Each edit replaces exactly one player's bytes at a zero-based input
tick. Supply the full input width as lowercase hexadecimal. Use one
entry per tick for a held control. The CLI sorts the entries and rejects
duplicates, unchanged inputs, invalid slots and out-of-range ticks. Up to
65,536 edits can be stored in a branch. The `CWB1` file keeps the original
inputs and hashes plus the edits so they can be undone. The ordinary
`CWR1` format is unchanged.

The native arena also accepts interactive debug commands during offline
playback. Leave `CW_NET_TRACE` unset for nonsequential inspection. This
example runs the commands after the last frame in one process.

```sh
CW_SIMULATE=1 CW_FRAMES=600 CW_ASSETS=samples/r2d_assets \
  CW_NET_REPLAY="$run/branch/game.cwr" \
  CW_DEBUG_CMDS='net_seek 303;net_seek 300;net_edit 300 0 -;net_seek 600' \
  build/native/samples/net_arena
```

The first reply shows `from=300` and `steps=3`. The arena retains
snapshots every 60 ticks as it plays. The third command removes the
override and invalidates snapshots after tick 300. The last reply should
show 601 checks and zero desyncs. Replace `-` with four hex digits to try
a different input. Other players keep their recorded decisions even if
the new world would have prompted a different reaction.

For an engine integration, create an offline replay, then call
[cw_rollback_replay_index](api:cw_rollback_replay_index) before its first
step. Tick zero is always retained. Up to 256 extra snapshots are spaced
across the recording. Choose a count that fits the scene's memory budget.
[cw_rollback_replay_get_info](api:cw_rollback_replay_get_info) reports the
retained snapshot payload, the source and cost of the last seek, and the
first changed state. The payload excludes allocator and lookup overhead.

```c
if (!cw_rollback_replay_index(rb, 9)) return false;
if (!cw_rollback_replay_seek(rb, 300)) return false;
uint8_t neutral[2] = { 0, 0 };
if (!cw_rollback_replay_edit(rb, 300, 0, neutral, sizeof neutral)) return false;
if (!cw_rollback_replay_seek(rb, 600)) return false;
cw_rollback_replay_info info = cw_rollback_replay_get_info(rb);
```

[cw_rollback_replay_seek](api:cw_rollback_replay_seek) restores a retained
state or continues forward from the cursor. During replayed steps,
`cw_rollback_resimulating` is true so games can suppress effects. Hash
and desync checks follow the cursor. The recent hash window restarts on
restore. [cw_rollback_replay_edit](api:cw_rollback_replay_edit) accepts
the current tick or a future tick. Pass `NULL, 0` to restore one original
input. Perform both operations between ticks and disable tracing before
seeking. Live network sessions reject these operations.

### Search alternative multiplayer inputs

Can the first player score two more hits by changing only aim? Record a
fresh arena match and run the [search plan](repo:tests/playtests/netsearch.json)
from the engine checkout with the native arena built.

```sh
mkdir -p out/netsearch
CW_SIMULATE=1 CW_FRAMES=800 CW_ASSETS=samples/r2d_assets \
  CW_NET_TRACE=out/netsearch/game build/native/samples/net_arena
./cw netsearch tests/playtests/netsearch.json --out out/netsearch/results
```

The arena starts with three hits. A single change at input tick 476
raises the score to four. Changing aim at 488 as well brings it to five.
Movement, trigger presses and the opponent's inputs stay fixed. This
measures the result against the recorded opponent. A live opponent
could respond differently.

Use trusted version 1 plans. Resolve `trace`, optional `exe` and optional
`build` relative to the plan. The default build is `build/native`.
The trace must cover the full match with no stale inputs.
If the engine reports a rollback replay mismatch, `cw netsearch` returns
`DIVERGED` with the first mismatched `tick`, the `actual` hash and the
`recorded` hash. Check the original build and inputs before tuning moves.

- Pick a numeric `goal.field` at the final tick. For an array, specify
  a zero-based `index`. Set a positive `improveBy` and choose `max`
  (default) or `min` for `direction`.
- Each move selects a zero-based `player`, input `ticks` and a `byte`.
  Give one array of alternatives per move. Use `add` for signed offsets
  wrapping modulo 256, `set` for absolute bytes or `xor` for button masks.
  Each alternative starts with the original input. A branch can change
  one byte per player per tick.
- `depth` limits edits per branch (default 1, maximum 8). The search
  expands the best `beam` branches (default 3, maximum 32) after each
  layer until the goal is met. `budget` limits distinct trials across
  all layers (default 128, maximum 4096). Order matters under a tight
  budget. The search can miss a better combination.

#### Check intermediate match states

To require four hits by state tick 538 while keeping the original player
alive through tick 450, add this array to the arena search plan.

```json
{
  "requirements": [
    {"tick": 450, "field": "arena.deaths", "index": 0, "max": 0},
    {"tick": 538, "field": "arena.scores", "index": 0, "min": 4}
  ]
}
```

A state tick counts completed input steps. State 0 precedes all inputs.
State 538 includes the result of input 537. The two aim changes above
give the player a fourth hit at 538 and a fifth at 550. Move the minimum
to tick 537 to see the same five-hit finish miss its deadline.

Set up to 16 requirements. Each checks a numeric field or array element
at one state tick from zero through the end of the recording. Supply
`min`, `max` or both. Bounds are inclusive. A cumulative death count
covers earlier deaths, but a health check only samples the specified tick.

The search ranks branches by fewest failed requirements, then largest
gain and then fewest edits. Success requires every check and the goal.
Compare `baselineChecks` with `best.checks` in tick order. Each includes
the observed value, pass flag and state hash. The engine repeats the
checks against the independent recording before returning the result.
If the goal fails, `best.violations` counts failed requirements.

Inspect `search.json` for every attempt and `edits.json` for the best
changes. The CLI replays `best/game.cwr` from tick zero, checks the
unchanged prefix and every input byte, then checks all state hashes in
`verified/game.cwr` against a fresh simulation. It saves the same evidence
on `GOAL_NOT_REACHED`, even if every alternative scores worse.

To use another native game, implement the [arena](repo:samples/net_arena/main.c)
debug commands `net_seek` and `net_edit` with the same JSON replies.
Support `fields`, offline `CW_NET_REPLAY` and confirmed trace output at
`CW_NET_TRACE` with suffix `-A.jsonl`. The CLI runs one simulation frame
per tick and expects one JSON line per command on stdout.

### Reconnect a rollback player

By default, when a peer leaves during play, the remaining games keep
repeating that player's last input as confirmed. To let a player return,
set `wait_for_reconnect = true` in the [cw_rollback_desc](api:cw_rollback_desc)
on **every peer** before the match. Keep the same game version, protocol
and input settings on all machines.

With recovery enabled, each connected peer predicts only up to
`max_prediction` ticks beyond the confirmed inputs. The session keeps
polling while the game stalls. On the returning machine, keep the original
tree and rollback alive. Detach outside the poll or advance call, before
freeing the dead session. While detached, `cw_rollback_advance` returns
zero and samples no inputs.

```c
// Once the game has started, disconnect the old transport.
int slot = cw_net_local_player(session);
if (cw_rollback_rebind(rb, NULL)) {
    cw_net_session_free(session);
    session = NULL;
}
```

Reconnect to the original peers with a fresh session. On a relay use
local slot -1 at creation and poll until the server assigns a slot.
For a direct connection use the original slot. While the game is detached,
poll the replacement in the network loop.

```c
cw_net_poll(replacement, now);
int assigned = cw_net_local_player(replacement);
if (assigned == slot && cw_rollback_rebind(rb, replacement)) {
    session = replacement;
    replacement = NULL;
}
```

[cw_rollback_rebind](api:cw_rollback_rebind) checks the original local
slot and protocol. The replacement must have room for a peer listener
and no other rollback handlers. A failed call leaves both sessions and
the game binding unchanged. After success, resume calling
`cw_rollback_advance` on every machine. The peers resend missing input
and correct predictions using the retained snapshots. Set a timeout in
the game if you want to abandon the match when a player cannot return.

This handles a transport interruption in a running game. Restarting a
process loses the required history. Use a trusted direct connection or
a private room that can restore the same slot. A plain relay gives out
the lowest free slot and does not authenticate a returning player.

#### Reserve a match slot

Start the relay with `node tools/cwrelay.mjs --match 2 --resume-ms 10000`
to reserve a disconnected slot for ten seconds. Use updated clients for
this mode. Without the timeout, a new connection enters the waiting pool.

Keep a borrowed pointer to the relay transport owned by the session.
After assignment, copy the ticket before freeing that session. On a new
transport, stage the request **before** connecting to the same pool.

```c
cw_net_match_ticket ticket;
if (!cw_net_relay_ticket(relay, &ticket)) return false;
// Detach and free the old session as above.
cw_net_transport *next = cw_net_relay_new(cw_net_websocket_new());
if (!cw_net_relay_resume(next, &ticket)) {
    cw_net_transport_destroy(next);
    return false;
}
// Give next to the replacement session, connect and poll for assignment.
```

The request bypasses the lobby. A ticket for a connected player, another
pool or an expired reservation causes the relay to close the connection.
Use an application timeout while waiting for assignment. After every
successful return, copy the new ticket from the replacement transport.
Keep these bearer tickets private, use encrypted WebSockets in production
and avoid logging them. Tickets travel in binary messages and are lost
when the relay restarts. Spatial worlds have a separate
[ticket-based recovery flow](#recover-a-disconnected-player).

### Cost

Rollback costs one snapshot per tick and, after a misprediction, a restore plus re-simulation of up to `max_prediction` ticks inside one frame. Both scale with the size of the rolled-back tree, so keep it to the simulation and leave cosmetics outside it. In `net_arena` (80 ms latency, 40 ms jitter, 10% loss) the peers roll back about once every four ticks, at most 8 ticks deep, and the snapshot and rollback each take a few microseconds per frame on a desktop. `CW_NET_BALLAST=N` adds N passive nodes to the simulated tree to see how the cost grows; `tests/net.mjs --only perf` prints the numbers.

### What re-simulates exactly

Character bodies (`move_and_slide`) against static and kinematic bodies, and the engine's own math, re-simulate bit-exactly in 2D and 3D.

The solver images restore velocities, sleeping islands, warm-start contact data and sensor state. The 3D snapshot also retains collision geometry and maps overlap pairs back to scene nodes by UID. Consecutive snapshots share identical collision geometry. A change to the geometry registry creates a new copy, so budget for mesh changes across the rollback window. Use [cw_state_bytes](api:cw_state_bytes) to estimate the size of a saved tick.

The `unit-net` gate rolls back 2D and 3D rigid body piles under simulated latency, jitter and loss. Each run must agree between peers, and disabling the corresponding solver image must produce divergence. A separate test restores a falling box inside an `Area3D` after deleting the box. It checks that the original overlap survives, the exit fires once, and the box lands on a triangle mesh with the same final state hash. See [Physics](guide:physics).

## The net_arena sample

[samples/net_arena](repo:samples/net_arena/main.c) is a two-player arena: players, bullets spawned and freed as they fly, scores and random respawns, all driven only by rollback inputs. Bots play both sides until a pad or the keyboard moves. It runs in three modes.

**pair** (the default, every host) runs both peers in one process over the loopback hub, each endpoint wrapped in the simulator. The left half of the screen draws peer A's world, the right half peer B's, and the bottom line compares the confirmed hash at tick 600:

@include samples/net_arena/main.c#pair

Both peers advance from the same virtual clock, so the whole match, lost packets included, is identical on every host:

@include samples/net_arena/main.c#advance

```sh
node tools/run-cart.mjs --host native --app net_arena --frames 800 --state out/net.json --shot out/net.png
```

At frame 800 both peers report the same hash at tick 600 with 0 desyncs, after roughly 200 rollbacks each and 10% of about 1600 datagrams dropped.

**udp** (native) runs one peer per process. `CW_NET_UDP` is the port to bind, `CW_NET_PEER` the other side, `CW_NET_PLAYER` the slot; the simulator still adds latency and loss on top, on the real clock:

```sh
CW_NET_UDP=40001 CW_NET_PLAYER=0 build/native/samples/net_arena &
CW_NET_UDP=40002 CW_NET_PLAYER=1 CW_NET_PEER=127.0.0.1:40001 build/native/samples/net_arena
```

**peer** joins the same WebSocket room on native and wasmcart. Start
`node tools/cwrelay.mjs` on the machine running both players. Build and
run `build/native/samples/net_arena_peer` and load
`build/cart-wgpu/carts/net_arena_peer.wasc` in a player. Both join
`ws://localhost:47731/arena`. To change the address for a native peer,
set `ARENA_ROOM` before startup. The cart build grants localhost only.

For a custom game, give the session a relay client with automatic slot
assignment. Both players must agree on a protocol number.

```c
cw_net_transport *room = cw_net_relay_new(cw_net_websocket_new());
cw_net_session *session = cw_net_session_new(&(cw_net_session_desc){ room, -1, 42, 3.0 });
if (session) cw_net_connect(session, "ws://127.0.0.1:47731/arena");
```

Use `localhost` in the URL instead of the numeric address if the cart
grants that hostname. Continue polling the session while waiting for the
relay to assign a slot. Run `node tests/websocket.mjs` after building
`unit_net` to check packet boundaries, full rooms and slot reuse without
graphics. The mixed test below needs both peer builds, the desync cart and
a running romdev host.

Native environment knobs: `CW_NET_LATENCY_MS` (80), `CW_NET_JITTER_MS` (40), `CW_NET_LOSS` (0.1). Controls that must fail: `CW_NET_NO_ROLLBACK=1` (wrong predictions stay) and `CW_NET_DESYNC=1` (one peer miscounts a score once at tick 300). Debug fields: `net.a.hash` and `net.b.hash`, `net.match`, `net.a.*` and `net.b.*` rollback stats, `net.sim.*`, and `arena.*` for the world. `net.a.trace` holds the confirmed hash at 16 ticks, for bisecting where two runs part.

## How it is tested

- `unit-net` ([tests/unit/test_net.c](repo:tests/unit/test_net.c)): exactly-once in-order delivery over a lossy simulated network, a refused protocol, snapshots (structure, values, private state, a host-stable hash), RPC and replication, and rollback with a no-rollback control that must desync.
  The mesh test runs 2, 4 and 8 players for 720 virtual frames with seeded latency, jitter, duplication and 10–20% packet loss. Every peer must match an all-local simulation at ticks 100, 200, 300 and 400. The two-player case starts with 35 ticks of input delay to force a resend larger than one message at 32 bytes per input. The other cases use zero input delay and must exercise prediction corrections. These are in-process correctness checks. They do not measure relay throughput.
- `net-arena`: the pair mode on every host. Fields must match native exactly; the control disables rollback and must diverge.
- `net` ([tests/net.mjs](repo:tests/net.mjs)): native to native over UDP, native to cart over WebSocket, and cart to cart through `tools/cwrelay.mjs` on romdev, wasmcart-native and two carts in one Chromium page. The controls (an injected desync on every transport, rollback disabled over UDP) must be caught.

```sh
node tests/gate.mjs net-arena
node tests/net.mjs --only pair,udp,mixed
```

See [Testing](guide:testing) for how gates and controls work.

## Measure relay delivery

Run `node tools/bench-relay.mjs 2 8 32 128 256 512 1024` with Node 24.
Large runs need at least two open sockets per client. Each run uses an
ephemeral loopback port. After connection, every client sends one 32-byte
message per round for 60 rounds. Each round waits for all other members
of each room to receive the correct room, sender and sequence. The report
checks the relay's forwarded message and byte counts against the receivers.

At 1,024 clients in 128 rooms of eight, a development run delivered 430,080
messages at 26,965 incoming messages per second. The 95th percentile for a
complete round was 40.65 ms. CPU time and RSS include the Node clients.
This measures local fan-out across rooms. It cannot predict internet
latency, single-room scaling or standalone relay resource use. For rollback
under packet loss, run `node tests/net.mjs --only pair,udp,perf` on a test lane.

## Spatial worlds

Run `node tools/cwrelay.mjs --world --slots 5000` on a trusted test network.
Each URL path is one world. Connect directly using [cw_net_websocket_new](api:cw_net_websocket_new).
Use a separate port if you also run the eight-player rollback relay. The
world protocol carries snapshots independently of the mesh session.

After opening a link, poll it each frame. On `CW_WORLD_WELCOME`, save the
assigned ID and publish your first position. Choose a cell size in game
units, then use floor division for both coordinates, including negatives.
Send complete snapshots on movement or state changes. For example, the
following sends a three-byte appearance and animation state.

```c
uint8_t state[] = { outfit, animation, facing };
bool sent = cw_net_world_send(socket, link, cell_x, cell_y, state, sizeof state);
```

Pass each message to [cw_net_world_decode](api:cw_net_world_decode). An
`UPDATE` creates or replaces a neighbor by ID. Copy any state you need
before polling again. A `LEAVE` removes that neighbor. Clear all neighbors
on disconnect. By default a reconnect gets a fresh ID.

The relay indexes signed 16-bit cells. Players in the same or any of the
eight adjacent cells receive each other's latest state, including when
they first move into range. Each snapshot carries up to 1,191 game bytes.
By default the server assigns IDs and trusts client coordinates and state.
Enable server rules below to control movement and ownership.
Delivery cost grows with local density and becomes quadratic if everyone
occupies one cell.

### Group spatial updates

Add `?batch=1` to a spatial WebSocket URL, or use
`?spectate=1&batch=1` for a camera. This option applies per connection.
Players in the same room can choose independently. Repeat the option
on reconnect. Both client-published and server-authoritative worlds support
grouping, with or without deltas.

Use [cw_net_world_unpack](api:cw_net_world_unpack) for every transport
MESSAGE on that link, including the handshake. It returns one event for
an ordinary packet and several for a group. For example, inside your
transport poll loop, with game-specific handlers for each event and error

```c
if (packet.type == CW_NET_EV_MESSAGE) {
    cw_world_event events[CW_WORLD_BATCH_MAX];
    int n = cw_net_world_unpack(&packet, events, CW_WORLD_BATCH_MAX);
    if (n < 0) {
        reconnect_world();
        break;
    }
    for (int i = 0; i < n; ++i) handle_world_event(&events[i]);
}
```

Apply each event in order before polling again. Data pointers borrow
the incoming packet. On a malformed packet or insufficient capacity,
discard all output and reconnect for a fresh baseline. The single-event
decoder rejects groups.

The relay collects UPDATE, LEAVE, DELTA and SELF events for at most one
event-loop turn. It flushes before control messages, including SYNCED.
Single events still travel directly. Groups start with byte 11 followed
by repeated little-endian 16-bit lengths and complete original events.
The 1,200-byte limit includes all lengths and headers. Grouping reduces
WebSocket dispatch overhead. It preserves the number of logical updates
and can add payload bytes.

### Compact groups

With v0.191.0 or later on the client, request `?batch=2` to share one
header across consecutive equal-size updates or deltas. Use
`?spectate=1&batch=2` for a camera. A link can receive individual events,
ordinary groups and compact groups in order. Call `cw_net_world_unpack`
for all three. Clients using `?batch=1` keep the original wire format.

Byte 12 identifies a group of updates and 13 a group of deltas. The next
two bytes give the little-endian body length. Each body starts with the
original four-byte sender ID and retains all data following that ID.
Only the kind byte is omitted. The packet contains at least two bodies of
at least eight bytes each and ends exactly on a body boundary. For example,
133 deltas with one changed byte each fill one 1,200-byte packet. Every
delta retains its own offset and snapshot size. A change of kind or size
flushes a compact group before the next event.

### Run multiplayer checks from a plan

Use `cw netbench` to run repeatable loopback trials from a checkout or
desktop SDK. Node 24 starts a separate relay for each arena, authority
or world trial. Rollback runs in one process by default. Set `transport`
to `"udp"` to give each player a separate native process. There is
no external server to configure. To inspect the version 1 schema or
preview the commands without opening any sockets, run

```sh
./cw capabilities netbench
./cw netbench netbench.json --dry-run
```

Save the following as `netbench.json` in the working directory, or copy
the [example plan](repo:tests/playtests/netbench.json). Choose limits for
the machine that will run the test.

```json
{
  "version": 1,
  "workload": "arena",
  "players": 32,
  "rounds": 24,
  "trials": 3,
  "limits": {"moveP95Ms": 80, "relayMiB": 256}
}
```

Run a baseline, compare a change and check different limits offline.
Use fresh output directories for live measurements.

```sh
./cw netbench --out out/before
./cw netbench --against out/before --out out/after
./cw netbench --against out/after --offline
```

Choose one workload per plan. All require `version`, `workload`,
`players` and `rounds`. Set `trials` to 1–20 sequential runs (default 1).
The optional `limits` object accepts nonnegative upper bounds.

| Workload | Settings | Additional limits |
|---|---|---|
| [rollback](#measure-rollback-cost-and-input-delay) | 2–8 players, 720–3,600 frames. Choose `transport` (`loopback` by default or `udp`), `lossPercent` (0–20, default 10) and `delayTicks` (0–4, default 0). [Set latency, jitter, duplication and seed](#simulate-network-conditions). | Local and confirmed input latency, prediction depth, correction and simulation costs, bandwidth and memory. |
| [arena](#check-movement-and-scoring-under-load) | 2–1,024 players, 8–256 moves. Checks the pickup race after each move. | `relayCores`, `moveP95Ms`, `syncP95Ms`, `ackP95Ms`, `ruleP95Ms` and their p99 equivalents |
| [authority](#split-simulated-clients-across-threads) | 2–1,024 players, 1–1,000 rounds. Optional `workers` (1–16, at most one per player) and `ratePerPlayer` (1–120 for up to 90 seconds or 0 to wait each round). | `relayCores`, `superseded`, p95 and p99 for rules, acknowledgements and last delivery. Paced runs add state age and send lag. Unpaced runs add `roundP95Ms`. |
| [world](#measure-delivery-latency) | 2–5,000 players, 1–100 rounds. Optional `spectators`, `delta`, `recover`, `dense` and total `inputsPerSecond` (0 for unpaced or a rate giving under 65 seconds). Total connections are limited to 5,000 or 512 when dense. | `lastRecipientP95Ms`, `lastRecipientP99Ms`, `relayCores` and, with recovery, `recoveryMs` |

For authority and world, `encoding` accepts `plain`, `batch` or `compact`
(default). Flags default to false, workers to one and rates and spectators
to zero. The three relay workloads support `relayCpuMs`, `clientCpuMs`, `relayMiB`,
`clientMiB` and `outputMBps`. CPU time covers the timed workload.
Memory is end-of-run RSS. Output is application payload bytes per second
divided by one million, excluding transport headers.

The JSON reply has individual `trials` with counts and metrics, a
`median` per metric and all `violations`. A single trial over budget
returns `NETWORK_BUDGET` and exit 1, even when the median passes.
`complete` means every trial finished. Inspect `violations[].trial`
(zero based) and the corresponding `trial-N.json` in `dir`. A driver
failure returns `NETBENCH_FAILED` with the log and completed trial count.

`--against DIR` verifies each raw report against the saved hashes and
requires identical settings except for limits. It returns the median
values before and after plus `change` (after minus before). With
`--offline`, the command recomputes the original metrics and applies
the current plan's limits without running clients or writing files.
Keep the manifest and raw files together. A changed trial returns
`ARTIFACT_CHANGED`. To reproduce a run, pass its saved `plan.json`.
Configure the plan path under `commands.netbench.plan` with
[command defaults](playtesting.md#share-command-defaults-across-a-project).

Try the [5,000-player plan](repo:benchmarks/authority/world-5000/plan.json)
without opening sockets. In the checkout run

```sh
dir=benchmarks/authority/world-5000
./cw netbench "$dir/plan.json" --against "$dir" --offline
```

One Linux loopback trial with Node 24.16.0 on a Ryzen AI 9 HX 370
delivered 391,540 neighbor updates from 50,000 inputs at 9,000 inputs
per second. The last recipient saw each update within 1.014 ms at p95.
The separate recovery test reconnected 1,250 clients in 208 ms. This
spatial test sends only to nearby players. To repeat it live, allow
enough file descriptors for 5,000 connections in each process.

#### Simulate network conditions

Save this as `noisy.json` and run `./cw netbench noisy.json --out out/noisy`.
To repeat the same packet decisions, keep the seed and the virtual loopback
transport. Set `"transport": "udp"` to include socket delivery and process
scheduling, which can vary between trials.

```json
{
  "version": 1, "workload": "rollback", "players": 8, "rounds": 720,
  "latencyMs": 25, "jitterMs": 100, "lossPercent": 15,
  "duplicatePercent": 20, "networkSeed": 42, "trials": 2
}
```

| Integer setting | Range | Default | Effect |
|---|---|---|---|
| `latencyMs` | 0–200 | 55 | Fixed one-way delay before delivery |
| `jitterMs` | 0–200 | 45 | Up to this much additional random delay for each packet or copy |
| `duplicatePercent` | 0–100 | 5 | Chance that a surviving packet gets one extra copy |
| `networkSeed` | 1–2147483640 | 712 | First peer's simulator seed, incremented by peer index |

The simulation leaves gameplay inputs unchanged. Check `trials[].counts`
for original packets, drops (`dropped`) and extra copies (`duplicated`).
Each raw trial records `conditions` and individual peer totals. Older
reports work with the defaults and omit copy counts. Use matching settings
with `--against`, including the seed. Compare different profiles separately.

For a clean control set latency, jitter, loss and duplication to zero.
With enough input delay the game may need no corrections. At the other
extreme, a peer can exhaust the default 16-tick prediction window. A live trial
that confirms fewer than 75% of the requested ticks fails. Inspect
`failure.verified`, `failure.stalls` and `failure.syncWaits` for that peer.

#### Tune rollback delay and prediction

Use `--tune` to try up to 16 distinct `delay/window` pairs on the same
network profile. Each pair overrides `delayTicks` (0–4) and
`maxPredictionTicks` (8–48, benchmark default 16). Both values count
60 Hz ticks. Increasing the window retains more snapshots and can
increase the cost of replaying predicted inputs. Increasing input delay
postpones the local response.

This [eight-player plan](repo:benchmarks/rollback/high-jitter/plan.json)
requires zero prediction stalls. Check the recorded trials offline, then
repeat the sweep on your machine.

```sh
dir=benchmarks/rollback/high-jitter
pairs=0/16,0/20,0/23,0/24,4/16
./cw netbench "$dir/plan.json" --tune "$pairs" --against "$dir" --offline
./cw netbench "$dir/plan.json" --tune "$pairs" --out out/tuned
```

Each [recorded result](repo:benchmarks/rollback/high-jitter/tuning.json)
covers two 720-frame virtual loopback trials with 200 ms one-way latency,
up to 200 ms extra jitter, 1% loss and 10% duplication. The table shows
median totals across all peers per trial.

| Delay | Window | Prediction stalls | Resimulated ticks |
|---:|---:|---:|---:|
| 0 | 16 | 1,267 | 12,895 |
| 0 | 20 | 322 | 19,256 |
| 0 | 23 | 1 | 19,843 |
| 0 | 24 | 0 | 19,684 |
| 4 | 16 | 348 | 13,868 |

Only 0/24 passed. The 0/16 run also failed to confirm enough ticks.
For a heavier game, budget `resimTicks`, `advanceP99Ms` and `peakMiB`
alongside `stalls`. Use `--dry-run` to check total trials before a
paced UDP sweep. Each candidate runs the full trial count.

The command selects the lowest delay and then the smallest window among
candidates passing every limit in every trial. A peer that confirms fewer
than 75% of ticks or checks fewer than 30 hashes per opponent on average
disqualifies that candidate. A reference mismatch stops the sweep.
If none qualifies, `NETWORK_BUDGET` includes each candidate's failures
and violations. Change limits and use `--offline` to rank the saved trials
again. The command checks each trial file and recomputes the decision.

Save `recommendation.plan` to run the winner alone. To try it in a game,
set `cw_rollback_desc.input_delay` and `cw_rollback_desc.max_prediction`
on every peer, then measure the game's own simulation and snapshot costs.
The benchmark uses a small mover scene and never edits your game.

#### Measure rollback cost and input delay

Run two to eight peers in a full mesh on a virtual 60 Hz clock. The
[native fixture](repo:tests/unit/bench_rollback.c) uses the engine's
rollback implementation, snapshots and session packets. Each peer
moves one node per player with seeded random impulses. A separate all-local
run supplies a reference hash for every tick. Each peer must match
every confirmed tick through its own last confirmed state. A mismatch
stops the run. Read `failure.peer`, `failure.tick`, `failure.expected` and
`failure.actual` in the CLI error for the first reported divergence. The
two hashes describe the reference and observed states at that tick.

From a source build, compile the fixture once. A desktop SDK builds
the same bundled C sources in a temporary project for each trial.
The offline check needs only the saved JSON files.

```sh
ninja -C build/native bench_rollback
dir=benchmarks/rollback/eight-delay-0
./cw netbench "$dir/plan.json" --against "$dir" --offline
./cw netbench "$dir/plan.json" --against "$dir" --out out/mesh
```

Compare [immediate input](repo:benchmarks/rollback/eight-delay-0/plan.json)
with [four ticks of delay](repo:benchmarks/rollback/eight-delay-4/plan.json).
These are medians of three Linux Release trials on a Ryzen AI 9 HX 370.
Each trial ran 3,600 frames with 55 ms simulated one-way latency, up to
45 ms extra jitter, 10% loss and 5% duplication. Packets carry 32-byte
inputs. No peer reported a desync or exhausted its prediction window.

| Measurement | Immediate | Four ticks |
|---|---:|---:|
| Verified ticks common to all peers | 3,511 | 3,521 |
| Local application p99, virtual ms | 0 | 83.33 |
| All peers confirmed p99, virtual ms | 166.67 | 166.67 |
| Prediction depth p99, ticks | 8 | 4 |
| Corrections across peers | 6,848 | 5,801 |
| Ticks simulated again | 37,890 | 10,871 |
| Peer advance p99, wall ms | 0.0230 | 0.0135 |
| Aggregate mesh CPU ms | 214.53 | 157.84 |
| Peak process memory MiB | 20.97 | 21.14 |
| Aggregate outbound MB/s | 1.285 | 1.287 |

Four ticks reduced correction work but delayed local response. A peer
can also wait a frame to keep in sync. Zero means the simulation used
the input on the sampling step. Display and controller latency, physical
networks and full game physics are outside this test.

Use these upper bounds in `limits`. Each applies to one trial at a time.

- `localApplyP95Ms` and `localApplyP99Ms` measure virtual time from
  sampling to the first local simulation step using that input.
  `confirmationP95Ms` and `confirmationP99Ms` end when every peer has
  verified that state. Both use the same inputs through the last common
  tick. Check `counts.inputs` and `counts.commonTicks` for the sample size.
- `advanceP95Ms` and `advanceP99Ms` measure one peer's advance in wall
  time, including networking and corrections. `meshCpuMs` includes all
  peers and reference comparisons. Reference generation and startup are
  excluded. `peakMiB` covers the entire native process, including the reference.
- `predictionP99Ticks` measures simulated ticks beyond confirmation.
  `maxDepth` is the deepest actual rollback. `stalls` counts exhausted
  prediction windows separately from `counts.syncWaits`.
- `rollbackMs` sums restore and resimulation time. `saveMs` sums
  snapshot time and can overlap resimulation. `resimTicks` counts
  repeated simulation ticks across peers.
- `outputMBps` divides bytes submitted by all sessions, including packet
  headers and retransmissions, by virtual seconds and one million.
  Simulated drops happen after submission.

For a failure example set `limits.localApplyP99Ms` to 50 and recheck
both recordings offline. Only the delayed plan exceeds that budget.
Use `--against` for identical workload settings. When changing delay,
evaluate the plans separately.

#### Run rollback over local UDP

Use [the eight-player UDP plan](repo:benchmarks/rollback/eight-udp/plan.json)
to include process scheduling and real sockets. Each player binds an
ephemeral IPv4 port on 127.0.0.1 with `cw_net_udp_loopback_new(0)`. The
coordinator shares ports, schedules one step per player at 60 Hz and
waits for every step to finish. Players exchange session traffic only
over UDP. Each process has its own local reference. Inspect
`peers[i].receivedByPeer[j]` in a trial file for the number of session
packets player i received from player j. Every direction must carry traffic.

```sh
dir=benchmarks/rollback/eight-udp
./cw netbench "$dir/plan.json" --against "$dir" --offline
./cw netbench "$dir/plan.json" --against "$dir" --out out/udp
```

For a shorter live run, save this plan and run `cw netbench` on it.

```json
{
  "version": 1, "workload": "rollback", "transport": "udp",
  "players": 8, "rounds": 720, "lossPercent": 10,
  "limits": {"wallConfirmationP99Ms": 300, "stalls": 0}
}
```

The UDP plan keeps the same simulated latency, jitter and duplication.
`wallConfirmationP95Ms` and `wallConfirmationP99Ms` time the interval from
dispatching an input's sampling step to receiving the last verification
for its applied state. These include the frame barrier and scheduling.
`startLagP99Ms` measures how late the coordinator started frames relative
to the 60 Hz schedule. CPU time sums child processes and includes their
reporting overhead. Memory sums their individual peak resident sizes,
which can count shared pages more than once. Both exclude Node.

Across three 60-second Linux Release trials on a Ryzen AI 9 HX 370,
the eight players confirmed 84,544 inputs with zero desyncs or prediction
stalls. The plan used 10% simulated loss and immediate local input.
These are medians across the three trials.

| Measurement | Eight local processes |
|---|---:|
| All players confirmed p99, elapsed ms | 166.68 |
| Frame start lag p99, ms | 1.15 |
| Peer advance p99, ms | 0.208 |
| Aggregate child CPU seconds | 4.26 |
| Sum of process peaks, MiB | 126.42 |
| Aggregate outbound MB/s | 1.220 |
| Session packets received | 191,731 |

Use these numbers for local regression checks. The shared clock and
simulated impairment leave independent client clocks, internet routing
and real player devices untested. Baselines require matching transports.
Plans and recordings from v0.287 default to in-process loopback.

#### Check authoritative simulation latency

Run the [512-player plan](repo:benchmarks/authority/paced-512/plan.json)
against the recorded trials or repeat it locally.

```sh
dir=benchmarks/authority/paced-512
./cw netbench "$dir/plan.json" --against "$dir" --offline
./cw netbench "$dir/plan.json" --against "$dir" --out out/players
```

Use `ruleP95Ms` and `ruleP99Ms` to budget the server rule step.
`ackP95Ms` and `ackP99Ms` measure the sender's acknowledgement.
`lastRecipientP95Ms` and `lastRecipientP99Ms` count time until the
last client received the update. These delivery metrics cover consumed
commands. Set `superseded` to zero if every input must be consumed.

With `ratePerPlayer` set above zero, `ageP95Ms` and `ageP99Ms` start
at each scheduled input time and include the wait for a subsequent
update if that input was superseded. `sendLagP95Ms` and `sendLagP99Ms`
track how late the load generator started each round. Add `relayCores`
to limit average relay CPU use. For example, add this property to
a copy of the plan and repeat the offline check.

```sh
jq '.limits={ageP99Ms:54,superseded:0,relayCores:0.5}' "$dir/plan.json" > paced.json
./cw netbench paced.json --against "$dir" --offline
```

The median state age p99 was 52.99 ms. The first trial reached 54.49 ms,
so that example returns `NETWORK_BUDGET` for trial zero. The other two
trials passed. The three runs used 512 clients, four workers and 120
rounds at 30 inputs per player per second. Each consumed 61,440 commands
and delivered 31,395,840 neighbor updates. Median rule p99 was 0.295 ms,
acknowledgement p99 was 45.91 ms and last delivery p99 was 52.30 ms.
The relay used 0.324 cores, 114.16 MiB RSS and 104.76 MB/s of outgoing
application data at the median. The trials ran on Linux with Node 24.16.0
and a Ryzen AI 9 HX 370. The rule increments counters. Remote clients
and game physics need separate measurements.

### Budget relay CPU and tail latency

Use the [three-trial plan](repo:benchmarks/authority/world-5000/repeated/plan.json)
to measure the same workload repeatedly. Recalculate the published numbers
without opening sockets or substitute a local plan with stricter limits.

```sh
dir=benchmarks/authority/world-5000/repeated
./cw netbench "$dir/plan.json" --against "$dir" --offline
# Linux loopback with enough file descriptors for the client and relay
(ulimit -Sn 16384 && ./cw netbench "$dir/plan.json" --against "$dir" --out out/world)
```

Set `limits.relayCores` to cap average relay CPU use per trial. The
measurement divides relay process CPU milliseconds by elapsed milliseconds
during delivery. A value of 0.25 means a quarter of one core on average.
Set `limits.lastRecipientP99Ms` to bound the 99th percentile of the time
from each send to its last intended recipient. Each limit applies to
every trial, even when the median passes.

On Linux with Node 24.16.0 and a Ryzen AI 9 HX 370, three trials delivered
391,540 neighbor updates each at 8,999–9,003 inputs per second. The table
shows the median of the three measurements for each metric.

| Relay cores | Relay RSS | Payload sent | Last recipient p95 | Last recipient p99 | Reconnect 1,250 clients |
|---:|---:|---:|---:|---:|---:|
| 0.222 | 225.36 MiB | 2.618 MB/s | 1.003 ms | 1.433 ms | 200.2 ms |

The slowest observed delivery took 5.891 ms. Each trial ran for about
5.56 seconds. The relay forwarded inputs to neighbors on loopback.
WAN delays, gameplay simulation and the separate client process are
outside the relay CPU figure. Recovery runs after delivery.

### Server-authoritative worlds

When players compete for a pickup, the server should decide who gets it.
The [four-player arena test](testing.md#grade-a-multiplayer-arena)
runs a shared match with native C and Godot clients. Its
[native peer](repo:tests/agent-arena/native/peer.c) demonstrates ticket
rotation, server acknowledgments and reading the recovered scoreboard
before submitting another input.

Try a two-direction race on a trusted network from the engine checkout.

```sh
node tools/cwrelay.mjs --world --authority tools/arena-rules.mjs --hz 30 --slots 8 --spectators 2 --resume-ms 10000 --delta
```

Connect to `ws://127.0.0.1:47731/race` using the spatial WebSocket transport.
Answer `CW_WORLD_READY` as described [below](#recover-a-disconnected-player).
On `CW_WORLD_PLAYER`, save your ID and any ticket. Process neighbor updates
even before your first `CW_WORLD_SELF`. Each SELF has your current cell,
game bytes, server tick and most recently consumed input sequence (zero
at spawn). Apply it to your own snapshot with [cw_net_world_apply](api:cw_net_world_apply).
In this game byte zero is your score and byte one is the signed pickup cell.
Rebuild clients against the updated header because `cw_world_event` grew.

Send controls with [cw_net_world_input](api:cw_net_world_input). The sample
accepts 1 for right and 2 for left. Send at the simulation rate while moving.
Starting with a per-player `uint32_t sequence = 0`, one move looks like this.

```c
uint8_t move = 1;
if (sequence < UINT32_MAX && cw_net_world_input(socket, link, sequence + 1, &move, 1))
    ++sequence;
```

Each step takes the highest new sequence received per player. Earlier
commands are superseded. Use absolute controls of up to 256 bytes.
Duplicates and old sequences are ignored. Sequences never wrap, so start
a fresh player before exhaustion. Do not call `cw_net_world_send` on this
link. The server chooses the sender from the connection and accepts only
input packets. It sends SELF on state changes and consumed commands,
including moves clipped at a boundary. Neighbor and camera updates use
the usual spatial protocol. On resume expect SELF in place of RESTORE,
reset your counter to its sequence and wait for SYNCED. Disconnect drops
pending input. The server continues simulating retained players.

To write your own rules, export a synchronous default factory from a
trusted local ES module. The relay calls it once per room. Return an
object with two methods.

- `spawn(id)` returns mutable state with signed 16-bit integer cells `x`
  and `y` and optional public `data` (a Uint8Array of up to 1,183 bytes).
  Other properties stay on the server.
- `step(players, tick, dt)` mutates each player's `state` in place and
  returns nothing. Players arrive in join order with `id`, `online`, `state`
  and `input` (Buffer or null). Validate command contents in your rules.
  Tick is an unsigned 32-bit step count. The fixed interval is 1 / Hz
  seconds, with 1–120 Hz supported and at most four catch-up steps per turn.

The example awards ties in join order. Change the rule if your game needs
a different tie breaker. Rules run in the relay process with its privileges.
Use only operator-provided modules. This sample uses plaintext WebSockets
and in-memory rooms without accounts or persistent saves.

#### Check movement and scoring under load

Run the [pickup race](repo:tools/arena-rules.mjs) through a 30 Hz relay
in a separate process. From an engine checkout or the SDK directory, use

```sh
node tools/bench-arena.mjs 32 24
node tools/bench-arena.mjs 128 24
node tools/bench-arena.mjs 512 24
node tools/bench-arena.mjs 1024 24
```

Choose 2–1,024 players and 8–256 moves. Two groups pursue opposite
pickup locations and exchange roles every eight moves. Every fifth
player holds the center. Each client applies full snapshots, departures
and deltas to its local scoreboard over an ordered WebSocket.

After every player receives an acknowledgement, the clients send a
neutral command. Its reply follows all updates from the previous move.
The checker reconstructs positions and scores from the controls, the
server tick of each acknowledgement and the join order for ties. It
checks each player's view of each other player and itself, including
who should have disappeared. One wrong score or stale neighbor fails
the run. At 1,024 players and 24 moves that gives 25,165,824 checks.

`ackMs` measures individual acknowledgements. `moveMs` times the whole
group from its first send until the last acknowledgement. `syncMs`
times the neutral round separately. CPU, elapsed time and bandwidth
include neutral rounds and validation. Setup traffic is excluded.

These v0.244.0 measurements are medians of three loopback runs per size on Linux, Node 24.16.0,
Ryzen AI 9 HX 370. P95 columns use the median of the three p95 values.
The client process handles every socket on one event loop. The rules
run at 30 Hz, but each group waits for both replies before its next
move. At 1,024 clients even the first set of replies took over 200 ms
at p95. This workload cannot establish real-time multiplayer capacity.

| Players | Move p95 ms | Sync p95 ms | Rule p95 ms | Relay CPU ms | Relay MiB | Input kB/s | Output MB/s |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 32 | 34.7 | 33.8 | 0.035 | 107 | 69 | 5.83 | 0.153 |
| 128 | 36.2 | 31.6 | 0.064 | 217 | 76 | 23.3 | 2.25 |
| 512 | 69.6 | 37.8 | 0.073 | 760 | 115 | 62.0 | 22.4 |
| 1,024 | 232.3 | 45.9 | 0.055 | 2,396 | 187 | 44.8 | 30.7 |

The relay now compares overlapping cells directly when players move.
Previously it built two sets of neighbors per move. With the previous
relay at `3acefbc1`, CPU milliseconds per million neighbor deliveries
were 203 at 512 players and 164 at 1,024. The new relay measured 153
and 120 respectively. Each value is a median of per-run ratios.
Inputs sometimes arrived on different ticks, changing the winners and
delivery counts. We ran the previous relay first, then the new one.
See [all 24 reports](repo:benchmarks/authority/arena.jsonl) and run
`node benchmarks/authority/check.mjs` from the checkout to check the
counts and recalculate the summaries.

#### Check arena tail latency

These Linux loopback runs used Node 24.16.0 on a Ryzen AI 9 HX 370.
Each row shows the median of three trials with 120 moves per player.
Times are milliseconds. Relay RSS is measured at the end of each trial.
Output counts application payload bytes received by the clients.

| Players | Move p95 | Move p99 | Ack p99 | Sync p99 | Rule p99 | Relay cores | Relay MiB | Output MB/s |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| [32](repo:benchmarks/authority/arena-32/plan.json) | 34.43 | 34.61 | 34.36 | 34.09 | 0.043 | 0.034 | 73.3 | 0.15 |
| [128](repo:benchmarks/authority/arena-128/plan.json) | 35.47 | 36.05 | 35.23 | 33.49 | 0.057 | 0.083 | 82.4 | 2.23 |
| [512](repo:benchmarks/authority/arena-512/plan.json) | 52.15 | 55.17 | 49.78 | 23.83 | 0.115 | 0.380 | 130.7 | 33.22 |
| [1,024](repo:benchmarks/authority/arena-1024/plan.json) | 118.09 | 122.87 | 110.89 | 43.87 | 0.111 | 0.688 | 188.3 | 66.41 |

At 1,024 players each trial checked 125,829,120 scoreboard entries.
The pickup rule itself took 0.111 ms at p99. The group waited 122.87 ms
at p99 for movement acknowledgements. This includes the wait for a tick,
relay processing, delivery and the client event loop. The separate sync
round adds time before the next move. The batch result does not establish
30 moves per second per player or predict internet latency.

Use the recorded plans to check all four sizes without opening sockets.

```sh
for players in 32 128 512 1024; do
  dir=benchmarks/authority/arena-$players
  ./cw netbench "$dir/plan.json" --against "$dir" --offline
done
```

To set a budget, copy a plan and change `limits`. For example,
`{"moveP99Ms":40,"syncP99Ms":40,"ackP99Ms":40,"ruleP99Ms":1,"relayCores":0.25}`
checks every trial. Percentiles use nearest rank. Below 100 samples
p99 equals the maximum. Older recordings with only p95 still work for
p95 budgets. A p99 check requires a new recording. Comparisons include
only metrics available in both runs.

#### Limit pickup race costs

Set limits for the machine and player count you intend to support.
For example, to run all checks before deciding whether to fail CI, use

```sh
node tools/bench-arena.mjs 32 24 --max-move-ms 80 --max-rule-ms 2 --max-relay-mib 256
```

Each option accepts a positive finite number. Omit any limit to leave
that metric unrestricted. The limits apply to these measurements.

| Option | Measured value |
|---|---|
| `--max-move-ms` | `moveMs.p95` from the first send to the last player's acknowledgement |
| `--max-rule-ms` | `ruleStepMs.p95` for the server's simulation work per tick |
| `--max-relay-mib` | `relayRssBytes` divided by 1,048,576 at the end of the run |

The report retains its timings and gameplay counts on a budget failure.
The command exits 1 with `ok: false` and lists each exceeded limit in
`violations` with its key, measured value and limit. Memory is a final
sample. A higher transient peak can go undetected.

#### Separate client and relay costs

The pickup race stores each simulated player's visible positions, scores
and target in reusable arrays. Previously the client held on to packet
buffers and allocated an object per snapshot. On the server, the relay
now writes the WebSocket header and payload into one buffer and skips the
shared frame cache for groups assembled for just one socket.

From a checkout with the v0.244.0 tag, run the following with Node 24.
The first command runs 16 matches. The second checks the published
reports offline.

```sh
node benchmarks/authority/compare.mjs > local-races.jsonl
node benchmarks/authority/check.mjs
```

To summarize a local series instead, pass its file path to the checker.
The final four summaries use your series. Earlier summaries cover the
historical counter and race checks.

```sh
node benchmarks/authority/check.mjs local-races.jsonl
```

We ran two series on Linux with Node 24.16.0 and a Ryzen AI 9 HX 370.
Each configuration ran eight times, twice in each running order position.
Each match checked 25,165,824 observations across 1,024 players and 24
moves. All columns give medians across the eight reports per configuration.
Memory is the client process's resident size at the end of the run.
Relay cost divides CPU milliseconds by millions of neighbor deliveries
within each run.

| Configuration | Move p95 ms | Client MiB | Client CPU ms | Relay CPU ms | Relay cost |
|---|---:|---:|---:|---:|---:|
| v0.244.0 | 227.6 | 1,230 | 7,763 | 2,531 | 124.7 |
| Reusable client storage only | 123.6 | 326 | 1,923 | 2,354 | 113.5 |
| Relay framing only | 224.9 | 1,164 | 7,655 | 2,329 | 114.3 |
| Both changes | 112.3 | 325 | 2,088 | 2,130 | 102.8 |

Most of the latency improvement came from the simulated clients. The
relay change alone reduced median CPU cost per million deliveries by
about 8% with the original clients. Inputs can cross tick boundaries,
changing winners and message counts. These measurements include the
cost of driving every socket from one client thread on loopback.
See the [first series](repo:benchmarks/authority/storage.jsonl) and
[repeat](repo:benchmarks/authority/repeat.jsonl) for all reports.

#### Measure dense authoritative rooms

Run `node tools/bench-authority.mjs 128 90` for 128 players in one cell
over 90 rounds. A separate relay process runs a 30 Hz counter simulation
with 32-byte states and delta encoding. Each round waits for every player
to receive its own acknowledgement and reconstruct every neighbor's
counter. The reported p95 round time includes client processing and the
wait for the next tick. Relay CPU and RSS exclude the clients. Setup
traffic is excluded. A round requires N × (N − 1) neighbor deliveries
plus N acknowledgements. This measures loopback delivery under fan-out,
not internet latency or the cost of game-specific rules.

Compare both modes with the same number of rounds and players.

```sh
node tools/bench-authority.mjs 256 45
node tools/bench-authority.mjs 256 45 --batch
```

The `messages` field counts incoming WebSocket messages during timed
rounds. Check that `forwarded` and `acknowledgements` match across runs.
In three local runs per mode with 256 players, the median of the per-run
p95 round times was 114.1 ms individually and 36.2 ms grouped. Each run
verified 2,937,600 neighbor updates and 11,520 acknowledgements. Results
depend on client load, hardware, command arrival and state size.

#### Measure authoritative input under sustained load

Use `--rate N` to schedule N inputs per player per second, even if an
earlier update is still in flight. The authority advances at 30 Hz and
uses each player's newest command at each step. The first two arguments
are players and commands per player. Use 1–120 inputs per second for at
most 90 seconds and up to 1,000 commands per player.

```sh
node tools/bench-authority.mjs 32 180 --compact --rate 30
node tools/bench-authority.mjs 128 180 --compact --rate 30
node tools/bench-authority.mjs 128 360 --compact --rate 60
node tools/bench-authority.mjs 512 60 --compact --rate 30
```

The scripted players share one cell and, by default, one client event loop. A separate
process runs the authority. Every accepted command increments a counter
and writes its sequence into the player's 32-byte public state. Each
receiver reconstructs deltas and checks that the sequence rises and the
counter advances by one. The benchmark requires all players to observe
every consumed sequence, including the sender's acknowledgement. It also
checks the final command from each player. A superseded input was replaced
before a simulation step. It contributes no snapshot.

- `ackMs` and `lastRecipientMs` measure from the actual send to the
  sender's acknowledgement and to the last receiver, respectively.
  Only accepted commands contribute samples.
- `ageMs` covers **all scheduled inputs**. For each input, measure from
  its planned send time until everyone has seen that sequence or a newer
  one. If sequence 7 replaces sequence 6, both samples end when everyone
  sees 7. This measures freshness, not execution of the skipped command.
- `sendLagMs` measures how late the client starts each group of sends.
  A busy client can miss its schedule and send several groups together.
- `ruleStepMs` times the counter rule per server tick, including idle
  ticks. Relay CPU also includes socket handling, replication and encoding.
  `inputBytes` and `payloadBytes` cover client and server application
  messages, including group headers and excluding transport framing.

For an automated limit, append `--max-age-ms 50 --max-superseded 0` to
a paced command. This example requires p95 age at most 50 ms and every
input consumed. The command prints the measured values, sets `ok` to
false and exits 1 on any budget violation. Choose a supersession limit
that fits the input and tick rates.

The tables show medians of three loopback runs per command above, using
Node 24.16.0 on Linux with a Ryzen AI 9 HX 370. Each latency column
reports the median of three run-level p95 values in milliseconds. The
first three workloads schedule six seconds of input each. The 512-player
workload schedules two seconds. The relay measures elapsed time through final delivery.

| Players | Inputs/s each | Submitted | Consumed | Neighbor deliveries | Ack | Last recipient | Age | Send lag |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 32 | 30 | 5,760 | 5,760 | 178,560 | 14.2 | 14.5 | 15.1 | 1.1 |
| 128 | 30 | 23,040 | 23,040 | 2,926,080 | 22.7 | 24.4 | 25.3 | 1.1 |
| 128 | 60 | 46,080 | 23,168 | 2,942,336 | 14.8 | 16.4 | 33.4 | 1.1 |
| 512 | 30 | 30,720 | 18,123 | 9,260,853 | 119.1 | 143.3 | 195.0 | 70.7 |

| Players | Inputs/s each | Elapsed s | Rule p95 ms | Relay CPU ms | Client CPU ms | Relay RSS MiB | Server payload MB/s |
|---|---:|---:|---:|---:|---:|---:|---:|
| 32 | 30 | 5.98 | 0.028 | 269 | 361 | 73.5 | 0.49 |
| 128 | 30 | 5.99 | 0.041 | 663 | 1,215 | 88.8 | 7.16 |
| 128 | 60 | 6.02 | 0.040 | 788 | 1,318 | 87.1 | 7.16 |
| 512 | 30 | 2.11 | 0.168 | 992 | 2,259 | 142.2 | 57.99 |

All three 128-player runs at 30 Hz consumed every command. Doubling the
send rate resulted in faster acknowledgements for the commands that
survived, while p95 age increased. At 512 players the client loop fell
behind by more than two simulation ticks at p95. This dense test cannot
establish sustainable 512-player gameplay or isolate server capacity.
Different game rules, network paths and client hardware need separate runs.

#### Share authoritative updates in dense cells

With `?batch=2`, the relay can encode a group of stationary updates
once and send it to multiple players and cameras. This applies during
an authoritative step in a cell with at least 256 players. The senders
must use compact groups and produce consecutive updates of the same
kind and size. Movement across cells flushes the group before the
neighborhood changes. Each sender still receives its own acknowledgement
in order, in place of its own update. Other clients keep their negotiated
packet format. No game or protocol changes are required.

The benchmark also reuses storage for each receiver's view of the room
and decodes grouped packets directly from their original buffer. It still
reconstructs every delta and verifies every recipient. To separate the
client and relay costs, run both workloads from the engine checkout.

```sh
node tools/bench-authority.mjs 512 24 --compact
node tools/bench-authority.mjs 512 120 --compact --rate 30
```

These are medians of three runs per configuration on Linux with Node
24.16.0 and a Ryzen AI 9 HX 370. Each configuration ran first once.
The middle row uses the updated `bench-authority.mjs` with the v0.239.0
relay. The first workload waits for all clients after every round.
Every run verified 6,279,168 neighbor updates and 12,288 acknowledgements.

| Configuration | Relay CPU ms | Client CPU ms | Round p95 ms | Elapsed ms | Relay RSS MiB |
|---|---:|---:|---:|---:|---:|
| v0.239.0 | 641 | 1,837 | 109.5 | 2,396 | 129 |
| Updated clients only | 598 | 811 | 63.6 | 1,070 | 124 |
| Updated clients and shared groups | 353 | 832 | 48.2 | 867 | 116 |

The paced workload schedules 61,440 inputs over four seconds. New inputs
can replace earlier ones, so the amount of work varies. Compare CPU
cost at equal delivery counts using the first table.

| Configuration | Consumed | Neighbor deliveries | Send lag p95 ms | State age p95 ms |
|---|---:|---:|---:|---:|
| v0.239.0 | 31,929 | 16,315,719 | 74.6 | 222.0 |
| Updated clients only | 61,440 | 31,395,840 | 6.9 | 70.9 |
| Updated clients and shared groups | 60,643 | 30,988,573 | 14.1 | 54.0 |

Sharing reduced state age in these trials, but two of the three shared
runs superseded some inputs. The client loop and server tick can drift
relative to each other even at the same nominal rate. These results
describe one dense loopback cell with counter rules. Measure your game's
input cadence, rules and network separately.

#### Split simulated clients across threads

Use `--workers N` to divide 2–1,024 WebSocket clients across up to 16
client threads, with at least one client per thread. The default of one
runs the sockets on the main thread. The relay always runs in a separate
process. All clients occupy the same cell, so every client receives every
other player's accepted updates.

```sh
node tools/bench-authority.mjs 512 24 --compact --workers 4
node tools/bench-authority.mjs 512 120 --compact --workers 4 --rate 30
node tools/bench-authority.mjs 1024 24 --compact --workers 4
node tools/bench-authority.mjs 1024 60 --compact --workers 4 --rate 10
```

Each worker reconstructs each socket's view independently. The benchmark
checks that every group saw every acknowledged sequence, counts partial
deliveries as errors and uses the last arrival across groups for state
age. `sendLagMs` uses the last group to begin each scheduled round.
`clientCpuMs` includes all threads in the client process. `clientRssBytes`
and `relayRssBytes` sample resident memory at the end of delivery.

The following measurements used Linux, Node 24.16.0 and a Ryzen AI 9 HX 370.
We ran four pairs at 512 players, reversing worker order between pairs,
then three trials at 1,024 players. The tables report medians across runs.
Each p95 column takes the median of the individual runs' p95 values.
[Inspect the raw measurements](repo:benchmarks/authority/dense.jsonl)
and run `node benchmarks/authority/check.mjs` in the engine checkout.

With 24 rounds waiting for all replies, every run delivered 6,279,168
neighbor updates at 512 players or 25,141,248 at 1,024. CPU columns
give total CPU milliseconds over the measured rounds.

| Players | Workers | Round p95 ms | Client CPU ms | Relay CPU ms | Client MiB | Relay MiB |
|---:|---:|---:|---:|---:|---:|---:|
| 512 | 1 | 53.6 | 779 | 373 | 200 | 106 |
| 512 | 4 | 37.3 | 953 | 397 | 254 | 113 |
| 1,024 | 4 | 67.5 | 2,672 | 840 | 392 | 146 |

The paced tests all scheduled 61,440 inputs. At 512 players, four workers
reduced median scheduling lag but used more CPU and memory. One of the
four runs still superseded 3,611 commands. The 1,024-player test used a
lower input rate. Its simulation still advanced at 30 Hz.

| Players | Workers | Inputs/player/s | Runs consuming all inputs | Send lag p95 ms | State age p95 ms | Rule p95 ms | Input MB/s | Output MB/s |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 512 | 1 | 30 | 0/4 | 5.53 | 56.8 | 0.129 | 0.138 | 97.8 |
| 512 | 4 | 30 | 3/4 | 1.21 | 42.2 | 0.181 | 0.138 | 104.9 |
| 1,024 | 4 | 10 | 3/3 | 1.20 | 74.1 | 0.253 | 0.093 | 139.2 |

Bandwidth divides application bytes by elapsed relay time. The paced
1,024-player runs consumed 1,941 ms of relay CPU and 7,394 ms of client
CPU over about six seconds, with 158 MiB and 405 MiB resident respectively.
These scripted counter updates exercise loopback fan-out. A game with
physics, Internet clients or a different interest radius needs its own test.

For a longer check, run
`node tools/bench-authority.mjs 1024 600 --compact --workers 4 --rate 10`.
One 60-second trial consumed all 614,400 inputs and verified 628,531,200
neighbor updates. State age reached 62.5 ms at p95 and 65.8 ms at p99.
The relay used 16.8 CPU seconds and 212 MiB RSS, with 0.289 ms p95
rule time and 138.5 MB/s of outgoing application data. The clients used
69.4 CPU seconds and 438 MiB RSS. This trial is separate from the medians.

### Watch a spatial world

Spectators have read-only cameras in the same world. To reserve up to 32
cameras in addition to 128 player slots per room, run

```sh
node tools/cwrelay.mjs --world --slots 128 --spectators 32 --delta --resume-ms 10000
```

Connect a camera to `ws://127.0.0.1:47731/race?spectate=1` and players
to `ws://127.0.0.1:47731/race`. Use only the path to identify the room.
The default spectator limit is zero. As with players, if the server sends
`CW_WORLD_READY`, reply with [cw_net_world_join](api:cw_net_world_join).
For a new camera, wait for `CW_WORLD_SPECTATOR`. If a relay instead sends
`CW_WORLD_WELCOME`, close the player link before sending any coordinates.

```c
if (e.kind == CW_WORLD_SPECTATOR) {
  // Copy e.data before the next poll if e.len == CW_WORLD_TICKET_BYTES.
  bool queued = cw_net_world_watch(socket, link, camera_x, camera_y);
  if (!queued) reconnect_world();
}
```

Call [cw_net_world_watch](api:cw_net_world_watch) again when the camera
crosses a cell boundary. Each request sends two signed 16-bit cell
coordinates. Process `UPDATE`, `DELTA` and `LEAVE` like a player, then
use `CW_WORLD_SYNCED` with the camera ID to confirm each view in order.
The relay keeps streaming changes from the nine visible cells. Moving
the camera keeps snapshots for players still in range. Newly visible
players arrive as complete snapshots.

Players and other cameras never see a camera join, move or leave.
A camera that sends gameplay bytes loses its connection. The server
trusts client-selected views, so limit this relay to games where
spectators may see any part of the world.

With recovery enabled, use the same spectator URL and the latest
ticket. Tickets are bound to the role and room. After `CW_WORLD_RESUMED`
copy the new ticket and clear the old view. `CW_WORLD_RESTORE` supplies
the previous camera cell with no gameplay bytes. The relay then sends
the current player snapshots and `CW_WORLD_SYNCED`. If the camera had
no previous cell, select one after sync. A disconnected camera reserves
one spectator slot until its ticket expires.

### Reduce snapshot traffic

Run `node tools/cwrelay.mjs --world --delta` when all clients handle
`CW_WORLD_DELTA`. Clients still publish complete snapshots. The relay sends
a full update when a player changes cells, enters view, changes payload
size, or would need a patch as large as the original. Otherwise it sends
the changed span between the unchanged prefix and suffix. Put fields that
change together next to each other. Unchanged snapshots carry an empty span.

Store one zero-initialized `cw_world_snapshot` per visible ID. After decoding
each message, pass updates and deltas to [cw_net_world_apply](api:cw_net_world_apply).
For example, with a game-owned neighbor table and a decoded event named `e`:

```c
if (e.kind == CW_WORLD_UPDATE || e.kind == CW_WORLD_DELTA) {
    cw_world_snapshot *state = neighbor_slot(e.id);
    if (!cw_net_world_apply(state, &e)) reconnect_world();
} else if (e.kind == CW_WORLD_LEAVE) {
    remove_neighbor(e.id);
}
```

Read the reconstructed position and game bytes from the snapshot. Apply
every message in order even when drawing less often. Skipping a delta can
silently leave stale bytes. A missing or mismatched baseline requires a
fresh neighborhood. Clear the table on disconnect. Recovery sends full
snapshots, including the player's own `CW_WORLD_RESTORE` or `CW_WORLD_SELF`. The two server
flags `--delta` and `--resume-ms` work independently.

### Recover a disconnected player

Start a world with a ten-second grace period using
`node tools/cwrelay.mjs --world --resume-ms 10000`. All clients on that
server must answer `CW_WORLD_READY` within five seconds. The default
setting of zero keeps the original handshake.

1. On `CW_WORLD_READY` call [cw_net_world_join](api:cw_net_world_join)
   with `(socket, link, NULL, 0)` for a new player. Only send a join
   request in response to this event.
2. On `CW_WORLD_WELCOME`, `CW_WORLD_PLAYER` or `CW_WORLD_RESUMED`, copy the private ticket
   from the borrowed event data before polling again. Check that
   `event.len == CW_WORLD_TICKET_BYTES` first. A normal welcome without a
   ticket means recovery is disabled. Replace the ticket on each resume.
3. On disconnect clear the neighbor list. Reopen the same room and answer
   `CW_WORLD_READY` with `cw_net_world_join(socket, link, ticket, sizeof ticket)`
   where `ticket` is a `uint8_t[CW_WORLD_TICKET_BYTES]` array.
4. After `CW_WORLD_RESUMED`, apply `CW_WORLD_RESTORE` to your own player
   and rebuild neighbors from `CW_WORLD_UPDATE`. A player who never
   published has no restore event. Resume publishing on `CW_WORLD_SYNCED`.

The grace period starts when the relay detects a disconnect. The last
snapshot stays visible and counts against room capacity until expiry,
when current neighbors receive a leave event. Reconnecting sends the
current neighborhood exactly once without replaying missed movement.
A live, expired, wrong-room or superseded ticket closes the new link.
A game can retry briefly if the old connection has yet to close, then
offer a fresh join. Tickets live in memory and disappear on relay restart.
Keep them out of URLs and logs. Use this on trusted networks only.
The native transport is plaintext and the relay trusts player snapshots.
This protocol does not restore a rollback session.

### Reproduce a single-world load test

Use Node 24. On Linux, increase the per-process file limit inside the
benchmark subshell if necessary.

```sh
node tools/bench-world.mjs 128 5
node tools/bench-world.mjs 256 8 --dense --recover
node tools/bench-world.mjs 256 8 --dense --recover --delta
(ulimit -Sn 16384 && node tools/bench-world.mjs 1024 90 9000 --recover)
(ulimit -Sn 16384 && node tools/bench-world.mjs 5000 54 9000)
(ulimit -Sn 16384 && node tools/bench-world.mjs 5000 54 9000 --recover)
(ulimit -Sn 16384 && node tools/bench-world.mjs 4000 68 9000 --spectators 1000 --recover --delta)
```

The arguments are players, rounds and optional target updates per second.
`--spectators N` adds N read-only clients centered on player cells. Each
camera checks the same delivery sequence, including the player in its own
cell. Recovery disconnects one in four of each role. The combined limit is
5,000 connections, or 512 for a dense run.
After one warmup round, scripted clients send 32-byte updates in a fixed
grid with one client per cell. The receiver checks the ID, position and
sequence of every neighbor. The relay runs in a separate process.

With `--dense`, all players occupy one cell. The benchmark caps this
case at 512 clients because it checks every ordered pair. The relay shares
encoded frames and batches socket writes within one event-loop turn.
Delivery counts still grow quadratically. `forwardedBytes` counts relay
payloads, excluding WebSocket and transport headers. In the benchmark only
one sequence byte changes each round, a favorable case for `--delta`.

Five paired loopback runs with 256 players in one cell and eight rounds
delivered 522,240 updates each. Median relay CPU time fell from 1,060 ms
before batching (db513ec4) to 113 ms with shared frames and batched writes.
Median elapsed time fell from 1,012 ms to 490 ms. Enabling deltas used
119 ms of relay CPU and reduced relay payload from 19,322,880 to 5,222,400
bytes. These measurements exclude the warmup and recovery rounds.

With `--recover`, one in four clients disconnects after the timed rounds.
The benchmark reconnects them in batches of 100 and checks their IDs,
rotated tickets, own snapshots and every neighbor before accepting the
sync marker. The separate `recoveryMs` includes disconnect and resync.
A final untimed round checks delivery across all players after recovery.

### Measure delivery latency

The benchmark records time from just before WebSocket send to the start of
the matching receive callback. The scripted clients share a monotonic clock
in one process. These times include client scheduling, queueing, loopback
transport and relay work. They exclude warmup, recovery and the wait before
sending each update. The relay runs separately.

Read `deliveryMs.player` and `deliveryMs.spectator` for per-delivery
histograms. The spectator entry is null without cameras.
`deliveryMs.lastRecipient` counts each update once, when its last expected
recipient receives it. Each summary gives sample count, approximate
percentiles and maximum in milliseconds. The benchmark checks the counts
against the grid and number of timed rounds.

These single runs used Node 24.16.0 on Linux with a Ryzen AI 9 HX 370.
The sparse tests targeted 9,000 updates per second with recovery enabled.

| Shared world | Deliveries | Updates/s | Player p50 ms | Player p95 ms | Player p99 ms | Last recipient p95 ms |
|---|---:|---:|---:|---:|---:|---:|
| 1,024 players | 703,080 | 9,003 | 0.448 | 0.889 | 1.157 | 0.919 |
| 5,000 players | 2,114,316 | 9,000 | 0.473 | 0.943 | 1.480 | 0.974 |
| 4,000 players + 1,000 cameras, deltas | 2,717,348 | 9,001 | 0.547 | 1.300 | 1.904 | 1.365 |

| Shared world | Elapsed s | Relay CPU s | Client CPU s | Relay RSS MiB | Forwarded MB/s | Recovery ms |
|---|---:|---:|---:|---:|---:|---:|
| 1,024 players | 10.24 | 1.85 | 2.69 | 140.8 | 2.541 | 59 |
| 5,000 players | 30.00 | 6.08 | 8.42 | 255.7 | 2.608 | 219 |
| 4,000 players + 1,000 cameras, deltas | 30.22 | 7.58 | 10.36 | 248.6 | 0.899 | 201 |

The cameras received 592,756 updates with a p95 of 1.732 ms.
RSS was sampled after the timed rounds. Client CPU covers all simulated
sockets and delivery checks. These runs measure snapshot delivery on
one machine. Internet latency, gameplay simulation and rollback require
separate tests.

### Measure crowded cells

In one cell each of the 512 players receives 511 updates per round.
Eight rounds produced 2,093,056 verified deliveries per run. These
are medians of five paired runs, alternating which mode ran first.
Each round sent a burst with no target rate. Both modes used deltas.

```sh
node tools/bench-world.mjs 512 8 --dense --delta --recover
node tools/bench-world.mjs 512 8 --dense --delta --recover --batch
```

| Mode | WebSocket messages | Payload MB | Player p95 ms | Last recipient p95 ms | Relay CPU s | Client CPU s | Elapsed s |
|---|---:|---:|---:|---:|---:|---:|---:|
| Individual | 2,093,056 | 20.93 | 232.319 | 272.383 | 0.40 | 2.35 | 1.96 |
| Batched | 28,665 | 25.13 | 55.071 | 69.311 | 0.28 | 0.49 | 0.47 |

Use `--batch` to request grouped WebSocket messages. The benchmark
checks every enclosed update and uses the same arrival time for all
updates in a group. `payloadBytes` includes the grouping headers and
excludes WebSocket framing. Batching reduced callback overhead in
these runs at the cost of more payload bytes. All clients share one
event loop, so callbacks can queue behind other clients.


For a smaller payload, compare the two grouped formats with the same workload.

```sh
node tools/bench-world.mjs 512 8 --dense --delta --recover --batch
node tools/bench-world.mjs 512 8 --dense --delta --recover --compact
```

In eight additional paired runs alternating the order, compact groups
reduced median payload from 25.14 MB to 18.90 MB for the same 2,093,056
updates. Median player p95 changed from 59.6 to 55.0 ms. Three pairs had
higher p95 with compact groups. The byte savings apply to this workload
with many updates of equal size. Small groups and varying sizes can leave
little benefit.

## Known gaps

- **Native WebSocket scope** is IPv4 and plain `ws://` for trusted test networks. Native `wss://` URLs are rejected. The sample relay does not authenticate players.
- **Transfer checkpoints** live in memory. Restarting the receiving process requires a new transfer.
- **IPv4 only** on the UDP transport; no NAT traversal, encryption or authentication. Use a relay to reach peers behind NAT.
- **Static ownership** assumes a stable host in slot 0 and the same scene paths on every peer. Host migration is up to the game.
