# Orbital Dispatch

Press the displayed dispatch control to launch the courier. Press again
during a flight to queue one more trip. The station and pilot each have a
separate scene tree. The gap between their ship positions shows how far
the remote copy trails the driver. Both views should settle at the station
with matching cargo when the last trip finishes.

Build from the engine root and run the scripted two-trip test without a GPU.

```sh
ninja -C build/native net_dispatch
./cw test tests/playtests/dispatch.json --out out/dispatch
./cw inspect out/dispatch 360
./cw verify out/dispatch
```

Launch `build/native/samples/net_dispatch` to play on a graphics host.
The default bindings are Space and the south gamepad button. The test
launches at frame 40 and queues a second trip at frame 130. At frame 360
both peers should show the first parcel and give slot 1 control of the
second trip. By frame 600 the host owns the ship again. Compare a single
trip with `tests/net-dispatch-once.json`.

## Follow a delivery

1. The pilot sends the station a reliable `dispatch` RPC. The station
   checks the sender and that the courier is home.
2. Slot 0 calls `cw_net_assign_authority` on the existing courier. The
   pilot starts moving only when its copy grants it authority.
3. The courier's `NetSynchronizer` sends position updates from the driver.
   At the far end the pilot sends an authority-only `arrive` RPC.
4. The station takes back the courier and adds a parcel under Cargo.
   A `NetSpawner` mirrors that child and its position. After five parcels
   the oldest is removed to make room for the next one.

Both sessions run in one process over a seeded loopback simulator with
55 ms latency, 25 ms jitter, 12% loss and 4% duplication on each link.
The station trusts the driver's arrival report. A competitive game should
validate travel time and movement on the server. This example demonstrates
scene replication. See [net_arena](../net_arena) for input rollback.

## Check delivery delays

After building the native sample, run these commands from the engine root.

```sh
./cw test tests/playtests/dispatch.json --out out/dispatch
./cw drift out/dispatch host.owner pilot.owner
./cw drift out/dispatch host.latest pilot.latest
node tests/dispatch.mjs
```

The cargo counter stops at five. Each peer also reads the serial numbers
and positions of the boxes in its own scene. The `latest` field is zero
for an empty bay, the newest serial for a valid sequence, or −1 for a gap
or misplaced box. The host's serial must match the number of arrivals.
The pilot can lag behind while the reliable messages travel.

The longer test launches a courier every 360 frames for 200 deliveries.
It checks every replacement and ownership transfer, allowing up to 60
consecutive frames of disagreement on this simulated link. This wider
window covers longer loss bursts than the two-trip recording.
