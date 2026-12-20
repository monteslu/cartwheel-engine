# Big open worlds

Header: [cartwheel/stream.h](header:stream.h), with terrain sets in [cartwheel/terrain.h](header:terrain.h) and the loading pipeline in [cartwheel/resource.h](header:resource.h). Sample: `open_world` (a 16.4 km square world you drive or fly across). Gates: `unit-stream`, `open-world-drive`, `open-world-fly`, `stream-perf`.

A world bigger than memory is cut into square cells. Cells load, appear, become solid and go away again around the player while the game runs. A cell can load in advance while play continues. Activation waits if its data is late.

## Cells

[cw_stream_create](api:cw_stream_create) takes a grid (`cells_x` x `cells_z` squares of `cell_size` metres from `origin`) and a `path_format` that names each cell's file. One file per cell keeps a lazily loaded web cart from waiting on more than one cell at a time; compress them (a `.zst` or `.lz4` suffix, [Resources](guide:resources)) and they decompress on the job pool.

A cell goes through four states:

| State | What exists | Who does it |
|---|---|---|
| `NONE` | nothing | |
| `LOADING` | its file is being read and decoded in the background | [cw_stream_tick](api:cw_stream_tick) asks for it, nearest first |
| `LOADED` | what is only drawn: terrain, meshes, scatter | `on_load`, from [cw_stream_frame](api:cw_stream_frame), a few a frame; with `cell_ready`, once its background work is done too |
| `ACTIVE` | what the simulation sees: bodies, navmesh tiles, entities | `on_activate`, from [cw_stream_tick](api:cw_stream_tick) |

and back: `on_deactivate`, then `on_unload`, then the file is released (a residency budget can keep it cached, [cw_res_set_residency_budget](api:cw_res_set_residency_budget)).

`open_world` registers a resource type for its cells, so the parsing happens on a worker:

@include samples/open_world/main.c#cell_type

and opens the stream:

@include samples/open_world/main.c#stream

## Sources, radii and hysteresis

Sources ([cw_stream_source_add](api:cw_stream_source_add)) say where cells are needed: the player, the camera, other players. A cell is loaded while its square is within `load_radius` of a source and active within `active_radius` of a simulation source. A cell leaves a set only once it is `hysteresis` metres past the radius, so a player standing on a border does not make cells load and unload every tick.

