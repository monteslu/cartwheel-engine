# Profiling

What {{name}} measures and how to measure a change without fooling yourself. The profiler records where each millisecond of a frame goes, on every thread, and writes it as a trace you open in a timeline viewer. Beside it, the debug channel, the stats functions in the headers and the perf reports in `tests/` give totals.

## A frame on a timeline

`cartwheel/profile.h` records named zones on the main thread, every job worker and the native audio thread. The engine already has zones on every phase of a frame:

| Zone | What it covers |
|---|---|
| `frame` | the frame's work, from its start to the end of its render submission (the wait for the swap is not in it) |
| `input`, `debug.channel`, `resources.frame` | events and input, debug requests, resource loads finishing |
| `fixed_update` | one fixed tick (one zone per tick) |
| `tree.fixed_update`, `tree.update`, `tree.pre_render` | the scene tree's phases |
| `physics2d.step`, `physics3d.step` | a physics world's step |
| `anim.player`, `anim.tree`, `anim.ik` | an AnimationPlayer or AnimationTree advancing, the skeleton modifiers (IK) solving |
| `cloth.step` | a cloth or rope's step |
| `update`, `render` | the app's update and render |
| `pipeline.render`, `render3d.prepare`, `render3d.draw` | the render pipeline, the 3D scene's preparation and draw submission |
| `pass <name>` | each render pass (`pass scene`, `pass ssao`, `pass bloom`, ...) |
| `visibility.cull` | the visibility pass's culling |
| `r2d.flush`, `r2d.sort_batch`, `r2d.upload` | a 2D pass ending (`cw_r2d_end`): the whole flush, sorting the commands into batches, and on GL uploading the vertex and index streams |
| `text.glyph_bake` | one glyph baked into a font's cache (move these to loading with `cw_font_preload_range` / `cw_font_preload_text`) |
| `audio.mix`, `audio.hand_off` | the audio mixer (natively on SDL's audio thread, in a cart on the job pool), and a cart handing its frames to the host |
| `present` | the swap (natively) or a WebGPU frame's hand-back |
| `<zone>/job` | job chunks on any thread, named after the zone that submitted the job (`physics3d.step/job`) |

A game adds its own:

```c
#include "cartwheel/profile.h"

static void think(void) {
  CW_PROFILE_SCOPE("game.ai");       /* a zone until the end of the block */
  cw_parallel_for(n, 32, plan, ctx); /* its chunks show on the workers as "game.ai/job" */
}
CW_PROFILE_COUNTER("game.enemies", alive); /* a per-frame number: a counter track */
```

`samples/profile_demo` has something in every phase: 160 crates in a pile, an animation, a looping tone, and a job-pool zone of its own.

### Capturing a trace

Natively, set `CW_PROFILE_TRACE` to a file. Frames `CW_PROFILE_TRACE_START` (default 0) to that plus `CW_PROFILE_TRACE_FRAMES` (default 120) are recorded and the file is written when the last one ends, or at exit with what was recorded:

```sh
CW_FRAMES=200 CW_PROFILE_TRACE=trace.json CW_PROFILE_TRACE_START=60 CW_PROFILE_TRACE_FRAMES=60 build/native/samples/profile_demo
```

From a cart (or any running game) the debug channel does it: `profile trace <frames>` records that many frames and then answers with the trace's size, and `profile trace_get <offset>` returns the trace in pieces. `tools/cwtrace.mjs` does both through romdev and writes the file:

```sh
node tools/cwtrace.mjs build/cart-wgpu/carts/profile_demo.wasc -o trace.json --frames 60 --start 10
node tools/cwtrace.mjs --session <romdev session> -o trace.json   # a cart already running in romdev
```

```text
wrote trace.json: 60 frames, 4153 events, 24 threads, 3.943 ms CPU per frame
```

Code can ask for one too: `cw_profile_trace_json(frames, &len)` returns the last frames as the same JSON.

The file is Chrome trace event JSON. Open it in [ui.perfetto.dev](https://ui.perfetto.dev) (drag the file in), `chrome://tracing` or speedscope. Each thread is a track ("main", "worker 1" ..., "audio", "GPU"), each `frame` zone carries its frame and tick numbers, and the counters (`frame cpu ms` and the game's own) are counter tracks.

### Explain a slow frame

Use a {{name}} profile trace from a native build or a cart. The command
reads the JSON offline and writes one JSON result to stdout.

```sh
./cw timing trace.json worst --budget-ms 16.7
./cw timing trace.json 75
./cw timing trace.json worst --against after.json
```

`worst` picks the longest recorded interval, taking the earliest tie.
A number selects the recorded frame ID. Frame IDs start at zero. For
example, the 39th frame of a fresh run has ID 38. The default budget is
1000/60 milliseconds. A slow frame sets `overBudget` without failing the
command.

- `elapsedMs` spans one frame start to the next. `cpuMs` ends before
  presentation. `window` gives p50, p95, p99 and the count over budget
  for complete intervals. The last frame may only have a lower bound.
  In that case `wallComplete` is false and `overBudget` is null unless
  the lower bound already exceeds the budget.
- `main` groups zones by name, including presentation. Read `selfMs`
  to exclude nested work. Adding inclusive times would double count it.
  `gaps` separates unattributed time inside the CPU frame from time
  after it. A long gap after the CPU frame can warrant a host trace.
- `otherThreads` clips each thread's work to the selected interval.
  `passes` uses the GPU events' frame IDs, even when the displayed
  timestamps extend into another frame. A missing query supplies no
  timing. These lanes can overlap the main thread and one another.
- `opportunities` suggests experiments. With at least three comparison
  samples, `aboveMedianMs` estimates the excess over the other complete
  frames. Absent CPU zones contribute zero. A GPU pass is compared
  only with frames that sampled that pass. An excess is a lead to
  investigate. It cannot predict the saving from a particular change.
- `warnings` flags incomplete data. A profiler ring overflow suppresses
  CPU comparisons. A truncated GPU pass list suppresses GPU comparisons.

Record a second trace using the same build settings, hardware, input
and scene. With `--against`, the first trace selects the frame for both.
The command rejects a different tick or fixed-step count. Check that
gameplay and image content still match separately. In `comparison`,
positive deltas mean the second run was slower. A missing GPU sample
produces a null delta. Incomplete intervals give no wall-time delta.

For a working example, `node tests/timing-canyon.mjs --gpu webgpu`
compares River Canyon's first snag prompt with and without preloading
its glyphs. The test checks that the `text.glyph_bake` calls disappear
and compares the first and subsequent prompt images. Preloading moves
work to loading, so measure startup separately.

### Explain dynamic resolution changes

When a game feeds [dynamic resolution](rendering-3d.md#dynamic-resolution)
during a profile, the trace includes the controller's measurements.
On a Linux graphics host with GPU timers, try this stress test.

```sh
ninja -C build/native post_stack
node tests/dynamic-resolution.mjs
./cw timing out/gate/dynamic-gl.json stalls
./cw timing out/gate/dynamic-webgpu.json stalls
```

Inspect `resolution.steps`, then pass a step's `frame` to `cw timing` for
the surrounding CPU and GPU work. This is the frame when the controller
**received** the measurement. The GPU work that produced it ran earlier.
The command's `--budget-ms` applies to wall intervals. The controller
uses its own `budgetMs` for each sample.

| Field | Meaning |
| --- | --- |
| `sampleMs`, `priorMs` | Measured duration and the estimate available before the measurement. A fresh controller has no prior. |
| `errorMs` | Sample minus prior. A positive error means the controller underestimated cost. |
| `estimateMs` | Updated estimate at the old scale, before any scale change |
| `scale`, `nextScale`, `action` | Effective resolution fractions before and after the decision to hold, lower or raise |
| `samplesAtScale`, `over`, `under` | Dwell and pressure counters capped at 120, 12 and 90 samples respectively |

The `stalls` report includes the first ten scale changes, total changes,
mean and p95 absolute prediction errors and the worst prediction. An
`unexpectedOver` occurs when the prior fits the budget but the sample
exceeds it. `unexpectedUnder` counts the reverse. Only samples with a
prior contribute to prediction statistics. Every frame with an accepted
measurement contributes one observation, even if its wall interval is
unfinished. If a host submits several samples in one frame, the trace
retains the last and reports how many were omitted. Without observations
the report omits `resolution`.

The test deliberately forces sustained pressure with a 0.01 ms budget.
On an RX 7600, the native GL run reached 75% scale on frame 81, down
from frame 481 when the controller consumed just one total per batch.
It accepted 573 samples over 605 frames, up from 75. These frame counts
measure how quickly the scale responds. Use a representative game budget
and compare wall times and image quality before tuning a shipping game.

### Compare stalls over a replay

A change can fix the worst frame and introduce a hitch elsewhere. Use
`stalls` to check every complete frame interval in the capture. After
running the River Canyon test above, try a 120 Hz budget.

```sh
./cw timing out/gate/timing-webgpu-cold.json stalls --budget-ms 8.33 \
  --against out/gate/timing-webgpu-warm.json
```

Read `window` for mean frame time, FPS over the measured intervals,
percentiles, frames over budget, total milliseconds above budget and the
longest consecutive run over budget. Unfinished or missing frames break a
run. The ten runs with the most accumulated excess time appear in `runs`.
Use `peakFrame` as the frame ID for a detailed timing request.

Each run lists up to three main-thread zones and three GPU passes by
total exclusive time. Check `sampledFrames` for sparse coverage. An empty
list means there were no samples. A null list means the profiler dropped
data. CPU and GPU work can overlap. Timing alone cannot prove that a
pass caused a stall.

Both traces must have the same frame IDs, tick schedule and completion
flags. Under `comparison`, `recovered` counts frames that returned to
budget and `regressed` counts newly late frames. Check `worstIncrease`
and `largestDecrease` even when these counts match. The ten largest
absolute changes in excess time appear in `changes`. Time below budget
contributes zero excess. Repeat the measurement to separate persistent
changes from scheduling noise.

Inspect `comparison.work.increased` and `comparison.work.decreased` separately.
A hitch that moves from one frame to another can leave total excess unchanged.
Each group covers every complete interval whose excess changed in that
direction, including frames outside the ten largest changes. Within each
group, `main` and `passes` rank up to three changes in exclusive time in
the same direction. Use `peakFrame` to inspect the largest individual change
for that zone or pass. Follow `experiment` to test a possible explanation.

A main-thread zone missing from one recording contributes zero for that
frame. If either CPU trace overflowed, `main` is null. GPU measurements
count only where the same pass was sampled on both sides of the same frame.
Check `sampledFrames` and `truncatedGpuFrames` before drawing conclusions.
An empty GPU ranking can mean insufficient coverage. Zone and pass deltas
can exceed the change in wall time because work overlaps or shifts elsewhere.

For example, in one RX 7600M XT run, `comparison.work.decreased.main` pointed
to `text.glyph_bake` on frame 38. The frame comparison below showed 16 calls
before preloading and zero afterwards. The glyph work took 7.10 ms on GL
and 6.31 ms on WebGPU. The test also compares the images and race state.

```sh
./cw timing out/gate/timing-webgpu-cold.json 38 --against out/gate/timing-webgpu-warm.json
```

### GPU time per pass in the trace

Natively, `CW_PROFILE_GPU=1` (or `profile on gpu`, `profile trace <frames> gpu`) adds a "GPU" track with each render pass's GPU time, from the timer queries below. The durations are measured; their positions are not: each frame's passes are laid end to end from the start of that frame's render (or from where the previous frame's GPU work ended). The results arrive several frames late, so the last few frames of a trace have none. The track is off unless asked for because the timer queries cost some CPU time of their own (below). Carts never have it.

In split screen each view's run of a pass is its own entry, named for its view (`scene@v0` ... `scene@v3`, `ssao@v2`), so a pass that costs more in one view than the others shows, and the pipeline's own GPU work between passes is timed as steps: `views` (the views laid into the frame) and `resolve` (the multisampled scene resolved, and the depth copies the sky, effect and post passes sample). On WebGPU each pass is timed whole, from its first command to its last on the frame's encoder, so the renders three.c records for it (shadow maps, the screen-space G-buffer, probe captures, the volumetric fog's shadow tiles) count in its time.

### Map GPU scene time by region

When the scene pass is slow, check which parts of a still view take more
GPU time. Build `gi_room` on a native GL or WebGPU host with GPU timers.
Run the first command there. The second command also works offline.

```sh
GI_NONE=1 node tools/cwtrace.mjs build/native/samples/gi_room --tiles 3 --frames 240 --start 60 -o room.json
./cw timing room.json tiles --out out/room-times
```

Open `out/room-times/tiles.svg` to see the measurements. Each label shows
the region's median scene time minus the median for a one-pixel draw, in
milliseconds. Brighter cells have larger positive differences. An asterisk
marks a lower quartile at or below the one-pixel control's upper quartile.
The PNG has the same colors without labels. Omit `--out` for JSON alone.

During the scan, the profiler deliberately clips the scene draw to one
region per frame. Each sweep also includes a normal full draw and a
one-pixel draw. The engine shuffles their order to reduce the effects
of periodic stalls and missing timers. `--tiles N` selects an N by N grid
from 2 through 8 and enables GPU timing. It defaults to 15 sweeps. With
a custom launcher set `CW_PROFILE_TILES=N` alongside `CW_PROFILE_TRACE`
and allow enough frames for the scan. The profiler retains 1024 frames.

Keep one camera, fixed resolution, still objects and steady lighting.
Turn off camera jitter, temporal effects and adaptive quality. The checker
rejects changes to the camera matrices, viewport dimensions, draw count
or triangle count. Animation, material changes and shader work can still
vary at the same counts. Use a separate full render for visual checks
and ordinary frame timing. Split screen and cart captures are unsupported.

The JSON includes `full` and `control` distributions, plus a row per tile
in top-to-bottom, left-to-right order. Each `box` gives x, y, width and
height in scene pixels from the top left. `peakSlot` identifies the largest
positive median difference, or is null if there is none. Compare quartiles
and p95 before deciding whether a small difference warrants investigation.
Missing GPU timestamps are excluded and counted. Every tile and both controls
need five or more measurements. If coverage falls short, use more frames
or a smaller grid.

Submission, vertex processing and shadow work can recur in each draw.
GL also clears the color attachment before clipped draws. Keep the tile
times separate. To investigate a region, run the same view at the same
resolution with [overdraw and light counts](playtesting.md#inspect-the-captured-pixel).
Check a change with a fresh [full-frame replay](#compare-stalls-over-a-replay).

### Compare GPU regions after an edit

Record the same stationary view twice with matching frame numbers, ticks,
grid, resolution, camera and tile order. Use the same machine, GPU, driver,
backend, scene inputs and warmup. Change just the setting you want to test.

```sh
./cw timing before.json tiles --against after.json --out out/room-change
```

Open `out/room-change/tiles.svg`. Orange means a higher adjusted time and
blue means a lower one. The chart scales both colors to the largest absolute
median change in this comparison. Check the numbers before interpreting
strong colors. An asterisk means the middle half of the changes includes zero.

For each matching frame, the profiler subtracts the earlier scene duration
from the later one. It then subtracts the change in one-pixel time in the
same sweep. For example, if a tile takes 0.08 ms longer and the control takes
0.06 ms longer, that sweep contributes +0.02 ms to the tile. A higher cost
across the whole scene can disappear in this adjustment. Check the raw
full-scene times and run an ordinary replay before claiming an improvement.

The top-level report describes the first scan. Under `comparison`, `full`
and `control` summarize raw paired changes. `adjustedFull` and `tiles` give
the adjusted distributions. Each tile keeps its `raw` distribution too.
The `direction` field uses the quartiles as a descriptive check. Repeat the
experiment to measure run-to-run variation.

A missing timestamp in either scan drops that pair. A missing control pair
also drops that sweep from all adjusted measurements. Every distribution
needs at least five samples. Try `--frames 720` on both runs if WebGPU
readbacks are sparse. New traces record the backend and WebGPU adapter
IDs. GL lacks adapter IDs. Two older scans can still be compared with a
warning. A different recorded GPU identity or a mix of old and new traces
fails the comparison. Draw counts and triangle counts may change between
runs, with a warning, but must stay constant within each scan.

### Other profile requests

| Request | Reply |
|---|---|
| `profile on [gpu]`, `profile off` | start or stop recording (the last 1024 frames and up to 65536 zones per thread are kept) |
| `profile status` | on or off, compiled in or not, frames kept, the threads seen, a trace waiting to be read |
| `profile frames [n]` | the last n frames: `[frame, cpu_ms, wall_ms, ticks]` |
| `profile top [frames] [n]` | the n zones with the most exclusive time over the last frames, averaged per frame, with inclusive time, calls and threads |
| `profile clear` | forget what was recorded |

### What it costs

Compiled out (`-DCW_PROFILER=OFF` at configure time) the macros are empty. Compiled in but off (the default), a zone is one relaxed atomic load: 0.3 ns natively, about 1 ns in a cart. On, a zone reads the clock twice and writes 32 bytes into its thread's ring: about 55 to 90 ns natively on the 890M machine and about 0.5 to 0.8 us in a cart, where the clock is a call into the host. `profile_demo` records about 23 zones a frame on the main thread natively (0.001 ms a frame) and 55 in a cart (0.03 ms a frame). Consecutive job chunks under one name on a thread are recorded as one zone, which keeps that count low. The `profile-trace` and `profile-cart` gates hold the main thread's cost under 0.1 ms a frame and check that profiling changes nothing the game simulates.



## Ask a running game

Every debug app answers `stats` with the frame and tick, the job pool's thread count and work since the last call, and memory per allocation tag. Natively, from `samples/scene3d` after 30 frames:

```sh
CW_FRAMES=30 CW_DEBUG_CMDS='stats;pipeline' build/native/samples/scene3d
```

```text
{"frame":30,"tick":30,"time":0.483333,"threads":24,"jobs":0,"chunks":0,"mem":{"general":0,"core":1125894,"scene":546328,"render":5128,"render2d":168,"physics":0,...},"mem_total":1677518,"mem_peak":1677831}
{"hdr_format":"RGBA16F","timer_query":true,"max_samples":8,"gpu_ms":0.0296,"passes":[{"name":"lights","phase":"shadow","ran":true,"gpu_ms":0.0001},...,{"name":"scene","phase":"opaque","ran":true,"gpu_ms":0.0290},{"name":"ssao","phase":"post","ran":false,"gpu_ms":-1.0000},...]}
```

The same requests work in a cart through romdev (`wasm({op:'command', text:'stats'})`). Other commands report one subsystem each:

| Command | Reports |
|---|---|
| `stats` | frame, tick, job threads, jobs and chunks run, bytes per memory tag, total and peak |
| `pipeline` | every render pass with its phase, whether it ran, and its GPU ms; the HDR format and any program states three.c lacks |
| `phys` | each physics world's body, contact and joint counts, its state hash, and the library's own step time |
| `res [substring]` | loaded resources with type, state, references and bytes, and totals |
| `environment` | sky updates, fog, probe captures and baked lighting this frame |

## GPU time per pass

Native OpenGL submits the frame fence immediately after a swap. This
keeps an offscreen driver from buffering successive frames until a later
wait. The two-frame queue limit is unchanged. Replay the
[three-device pacing comparison](repo:benchmarks/gl-pacing/README.md)
with `node benchmarks/gl-pacing/check.mjs`.

On WebGPU, a combined linear depth and camera motion draw is charged
once to `velocity`. The same entry includes any later object motion draws.
The depth-only fallback stays under `resolve` in a GPU trace. The combined
duration includes both outputs, so use a separate draw for a controlled
comparison (`CW_TEST_VEL_COPY=0`).

Natively every render pass is wrapped in a `GL_TIME_ELAPSED` query (`EXT_disjoint_timer_query`) once timing is asked for (`CW_GPU_TIMERS=1`, the `pipeline` request, or the profiler's GPU track); otherwise no query is issued. The results are read back in a batch every 8 frames, only those at least 3 frames old, so they arrive 3 to 11 frames late. The native loop keeps the GPU at most two frames behind the CPU (a fence after each swap, as a swap chain does), so this holds with no display and with vsync off too, and a pass that starts late in a run is timed a few frames after it starts. Reading GL state makes the game's thread wait for the driver (with Mesa's glthread, for every command queued so far), so reading back every frame cost `profile_demo` about 0.5 ms of CPU a frame on the 890M (0.94 ms against 0.43 with timing off); read back in batches it costs about 0.06 ms. `cw_pipeline_pass_stats` gives each pass's latest time and a 1/16 exponential average, and `cw_pipeline_gpu_ms` the total of the passes that ran. A pipeline rendered from inside another pass is not timed separately (GL has one timer query open at a time): the enclosing pass's time includes it.

On native WebGPU each pass's render passes carry timestamp writes instead (the timestamp-query feature): draws into one target share a render pass and one pair of timestamps, and an open render pass closes when the timed pass changes, so every pass is timed however many draws it makes (a frame has room for 512 pairs; past that a warning says so and later passes go untimed). `tests/pass-timing.mjs` checks that every pass GL times is timed on WebGPU too, the post passes included.

A cart on WebGPU times its passes the same way when the host's device has the timestamp-query feature: romdev gives a cart one when it is loaded with `gpuTiming:true`, and the `pipeline` request then reports `timer_query` true and each pass's GPU ms. A browser host's device has no timestamps, and there every `gpu_ms` reads -1. Carts never issue GL timer queries: in Chromium on ANGLE's GL backend they made rendering nondeterministic, so on GL a cart's `timer_query` is false and every `gpu_ms` reads -1 on every host.

romdev also times a cart's frames from outside, on GL and WebGPU alike: `frame({op:'timing'})` (romdev's AGENTS.md) runs a span of frames and reports each frame's wall, CPU and GPU time (a GL_TIME_ELAPSED query around the frame on GL, the union of every pass's timestamps on WebGPU), per window and over the span, with debug fields and the `pipeline` reply read over the same frames, on the server's pinned test GPU. `tools/lib/romdev-timing.mjs` is the client a check uses. On the 890M it read night_street within about 10% of the native pass sums at every preset, on both backends; it includes the frame's fixed costs (UI, the final copy) that the pass sums leave out.

## GPU time at every preset

`tools/quality-range.mjs` runs each app natively at every graphics preset ([Graphics settings and presets](guide:rendering-3d)) on GL and WebGPU at 1080p, on the test GPU, and reads the pipeline's GPU time per pass after the last frame (`CW_GPU_TIMERS=1`, the `pipeline` request): a frame's cost is the passes' 16-frame averages summed, so work every few frames (a probe capture, a changing sky) counts by its share. A scene's `gpus` names the backends to measure it on. Run it inside the GPU suite: `node tools/with-gpu-suite.mjs quality-range node tools/quality-range.mjs [--apps open_world,terrain_demo] [--project <games tree>] [--scenes <file.json>]`. A games tree lists its scenes (an app, frames, start commands, an input script) in a JSON file. It fails an app whose presets do not order by cost (a preset dearer than the one above it, Ultra under High) or whose Very Low and Low are over their share of High (`--max-very-low`, `--max-low`; a scene in the list carries its own, from its measured floor: the engine's list is `tests/quality-range-engine.json`), and its control (`CW_TEST_QUALITY_FLAT=1`: every preset draws High's settings) must fail. The report (`out/quality-range/report.json`) has every pass's time at every preset.

`--host romdev` measures the same range from the built cart through romdev, no native run: each preset is a fresh deterministic load run to the same frame, and the cost is romdev's GPU time of the last 60 frames, the same measure on GL and WebGPU (the pipeline's pass times are in the report beside it). A cart that draws another size than `--lines` is loaded with romdev's preferred size instead of a seed. The control asks every preset for High. Since the host's time includes the frame's fixed costs, Very Low and Low may each be `--romdev-slack` (0.05) more of High than natively. A run romdev reports as noisy (another process on the GPU) is run again.

A pass whose time does not change between 1080p and 720p is not pixel-bound: shadow casters, water grids, particle simulation, light binning, the volumetric fog grid. The presets cut those (caster culling, Minimal shadows, the water grid and its cheaper surface on Very Low, fewer particles drawn, the fog grid off), since a lower resolution would not.

## Stats in the headers

Code (a game's own HUD, a test, a report) reads the same numbers directly. Each is cheap to call and returns plain counters:

| Function | Header | What it counts |
|---|---|---|
| `cw_mem_get_stats` | `cartwheel/core.h` | bytes and allocations per tag, total, peak |
| `cw_jobs_get_stats` | `cartwheel/jobs.h` | jobs, chunks, chunks per thread |
| `cw_pipeline_pass_stats`, `cw_pipeline_gpu_ms` | `cartwheel/pipeline.h` | per-pass GPU ms (native) |
| `cw_render3d_get_stats` | `cartwheel/render3d.h` | draw calls, triangles, programs, CPU ms of the 3D draw |
| `cw_r2d_get_stats` | `cartwheel/render2d.h` | passes, draw calls, batches, vertices, tile chunks, lights, texture uploads, shaped text runs |
| `cw_visibility_get_stats` | `cartwheel/visibility.h` | culling results and the visibility pass's CPU ms |
| `cw_particles_get_stats` | `cartwheel/particles.h` | particle systems, alive particles, simulation steps, draw calls, sort passes |
| `cw_world2d_stats`, `cw_world3d_stats` | `cartwheel/physics2d.h`, `physics3d.h` | bodies, contacts, joints, the step's own time |
| `cw_audio_get_stats` | `cartwheel/audio.h` | voices, mixed frames, underruns |
| `cw_res_get_stats` | `cartwheel/resource.h` | resources by state, payload bytes, cache hits, and read / decode / finish ms |

Times from these (`step_ms`, `cpu_ms`) are host-dependent: report them, never put them in a gate's compared `fields`. Counts (draw calls, alive particles, cluster references) are deterministic and make good gate fields.

## The perf reports

Each perf report is a scripted gate that prints a table, writes it under `out/perf/`, and checks only things that cannot drift: counts, that timings exist where they should, or that a budget holds. Each has a control: a report that timed nothing (or everything), or the same budget check against an impossible budget, must fail.

| Gate | Script or app | What it measures |
|---|---|---|
| `pipeline-perf` | `tests/pipeline-perf.mjs` | per-pass GPU ms of the full post stack at 1280 x 720 |
| `fx-perf-report` | `tests/fx-perf.mjs` | 100 000 GPU particles: frame work and GPU ms per host |
| `vis-perf-report` | `tests/vis-perf.mjs` | a 4500-mesh city culled vs unculled: draw calls, meshes, cull CPU, frame work |
| `showcase-perf` | `tests/showcase-perf.mjs` | the showcase scene at 1920 x 1080 through five time-of-day segments on every host, against a 16.7 ms budget |
| `perf-nodes`, `ui-perf`, `r2d-bench` | samples | node spawn/process/free, full and incremental UI relayout of about 5000 controls, 100k sprites in three submission variants; times are `perf.*` / `bench.*` debug fields, reported and never compared |

```sh
node tests/pipeline-perf.mjs --hosts native
```

```text
pipeline GPU ms per pass, post_stack_perf 1280x720 full quality, 240 frames (16-frame average)
pass           native
scene          0.161
ssao           0.245
bloom          0.139
...
total          0.735
ok   pipeline-perf (every running pass timed natively; idle passes untimed)
```

The frame measurement the reports share: a frame's cost is render end to render end with a 1-pixel readback after each frame, so the GPU work is drained and counted (a pipelined submission rate would look impossibly fast), averaged after settling frames, with the worst frame reported too. romdev's stepping is also timed from outside, since a deterministic host may virtualize clocks.

## Measuring a change: interleaved A/B

One run of A and one run of B tells you about the machine, not the change. The method the reports use (`tests/vis-perf.mjs` is the template):

1. Build both variants as separate apps (the visibility report's `vis_city` and `vis_city_off`).
2. Run them interleaved, A, B, A, B, for several rounds, so clock changes and heat land on both sides.
3. Drop the warm-up frames, take the median frame time per run, and report the median over rounds (or the median of per-round ratios).
4. Check a count that proves A and B differ in what they do (256 lights binned in A, none in B); a report that cannot tell the variants apart fails.
5. Note the machine's load and measure again when it is quiet before claiming a win. Measure both sides before naming a difference.

### GPU timing on an integrated GPU

An integrated GPU such as the 890M chooses its shader clock from how busy it has been, between 600 and 2900 MHz, and nothing a test may touch pins it: the driver's `power_dpm_force_performance_level` needs root, and neither `CW_WGPU_POWER` (which adapter WebGPU asks for) nor a pool's `CW_GPU_POWER` label reaches the clock. A run whose frames wait on the CPU (a game's simulation, a machine loaded by other builds) leaves the GPU idle for part of every frame, the clock sinks to its floor, and every pass then reads two to three times its time at speed. The pass timers are not wrong: the GPU really took that long at that clock. They measure the machine as much as the frame.

`tools/lib/gpu-clock.mjs` samples the pinned GPU's clock (`pp_dpm_sclk`) while a run measures: `const clk = gpuClock(); spawnSync(...); console.log(clockLine(await clk.stop()))` prints the mean clock and the share of samples at the floor. Read every GPU time beside it, and beside `uptime`. What makes a GPU comparison trustworthy:

1. A and B run back to back, round after round, in one hold of the GPU suite lock (one `tools/with-gpu-suite.mjs` around the whole comparison, never one per variant), so a change in the machine lands on both.
2. Each run's clock is printed. Compare rounds whose clocks agree; a round where A sat at the floor and B did not says nothing.
3. The median over rounds, of window means (a probe that captures every third frame must be averaged over its frames, not read in one).
4. A control that must fail (a variant known to differ by more than the claimed change), so the comparison can see a change of that size at all.
5. On a loaded machine a CPU-heavy game reads its GPU times at the floor clock throughout; a light one (most frames GPU-bound) runs at speed. Quote the clock, and measure again when the machine is quiet before quoting an absolute time.

Profile the build you ship: `scripts/build.sh` defaults to Release. Sanitizer and Debug builds (`BUILD_TYPE=Debug`, `scripts/sanitize.sh`) are for correctness, not timing.