`load_radius - active_radius` is how far the player can travel while a cell loads. Size it from your load times and your fastest speed: `open_world` measures [the numbers below](#how-fast).

## Dynamic world partitions

The grid can address up to 2,147,483,647 cells in total. The stream keeps
a hash map and a reusable pool for cells currently loading, loaded or
active. Memory follows the peak live set, which you can inspect with
`cw_stream_stats.peak_cells`. The stream visits the cell squares around
each source, so a smaller radius still reduces CPU work. Optional request
candidates use a bounded queue. Cells that must activate this tick always
get a request, even if that exceeds the budget.

Set `cw_stream_desc.cell_enabled` to a deterministic function of the cell
coordinates and your fixed-tick state. This lets a game omit ocean cells,
open a district or retire an area. A false result deactivates and unloads
that cell on the next tick, bypassing distance hysteresis. Reopening it
resumes the normal load and activation rules. Keep callbacks free of side
effects and change the partition before the tick.

Each player or camera can hold a separate source. Overlapping sources
share one record per cell. Call [cw_stream_source_remove](api:cw_stream_source_remove)
when a player leaves. The index can then be reused. The oldest simulation
source drives rebasing. Removing every source empties the stream on the
next tick.

## Load scenery for a spectator

A source participates in simulation by default. For a spectator, editor
preview or remote camera, mark it visual-only before the first tick.

```c
int eye = cw_stream_source_add(stream, camera_position, -1);
if (eye >= 0) cw_stream_source_set_visual_only(stream, eye, true);
```

Move the source each fixed tick like a player. The camera uses the same
load radius, preparation budget and partition filter. It can also use
`cw_stream_source_predict`. Visual-only sources never drive the floating
origin. If all sources are visual-only, the origin stays where it was.

Only simulation sources determine when a cell activates or deactivates.
A cell can stay loaded for a camera after the player leaves. Put render
resources in `on_load` and create gameplay entities, colliders and
navigation data in `on_activate`. A visual-only source still runs the
game's load callbacks and uses memory and I/O bandwidth.

Pass `false` to promote the spectator to a player. On the next tick the
source can activate cells and its original creation order counts for
rebasing. Remove it with `cw_stream_source_remove` when the view closes.

The `stream-spectator` gate compares a solo flight with the same flight
and a remote camera in `open_world`. With `OW_REMOTE=1` the distant
cell reaches LOADED and the player's picture and activation history
match the solo run. With `OW_REMOTE=2` the second region becomes ACTIVE.

## Predictive loading

Use [cw_stream_source_predict](api:cw_stream_source_predict) on fast-moving
sources. Its horizon is in fixed ticks. At 60 ticks per second, the following
gives a vehicle up to two seconds of lookahead.

```c
int vehicle = cw_stream_source_add(stream, start, 0);
cw_stream_source_predict(stream, vehicle, 120);

// In fixed_update, before cw_stream_tick
cw_stream_source_move_local(stream, vehicle, chassis_position);
```

The stream projects the last tick's horizontal displacement forward by
up to one load radius. A stationary source, its first sample and a jump
longer than the radius skip prediction. Set the horizon to zero to turn it
off. Forecasts spend spare requests after actual demand and never trigger
activation. The default limit across all sources is eight extra cells.
Set `max_prefetch_cells` to tune that limit. When the source turns,
unneeded speculative reads are cancelled and their prepared data is
unloaded. Keep simulation effects in `on_activate`, since `on_load` can run
for cells that never enter gameplay.

Track `prefetched` (requests), `prefetch_hits` (entered real load range),
`prefetch_ready` (prepared by then), `prefetch_dropped` (left the forecast)
and `prefetching` (still speculative). Compare stalls, peak cells and
activation hashes on the same route. The `stream-predict` gate runs
`open_world` with `ow fly`, `ow radius 600` and `ow predict 120`, then
compares with prediction off. Its equal load and activation radii leave
no ordinary preparation margin.

## Deterministic activation

What the simulation sees changes only in [cw_stream_tick](api:cw_stream_tick), called from `fixed_update`, from the sources and the fixed-tick partition filter. Cells activate and deactivate in cell id order on the tick their distance says, whatever the disk, the network or the job pool did. If a cell must become active and its file has not arrived, the tick waits for it and counts a **stall** ([cw_stream_stats](api:cw_stream_stats)): the frame takes longer, but the game stays the same on every host. A healthy setup has none; the start position's cells, loaded on the first tick, are counted apart (`start_cells`).

`activation_hash` folds every activation and deactivation (tick, cell, on/off). Equal hashes on two hosts mean equal histories; `unit-stream` checks it across hosts and with slow, reordered decodes.

## Terrain that streams

One height grid for a 16 km world at 2 m would be 67 million samples. A terrain set ([cw_terrain_set_create](api:cw_terrain_set_create)) holds one small terrain per loaded cell instead. Every cell terrain shares one template's layer textures ([cw_terrain_share_layers](api:cw_terrain_share_layers)), gets the same scatter layers with its own seed, builds its height fields when it is added and creates its bodies only while active. Neighbouring cells repeat their shared edge samples, and with equal definitions their detail levels line up, so cells meet without cracks. The set draws all of them from one pipeline pass.

@include samples/open_world/main.c#terrain_set

## Far from the origin

A float has 24 bits: 1 mm steps at 8 km, 8 mm at 100 km. Physics jitters and the camera shakes long before the edge of a big world. The stream keeps the world origin in double precision (`cw_dvec3`) and a local origin that everything simulated and drawn is relative to. When the first simulation source gets `rebase_distance` from the local origin, the next tick moves the local origin by whole cells toward it and calls `on_rebase` with the shift; `open_world` moves its bodies with [cw_world3d_shift_origin](api:cw_world3d_shift_origin), and each cell gets `on_cell_rebase` with its new local position. The shift happens on a tick the sources decide, so it is deterministic, and the camera is always near the local origin, which makes the rendering camera-relative with nothing else to do. A power-of-two `cell_size` keeps every shift exact. [cw_stream_to_local](api:cw_stream_to_local) and [cw_stream_to_world](api:cw_stream_to_world) convert positions.

Box3D has no origin shift of its own, so [cw_world3d_shift_origin](api:cw_world3d_shift_origin) sets each body's transform (O(bodies), velocities, sleep and interpolation kept). Joint anchors fixed to the world do not move.

### Keep sub-millimetre offsets at a large origin

A single absolute double loses small offsets when the world origin is
large enough. Store long-lived positions as `cw_stream_position`, with
signed cell indices and a double offset in metres. The vertical offset is
relative to the grid's fixed Y origin. [cw_stream_normalize](api:cw_stream_normalize)
carries X and Z across cell boundaries, including negative offsets. It
rejects non-finite values and indices outside signed 32-bit range.

```c
cw_stream_position player = { .cx = 1999999997, .cz = 0,
                              .offset = { 0.000125, 0.25, 2 } };
int source = cw_stream_source_add_position(stream, player, 0);
cw_stream_tick(stream);
t3_vec3 local = cw_stream_position_to_local(stream, player);
```

Use [cw_stream_position_from_local](api:cw_stream_position_from_local)
to save a local transform and [cw_stream_source_move_position](api:cw_stream_source_move_position)
to restore the source after a rebase. A cell callback can use `c->local`
directly. These paths subtract cell indices before converting to floats.
The absolute double returned by `cw_stream_origin` can still round, and
distant local floats still have ordinary float precision. Use a rebase
distance appropriate for your game.

## How fast

Measured by `tests/stream-perf.mjs` on a Radeon 890M at 1920 x 1080, High preset. The flight crosses all 16.4 km at 150 m/s (about 350 cell loads, 22 origin moves); the drive covers 14 km of road at up to 25 m/s (10 minutes of game time). Native runs are player-timed (loads land when they are decoded, as in a game); romdev and wasmcart-native run the cart.

| | native | romdev cart | wasmcart-native cart |
|---|---|---|---|
| stalls, flight / drive | 0 / 0 | 0 / 0 | 0 / 0 |
| main thread per frame, flight: median, p99, worst | 0.9, 1.9, 3.1 ms | 1.2, 4.1, 29 ms | 2.6, 9.4, 148 ms |
| frames over 17.7 ms, drive | 1 (worst 19.6 ms) | 0 (worst 6.3 ms) | 2 (the first frames after the start) |
| memory over the drive | 311 MB at 3 km, 403 to 413 MB from 10 km on | 226 MB at 3 km, 320 MB from 10 km on | 226 MB at 3 km, 303 MB from 10 km on |

Memory rises while the caches and the allocator's high-water mark fill, then stays flat (at most 3 % over the last third of either run); the engine's own tracked bytes stay between 60 and 140 MB throughout. A cart's figure is its linear memory, which never shrinks.

The stream's own main-thread work stays near a millisecond while a cell loads every few frames. The flight's frames over budget natively (and a few in the carts) come from drawing the mountains at the far end at 1080p: hovering there with no streaming at all shows the same spikes (180 ms worst), so they are the scene's cost, not the stream's.

GPU time per frame and the load radius by preset (the flight, native GL, GPU timer queries on):

| Preset | load radius | cells loaded | GPU median | GPU p99 | main thread p99 |
|---|---|---|---|---|---|
| Low | 1200 m | 32 | 1.05 ms | 1.40 ms | 1.40 ms |
| Medium | 1500 m | 42 | 1.50 ms | 1.80 ms | 1.70 ms |
| High | 1800 m | 58 | 2.70 ms | 3.45 ms | 1.95 ms |
| Ultra | 2200 m | 80 | 3.35 ms | 3.95 ms | 2.30 ms |

The load radius is visual only, so hosts on different presets still activate the same cells; the active radius stays 600 m. A Vega 8 has roughly a third of the 890M's shader throughput: expect about 3 to 4 ms of GPU at Low, 5 ms at Medium and 8 to 11 ms at High.

What keeps frames flat:

- every file is read, decompressed and parsed on the job pool, as background jobs the main thread never picks up while it waits for other work ([cw_job_background](api:cw_job_background));
- a new cell's terrain builds its height fields, texels and quadtree on a background job and draws once that is done (`cell_ready` holds the cell until then);
- `on_load` runs for one cell a frame (`prepare_per_frame`), about a millisecond;
- scatter is placed on the job pool without the frame waiting for it;
- moving the origin shifts what exists (bodies, terrain, scatter) instead of rebuilding it.

`tests/stream-perf.mjs` fails on any stall or on memory still growing over the last third; the 620 m load radius control must stall. The 4096 MiB control must exceed the normal 16 MiB residency budget and grow by over 5% in the last third, measured in `mem.cache_mb` so unrelated driver allocations cannot hide retained cells.

## Check a geometry budget

Run `cw geometry` without `--out` to calculate exact packed sizes. It decodes
the GLB and simplifies each region in memory. Locked borders can prevent a
region from reaching the target triangle count, so the command measures
each resulting page. It writes no files.

```sh
cw geometry cliff.glb --mesh 0 --primitive 0 --triangles 8192 --levels 4
cw geometry grove.glb --scene default --max-root-bytes 2097152 --max-bytes 67108864 --out assets/grove
```

The first command selects the first primitive of the first mesh. The second
packs the default scene with a 2 MiB root and 64 MiB total limit. Use
`--scene N` for a specific zero-based scene. Omit mesh and primitive options
when selecting a scene. Run `cw capabilities geometry` for defaults.

- `rootBytes` counts the complete `geometry.bin`, including metadata,
  transforms and the coarsest pages. `rootTriangles` counts coarse triangles
  once per stored region, even if a scene draws it many times.
- `detailBytes` sums the finer pages. `largestDetailBytes` measures the
  largest single detail file and is zero for a root-only pack.
- `totalBytes` adds root, detail and `sceneBytes` (the scene's JSON manifest).
  `files` includes that manifest when present. These are file lengths before
  archive compression. Measure GPU residency separately at runtime.

Limits are inclusive. On failure, `GEOMETRY_BUDGET` lists each exceeded
limit in `violations` with its `key`, `value`, `limit` and `overBytes`.
With a limit and `--out`, the packer checks the entire scene before creating
the directory, then repeats simplification to write the pages. Without
limits it can write in one pass. Always supply a new output directory.

### Reduce locked borders

When the root is too large, compare these estimates before writing pages.

```sh
cw geometry cliff.glb --scene default
cw geometry cliff.glb --scene default --partition boundary
```

The default `median` split divides triangles evenly by centroid. That can
cut through a row of quads, leaving extra vertices locked on both sides.
The `boundary` option also tries the two ends of a triangle at the median.
It moves the cut only when fewer vertex indices cross it, each side gets
47.5% to 52.5% of the triangles and the region count stays the same.
The per-region triangle limit still applies.

Compare `rootBytes`, `totalBytes` and `largestDetailBytes` on your asset.
The extra passes cost packing time and use one scratch byte per vertex.
Savings depend on topology. Full detail keeps the source triangles, but
coarse shapes and which regions refine can change. Review a camera pass
with your usual budget before shipping. Add `--out assets/cliff` to the
chosen command and replace the root and its detail files together.

## Stream a density field

[Wind Arch](repo:samples/wind_arch/main.c) represents a sandstone shelf,
its underside and the ground beneath it with a single scalar field.
Negative samples are inside the rock. Where a cell crosses zero,
three.c produces an oriented surface element. The sample
renders these as opaque instanced discs on GL and WebGPU. The extractor
also accepts a signed distance field (SDF). Here the values indicate
which side of the surface a point lies on. Using their magnitude for
collision clearance or a ray step could skip a feature.

[The surrounding basin](repo:samples/wind_arch/basin.h) uses a fixed mesh
with closer spacing near the arch. The sample bakes shadow, haze and
snow cover at startup, then draws the terrain, rocks and grass in three
batches. Only the sandstone field streams. Change the lighting or
reshape the field before building the basin to keep the baked shadows
aligned. For games, keep collision independent of the camera's visual
detail budget.

```sh
scripts/build.sh wind_arch
build/native/samples/wind_arch
```

Press Space or the south button to pause the orbit. Hold Up or the
north button to look closer. The camera returns to its initial angle
every 720 ticks. The cartridge is `build/cart-wgpu/carts/wind_arch.wasc`.

### Set a detail budget

The sample divides the field into 48 blocks, each eight metres on a
side. It keeps the half-metre samples and coarse meshes resident.
Only the 38 blocks with a coarse crossing can request detail. Thin
features missed by the coarse grid can therefore be absent. Use
smaller cells or conservative bounds for a different field.

The closest eight eligible blocks can refine to quarter-metre samples.
The cache gives existing detail a 0.75 m distance advantage to reduce
churn. Each tick can generate one new block. A replacement waits for
the departing block to finish its eight-tick transition. New elements
interpolate from the matching coarse disc or grow in place when the
parent cell has no surface. The sun visibility calculation uses the
coarse grid at both levels.

Each slot holds up to 4,096 detail instances. Each matrix and color
pair consumes 76 bytes, so eight full slots have at most 2,490,368
bytes of detail attributes. This excludes the coarse meshes, CPU
interpolation data, field, scratch space and driver allocations.
The extractor runs synchronously on the CPU. This sample measures a
finite volume with fixed lighting. It has no collision representation.

### Prepare the next block

On ticks without a new detail mesh, Wind Arch runs the same selection
and fade rules up to 16 ticks ahead. While zoom and pause stay
unchanged, the forecast reuses simulated levels and advances only the
newly visible end of the time window. A mesh load or a control change
starts a fresh forecast. The forecast stops at
the first block that would get a free slot. It divides the remaining
work across the ticks before that deadline. Each tick prepares up to
five of its 33 depth planes in the existing CPU scratch grid. A change
of direction or input can invalidate the prediction. The next real
request always takes priority and fills any missing planes immediately.

As each pair of sample planes becomes ready, the sample uses
`t3_density_surfels_range` from three.c v0.187.93 to extract the cell
layers between them. It computes normals, sunlight, mineral color and
coarse parent indices for those elements immediately. The next slice
shares the final sample plane. A CPU staging slot holds 4,096 elements
(312 KiB of matrices, colors and parent indices). A successful forecast
hands that slot to the resident block without copying its arrays. The
GPU mesh is still allocated on demand. An interrupted forecast discards
its partial count before starting the replacement.

Set `ARCH_PLANES_ONLY=1` to predict the samples and defer extraction and
lighting until the block enters the cache. Set `ARCH_REACTIVE=1` to do
all three steps on demand. Compare timings on the same machine.

### Check an orbit

```sh
node tests/gate.mjs wind-arch wind-arch-orbit --gpu both
```

The first gate compares an intermediate transition across hosts.
It also checks a paused close view and a WebGPU control with
`ARCH_COARSE=1`. The second gate traces every tick and compares
neighboring frames as detail changes. It repeats the orbit with
prediction disabled, checks matching state every tick and checks exact
pixels at ticks 28 through 43. A pause interrupts the first prediction
and the resumed view must match the uninterrupted orbit. A second camera stays still
to isolate the size of each refinement step. Inspect the saved
`out/gate/wind-orbit-*.jsonl` files for the following fields.

| Field | Interpretation |
| --- | --- |
| `arch.builds`, `arch.drops` | Completed detail allocations and evictions |
| `arch.resident`, `arch.peak` | Current and maximum occupied slots |
| `arch.instances`, `arch.max_detail` | Selected surface elements and peak detailed element count |
| `arch.transitions`, `arch.waits` | Block interpolation steps and ticks waiting for a free slot |
| `arch.ahead_planes`, `arch.sync_planes` | Total detail planes prepared early and on demand |
| `arch.shaded_ahead`, `arch.shaded_sync` | Detail elements extracted and lit ahead of time and on demand |
| `arch.predictions` | Total future views evaluated by the selection policy |
| `arch.staged` | Planes ready for the pending block |
| `arch.hits`, `arch.canceled` | Fully prepared requests and discarded predictions |
| `arch.failures` | Extraction errors, including over-capacity blocks |

### Measure replacement costs

Build the native sample with optimizations enabled and run each command
on the same idle machine.

```sh
node tests/wind-arch-timing.mjs --gpu gl
node tests/wind-arch-timing.mjs --gpu webgpu
```

Each command runs six orbits. The first three use on-demand work,
predicted planes alone and predicted planes with surface shading.
The final three repeat those modes in reverse order. The test matches each profiler
frame to its fixed update and checks the same sequence of camera angles,
builds, drops and instance counts. It measures ticks 21 to 720, excluding
initial fills and the final screenshot. Open `out/gate/wind-timing-gl.json`
or `out/gate/wind-timing-webgpu.json` for individual runs and pooled
statistics. The adjacent numbered JSON files are Perfetto traces.

Use `wallMs` for start-to-start frame intervals and `replacementWallMs`
for the subset that loads a new block. The last trace frame has no next
timestamp, so each orbit contributes 699 complete intervals. The report
checks them against successive profiler timestamps. To repeat the checks
without a GPU, keep each numbered trace beside its JSONL state file and run

```sh
node tests/wind-arch-timing.mjs --gpu webgpu --from out/gate
```

Compare `replacementFixedMs` for time spent in the simulation update
when a new mesh arrives, `otherFixedMs` for work moved to other ticks and
`frameMs` for the CPU frame scope. These times include waits inside each
scope. They cannot isolate GPU execution time.

### Wind Arch timing results

Native Linux runs on December 20, 2026. Each pair below gives milliseconds
with plane prediction alone followed by prediction with surface shading.
Each mode combines 1,398 complete frame intervals and 68 block replacements
from two orbits. The Radeon 780M and RX 7600M XT used high clocks.
The Steam Machine used automatic clock selection.

| Machine and backend | Replacement update p95 | Frame interval p95 | Frame interval p99 |
| --- | ---: | ---: | ---: |
| Radeon 780M GL | 4.39 → 2.08 | 4.07 → 4.01 | 5.68 → 4.43 |
| Radeon 780M WebGPU | 3.75 → 1.62 | 1.21 → 1.21 | 3.20 → 1.62 |
| RX 7600M XT GL | 2.64 → 1.34 | 1.22 → 1.25 | 2.60 → 1.55 |
| RX 7600M XT WebGPU | 2.35 → 1.11 | 0.49 → 0.64 | 1.96 → 1.05 |
| Steam Machine GL | 3.32 → 1.67 | 1.90 → 1.92 | 3.34 → 2.41 |
| Steam Machine WebGPU | 2.40 → 1.14 | 0.51 → 0.69 | 1.96 → 1.14 |

Spreading the work reduced the 99th percentile on all three GPUs, with a
higher 95th percentile on the Steam Machine and RX 7600M XT. Choose based on the frame
budget for your scene. The timing test has no machine-specific threshold.

## Stream a static mesh

Use geometry pages when a single cliff, building or scanned model needs more
detail than you want to keep loaded across the whole object. The
`geometry_stream` sample moves across a relief map. Each region always has
a coarse mesh, so the renderer can draw it while detail loads.

Pack one triangle primitive into a new directory with the desktop SDK or
engine checkout. Mesh and primitive indices start at zero.

```sh
node tools/geometry-pages.mjs cliff.glb assets/cliff --mesh 0 --primitive 0 --triangles 8192 --levels 4
```

Ship the entire directory. The root file contains the region bounds, error
estimates and coarse meshes. Each finer level has a separate checksummed
file. The packer locks region borders during simplification. Smaller regions
give finer control over residency at the cost of more draws and more locked
vertices. The maximum is 21,845 triangles per region and eight levels.

The packer works in mesh-local coordinates. Supply a material and apply the
model transform to the group. You can include normals, tangents, vertex
colors and two UV sets. Bake poses and morphs before packing.

```c
// During setup, with the engine resource loader available
cw_geometry_stream *cliff = cw_geometry_stream_open(
    "cliff/geometry.bin", material, 16 * 1024 * 1024, 4);
if (cliff) t3_object_add(&scene->base, cw_geometry_stream_group(cliff));

// On the main thread before drawing, after moving the camera
cw_geometry_stream_stats stats = cw_geometry_stream_update(
    cliff, camera, drawable_height, 1.5f);
uint64_t selected = cw_geometry_stream_triangles(cliff);

// At shutdown
cw_geometry_stream_close(cliff);
```

An invalid root returns NULL. The stream owns its group and retains the
material. Closing cancels reads and detaches the group. Update once per frame
before drawing. The last argument sets the target error in pixels. Zero
requests maximum useful detail. Regions with the largest projected coarse
error get first pick. The loader keeps the old detail during a change if
there is room for both levels. It skips missing or corrupt pages until you
reopen the stream.

Inspect `detail_bytes + pending_bytes` against the encoded detail budget
and `pending` against the read limit. A zero budget keeps only the root.
Account separately for `root_bytes`, decoded objects, the resource cache
and GPU allocations. Use `limited`, `peak_error_px` and `failures` to
diagnose visible loss of detail. These values depend on the camera and
read timing. Keep collision and gameplay independent of visual refinement.

Run `geometry-pages` for reproducible packing, `unit-stream` for cancellation
and damaged files, and `geometry-stream` and `geometry-motion` for rendering
and budget checks.

## Stream a static GLB scene

Pack the default scene (or scene zero if no default is set) into a new directory.
Use `--scene 2` to select a specific scene by zero-based index.

```sh
node tools/geometry-pages.mjs grove.glb assets/grove --scene --levels 4
```

The packer flattens the node hierarchy and preserves each mesh placement.
It packs each referenced mesh primitive once. Use static triangle meshes.
Bake animations, skins, morphs and GPU instance extensions before packing.

Read `scene.json` to see which GLB material indices each part uses. Supply
the materials and textures in your app. For example, if bark and leaves use
slots 0 and 1, give every other surface a fallback material.

```c
t3_material *slots[] = {bark, leaves};
cw_geometry_stream *grove = cw_geometry_stream_open_scene(
    "grove/geometry.bin", slots, 2, fallback, 16 * 1024 * 1024, 4);
if (grove) t3_object_add(&scene->base, cw_geometry_stream_group(grove));
```

Update and close the stream as for a single mesh. The group retains the
selected materials. A missing or unassigned slot with no fallback fails the
open. Use `cw_geometry_stream_open` to override all slots with one material.

All copies of a region share a read, a decoded page and a detail level.
The most demanding visible copy determines the requested detail. Compare
`triangles` with `placedTriangles` in the manifest to measure reuse.
`draws` counts region placements before renderer batching. Include the
instanced variants in your generated shader table when batching is enabled.

Run `geometry-scene` for the placement and material checks and
`geometry-placements` for host comparisons. The fixture places a two-part
mesh twice and draws 512 triangles from 256 unique triangles in two reads.

## Batch nearby copies

When a scene has thousands of static copies, open the same pack with
`cw_geometry_stream_open_batched`. This groups nearby copies of each region
into instanced meshes. Source nodes can appear in any order.

```c
cw_geometry_stream *grove = cw_geometry_stream_open_batched(
    "grove/geometry.bin", slots, 2, fallback, 16 * 1024 * 1024, 4, 128);
```

The last argument limits each batch to 2–1024 instances. Smaller batches
let the renderer reject more distant geometry at the cost of more objects
and draw calls. At open, the stream splits the longest axis of each set of
centers at the median until all batches fit. During an update it skips
individual sphere tests for batches outside the view. Surviving copies
still compete for the same shared level of detail across cameras.

Include instanced shader variants in the program table. Transparent
materials and regions containing mirrored, singular or sheared copies
keep individual meshes. Apply transforms to the parent group and avoid
relying on child order. The encoded page budget excludes instance buffers,
the placement index and other scene objects.

Inspect `batches`, `batch_tests` and `placement_tests` in the stream stats.
The test counters include forecast views and reset on each update. The
profiler records a `geometry.stream` zone on every update. The counters
`geometry.batch_tests`, `geometry.placement_tests` and
`geometry.detail_bytes` show the last update of the frame. The byte counter
includes pending reads.

- `geometry-batches` checks that 512 interleaved placements take 32 batch
  tests and 64 individual tests. `geometry-scene` compares the pixels with
  individual meshes at both coarse and full detail.
- `geometry-scale` traverses 100,000 placements of one 2,656-triangle tree
  for 180 native frames. It checks peak submitted triangles, placement tests,
  detail bytes and reads. It reports main-thread timings for 150 frames
  after warmup. See `out/gate/geometry-scale-{gl,webgpu}-timing.json` for
  renderer GPU time and sample coverage. The 265.6 million placed triangles
  measure reuse. Use the unique geometry tests below to measure page loading.

## Count selected triangles

Call [cw_geometry_stream_triangles](api:cw_geometry_stream_triangles) after
the update to check how much geometry the current level choices represent.
The stream updates a 64-bit total when it switches pages. Reading it costs
the same for ten regions or ten thousand. A coarse page counts until its
replacement is installed. Evicting detail restores the coarse count.

Each placement counts once, even inside an instance batch. Offscreen
regions still have selected pages. Compare the total with the renderer's
submitted triangles to see how much work the camera actually draws.
`PAGE_VERIFY_COUNTS=1` in the [sample](repo:samples/geometry_stream/main.c)
also counts the mesh indices directly every frame. Check that
`pages.count_checks` rises and `pages.count_mismatches` stays zero. Leave this cross-check off when timing.

## Traverse a large mesh

For a mesh with many unique regions, the stream builds a bounding sphere
around each complete block of 16 consecutive single placements. The packer
keeps nearby triangles together, so a camera can often reject the entire
block in one test. Surviving regions still use their individual bounds for
visibility and level selection. Repeated placements use the existing
instance path. A partial block at the end gets individual tests.

`placement_tests` counts individual tests after rejection. The stream also
checks the block bounds once per view. Move the parent group to reposition
the whole mesh. A region that leaves every view releases its outstanding
request and drops back to the coarse page.

Build the native `geometry_stream` sample and run either stress test
on a host with GL and WebGPU. Both generate a continuous relief, with
unique positions and normals for each section and the same index pattern.
Every region has one placement. Use a 64-bit Node process and point
`TMPDIR` at a volume with room for the generated pages.

| Command | Source triangles | Camera | Frames measured | Free temporary disk |
| --- | ---: | --- | ---: | ---: |
| `node tests/geometry-unique.mjs` | 100 million | Horizontal sweep | 150 of 180 | 4 GiB |
| `node tests/geometry-unique.mjs --200m` | 200 million | Figure eight | 690 of 720 | 8 GiB |

Allow several GiB of free RAM for the generator and packer. The larger
case builds a 2.4 GB GLB in memory. The camera runs with detail disabled,
then repeats with a 4 MiB budget. The test checks submissions, sphere
tests, page installs, evictions and the peak size of pending and installed
detail over the whole run. The root is always resident outside that budget.

Read `out/gate/geometry-unique-{gl,webgpu}.json` or
`out/gate/geometry-unique-200m-{gl,webgpu}.json`. Repeat both commands with
`--boundary` to insert `boundary-` before the backend in each filename.
Each run records the requested logical dimensions in `logicalWidth` and
`logicalHeight` and the drawable dimensions in `width` and `height`.
Compare p95 and p99
in `wallMs` for start-to-start intervals, `frameMs` for main-thread
frame work and `streamMs` for the streaming update within that work.
The trace includes nine extra frames to close the final interval and
collect late GPU results. These measurements exclude initial loading.

### Separate GPU work from streaming

Both traversal tests set `PAGE_TIMING=1` on the native sample. With
three.c v0.187.94 or newer the renderer can return up to four results
in one frame. The trace matches every completed query to the render
that issued it, including results that arrive out of order. Normal play
leaves the queries disabled.

Read `gpuMs.measured` and `gpuMs.missing` before comparing runs. A device
without timers reports `available: false`. With less than 95% coverage
the report omits the percentiles. Otherwise `gpuMs.slowest` gives the
source render frame, submitted triangles, GPU milliseconds and the
number of frames before the measurement arrived. GPU timestamps cover
renderer commands. Presentation and CPU page loading are outside that
interval. Frame, streaming and GPU work can overlap.

```sh
node tests/gate.mjs --gpu both geometry-scale
node tests/geometry-unique.mjs --200m --boundary
jq '.runs[] | {budget, wallMs, streamMs, gpuMs}' out/gate/geometry-unique-200m-boundary-webgpu.json
```

Compare coarse and detailed runs on the same adapter. If wall time rises
while both streaming and GPU time remain steady, inspect the main-thread
trace for submission cost or waits. Run `node tests/geometry-timing.mjs`
for controls covering delayed, missing and duplicate results.

See the [recorded traversal results](repo:benchmarks/geometry/README.md)
for both sizes and partition modes. Check the recorded summaries with
`node benchmarks/geometry/check.mjs` or pass `out/gate` to check fresh
runs. The two camera paths differ, so use the coarse control within
each size to measure the cost of loading detail.

## Share mesh pages across cameras

Pass all cameras to `cw_geometry_stream_update_views` in one call. Calling
the single-camera update for each player can discard detail needed by
another player. Use each viewport's actual height in pixels.

```c
cw_geometry_view views[] = {
    { .camera = player, .viewport_height = 1080 },
    { .camera = rear_view, .viewport_height = 240 },
    { .camera = next_camera, .viewport_height = 1080, .prefetch = true }
};
cw_geometry_stream_stats stats =
    cw_geometry_stream_update_views(cliff, views, 3, 1.5f);
```

Each region counts once. Its largest projected error across live views
determines the requested level. Camera order does not change the choice.
Each additional camera adds a frustum check per region. All views draw
the same scene group and share the stream's byte budget and read limit.

Use `prefetch` with a camera positioned at a planned cut or a predicted
location along a path. Supply that camera each frame while preparing the
shot. Clear its flag when it goes live. The engine uses spare capacity
for regions outside all live frusta, after reserving visible detail and
transitions. An overlapping forecast cannot raise a live view's requested
resolution. A tight budget or slow storage can still leave a coarse mesh
on the first frame. Dropping a forecast releases its unneeded pages.

`visible`, `refined`, `limited` and `peak_error_px` describe live views.
`ahead` counts ready offscreen refinements. `pending_ahead` is the forecast
portion of `pending`. Both byte counters include forecast work.

In `geometry_stream`, set `PAGE_SPLIT=4` to prepare the right camera
before it appears on frame 11. Compare with `PAGE_SPLIT=5`, which begins
loading on that frame. The `geometry-views` and `geometry-reveal` gates
check this transition, reversed camera order and a reduced budget.

## Keep detail near a threshold

If small camera movements repeatedly load and discard the same page, set
a release margin once after opening the stream.

```c
cw_geometry_stream_set_hysteresis(cliff, 0.15f);
```

With a 1.5 pixel target the stream still requests finer detail when the
coarse error exceeds 1.5 pixels. It can keep the finer page until the
coarse error drops to 1.275 pixels. The same rule lets an outstanding
read finish. Only visible regions qualify. The stream first reserves space
for every normal selection, so a retained page cannot take bytes needed
by another visible region. A margin of zero restores the default.
The function returns false for a missing stream or a value outside [0, 1).

Use the `geometry-motion` gate to compare the same camera movement with
margins of 0 and 0.15. The sample sets its pixel target from the initial
coarse mesh, then moves 0.1 units to either side of the starting point
every four ticks. Compare `pages.requests`, `pages.evictions` and
`pages.bytes` in the two captures. For your game, sample the differences
in the cumulative request and eviction counts between frames.

## Stream a color texture

Use `cw_virtual_texture` when the camera sees a known part of a large
opaque color image, such as a map. The game supplies the visible UV rectangle
and its on-screen size each frame. The loader chooses one mip level that fits
the view and the available slots. The shader looks up each tile in a page
table. A permanent low-resolution tile covers any missing detail.

Pack an opaque square sRGB PNG with the engine or desktop SDK.

```sh
node tools/texture-pages.mjs map.png assets/map 128
```

Choose 32, 64, 128 or 256 pixels per tile. The number of tiles per side
must be a power of two from 1 through 256. The packer averages colors in
linear light and copies a one-texel border from neighboring tiles for
bilinear filtering. Ship the entire output directory.

```c
// During setup, using a lit material with UVs
cw_virtual_texture *map = cw_virtual_texture_open(
    "map/texture.bin", material, 8, 4);

// Before drawing, for the top-left quarter of the image
cw_virtual_texture_stats s = cw_virtual_texture_update(
    map, 0, 0, 0.5f, 0.5f, 1280, 720);

// Before releasing the material
cw_virtual_texture_close(map);
```

The example uses an 8 by 8 atlas with 63 detail slots and up to four
concurrent reads. The default tile size gives a 1040 by 1040 RGBA atlas.
Inspect `atlas_bytes` and `table_bytes` for the image sizes. CPU copies,
GPU storage and resource caching each use memory. The material retains
the `cwvirtual` surface until close. Include its shader variant in your
program table as in `samples/virtual_texture`.

Use the image's UV convention, with (0, 0) at the first pixel row.
The shader clamps the UVs. A level of zero is full detail. A single atlas
slot forces the root, with zero wanted detail tiles. Moving the view
evicts tiles outside it and cancels their reads. A failed tile stays on
the fallback until it leaves and reenters the view. The atlas accepts opaque color data only.

The `virtual-texture-pan` gate compares a tiled image against a single
resident tile on both sides of a pan. The `texture-pages` gate checks
every edge and corner in the source tiles.

### Plan and pack large virtual textures

Use `cw texture` to estimate the size of a virtual texture before writing
any files. Start with a square, non-interlaced 8-bit RGB or RGBA PNG.
The image must be opaque. The input width divided by the tile size must
be a power of two from 1 through 256.

```sh
./cw texture map.png --tile-size 128
./cw texture map.png --tile-size 128 --max-bytes 100000000 --out assets/map
```

Without `--out`, the command reads the PNG header and reports
`packed: false`. It checks the dimensions and format. Pixel opacity,
scanline decoding and the remaining chunk checksums are checked during
packing. Choose 32, 64, 128 or 256 for `--tile-size`. The default is 128.

| Field | Meaning |
| --- | --- |
| `levels` | Width and page count for each mip, starting at full resolution. |
| `pages` | Number of output files, including the permanent root. |
| `tileBytes` | RGBA bytes in a single tile, including its border. |
| `totalBytes` | Sum of file sizes, including checksums and the root header. Filesystem allocation can be higher. |

For example, a 4096 × 4096 image at tile size 128 produces 1,365 files
totaling 92,279,472 bytes. A lower budget returns `TEXTURE_BUDGET` with
`overBytes`. Choose a new output directory inside an existing parent.
The packer processes successive rows and keeps a band of tiles at each
mip level. It publishes the directory only after the full PNG has
decoded and all tiles have been written. The output uses the same CVT1
format as `tools/texture-pages.mjs`.

## Share a texture atlas across views

Call `cw_virtual_texture_update_views` once before drawing the material.
For a map with an overview, a magnifier and a planned camera pan, supply
the UV bounds and projected size of each view. The final flag marks a
forecast. In this example the forecast is useful when its tiles fall
outside the live views.

```c
cw_texture_view views[] = {
    { 0, 0, 0.5f, 1,    256, 512, false },
    { 0, 0, 0.1f, 0.1f, 512, 512, false },
    { 0.5f, 0, 1, 1,    256, 512, true }
};
cw_virtual_texture_stats s = cw_virtual_texture_update_views(map, views, 3);
```

The loader chooses the mip for each rectangle using its pixel dimensions.
The sharpest resident tile wins wherever views overlap. All draws of this
material see that same mapping. Duplicate requests share a slot. Four
children covering an entire parent can replace it. If the live set is
too large, the loader raises the minimum mip until the set fits.

When zooming in, the loader can keep an existing parent visible until
finer tiles arrive. This uses spare slots after reserving the live set.
Forecasts use the remaining slots and read capacity. To prepare a pan,
pass the upcoming area with `prefetch = true` each frame and switch it
to a live view when the camera moves. Forecasts can use a coarser mip
under pressure. With only the permanent root available, every view draws
that image and the loader starts no reads.

Inspect `level` for the finest requested live mip. `wanted` and `ready`
count unique live detail tiles. `retained` counts temporary parents and
`ahead` counts ready forecast tiles. `pending_ahead` is the forecast
portion of `pending`. Invalid rectangles return a zero snapshot and leave
the atlas unchanged.

Run `texture-views` to compare mixed mip levels against full and coarse
references. The `texture-reveal` gate pans to the next quadrant on frame
12 and checks that the detail is visible on that frame.
