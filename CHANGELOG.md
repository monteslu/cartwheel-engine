# Changelog

What each release added, changed and fixed. Releases are git tags; each one's
prebuilt SDKs (one per target, see [docs/sdk.md](docs/sdk.md)) are on its
GitHub release. The guides in `docs/guides/` cover each feature in depth.

## v0.310.0 (2027-01-02)

- The [SDK](docs/sdk.md) installer now keeps one copy of the WASI
  system headers and libraries per checkout. Fresh Linux installs
  save about 440 MiB. A compiler refresh now verifies and unpacks
  the replacement SDK before replacing a working installation.

## v0.309.0 (2027-01-02)

- [Custom surfaces](docs/guides/rendering-3d.md) now bind raw depth as
  an unfilterable float on WebGPU, following three.js's compatibility
  path. Regenerate programs that use `depth: true` to fix blank frames
  on compatibility devices. This reads the same depth attachment
  directly, with no extra render pass or depth copy.

## v0.308.0 (2027-01-02)

- A [custom surface](docs/guides/rendering-3d.md) can now declare
  `{ texture: true, depth: true }` to read a render target's depth.
  The program builder also recognises indented surface exports.
- three.c v0.187.97 resolves an explicit depth texture from a
  four-sample WebGPU target. A later pass can use the closest
  surface depth for fog, focus and other lens effects.

## v0.307.0 (2027-01-02)

- Games can [add up to four title entries](docs/guides/game-shell.md) between Play and Settings.
  Use `cw_shell_set_title_items_n` to change the list while the game is running.
  Hidden entries keep their page indices. Existing two-entry calls work as before.

## v0.306.0 (2027-01-02)

- [Draw a custom title menu](docs/guides/game-shell.md) with `cw_shell_desc.draw_title`.
  Place each choice in canvas coordinates. The shell keeps controller and
  keyboard navigation and uses the same rectangles for mouse and touch.
  The native `shell_join` sample demonstrates the layout.

## v0.305.0 (2027-01-01)

- [Check the actual scene sample count](docs/guides/rendering-3d.md#check-antialiasing-on-the-device)
  with the `pipeline` debug command. The startup log also explains when
  WebGPU can use four samples for HDR.
- Updated three.c to v0.187.96. This fixes blank frames from unsupported
  WebGPU float resolves in custom targets and a race when several games
  generate their first shader tables at once.
- The ocean height test now honours the host selection in the scheduled
  native suite. Running without a host list still checks every player.

- [Check a subject against a moving background](docs/guides/playtesting.md#check-a-subject-against-a-moving-background)
  with `cw visual`. Use the benchmark's `presence` rule on screenshots at
  any resolution and follow the subject with per-frame boxes.

## v0.304.0 (2026-12-21)

- [Check subject visibility](docs/guides/testing.md#check-that-a-subject-stays-visible)
  across a motion clip. The optional `presence` rule reports matching pixel
  counts and the exact frames below the required minimum. Scoring and
  verification apply the same rule to the original captures.

- [Check for alternating frames](docs/guides/testing.md#require-movement-inside-the-playfield)
  in benchmark motion regions. The optional `maxReturnPixels` limit applies
  to each three-frame window during calibration, scoring and verification.

## v0.303.0 (2026-12-21)

- Update both wasmcart pins to 0.47.3. The packer lists missing launcher
  metadata and art. The cart SDK now follows the packer's local imports
  to include its new checklist module. See the [shipping guide](docs/shipping.md#check-the-cart-before-release).

- [Check motion inside the playfield](docs/guides/testing.md#require-movement-inside-the-playfield)
  in the source benchmark. Calibrate rules with `check-motion`, then
  freeze the same requirements for every engine. Schedule version 5
  reports failed regions and retains the costs of rejected attempts.

## v0.302.0 (2026-12-21)

- [Find missing or clipped lettering](docs/guides/playtesting.md#find-missing-or-clipped-lettering)
  with `glyphCheck` in `cw visual`. Compare each connected part of the
  approved lettering with a gameplay frame. Reports include the weakest
  group’s bounds, missing pixels and a color sample from each image.

## v0.301.0 (2026-12-20)

- [Stabilize camera-following bounce light](docs/guides/rendering-3d.md#follow-the-camera-with-bounce-light)
  with `LightProbeGrid3D.follow_hysteresis`. A small margin keeps head bob
  from recapturing the same two edges. Existing scenes keep their original
  snapping behavior.

## v0.300.0 (2026-12-20)

- [Check routes to generated targets](docs/guides/playtesting.md#check-routes-to-generated-targets)
  with `placements[].route` in 2D and 3D. Test recorded grids or obstacle
  positions, report disconnected targets and set a maximum path length.
  Tiles2D exposes its live navigation cells and patrol posts for replay.

## v0.299.1 (2026-12-20)

- Includes final-frame scoring when a timing study omits `finish`. The
  v0.299.0 tag failed SDK host validation before publication.

- [Measure how much input timing matters](docs/guides/playtesting.md#measure-a-jump-timing-window)
  with `cw balance`. Move a sequence of inputs across matched seeds,
  compare completion and win rates for weighted timing profiles and
  enforce a minimum winning window. Save verified win and miss recordings
  one frame apart with `--traces`.

## v0.298.1 (2026-12-20)

- [CPU playtests](docs/guides/playtesting.md#run-an-agent-playtest) reject
  error logs even when a game produces a complete trace. A missing level
  can no longer count as a successful recording or a loss in a balance study.
  Linux timeline searches identify the first affected frame. Network searches
  preserve `DIVERGED` and report the tick and hashes for a rollback mismatch.

## v0.298.0 (2026-12-20)

- [Detect repeated payouts during one visit](docs/guides/playtesting.md#detect-payouts-without-leaving-a-state)
  with `rewardLoops[].mode` set to `stay`. Search for a held-button exploit,
  replay the payments and subtract legitimate earnings from the same recording.
  Both stay and return rules accept `within` to bound the span of a payout streak.

## v0.297.0 (2026-12-20)

- [Mixed-resolution bounce lighting](docs/guides/rendering-3d.md#mix-probe-capture-resolutions)
  reuses six capture targets per active resolution. The two-room test
  dropped from 222 allocations to 12 over 18 frames on GL and WebGPU.
  Read `cw_gi_stats.grid_face_allocations` to track new targets per frame.
  Rebuild native callers for the extended stats structure.

- [Verify a published agent benchmark](docs/guides/testing.md#verify-a-published-benchmark-report)
  from the source checkout. The new `verify` action rechecks the study,
  recomputes the full report and points to the first changed field. It
  supports frozen projects and blind motion review.

## v0.296.0 (2026-12-20)

- [Character joint palettes](docs/guides/resources.md#compact-joint-palettes)
  now get a preflight check in `cw assets`. Bound skins above 256 joints
  fail with `SKIN_PALETTE`. Inspect unused slots or budget them with
  `unusedSkinJoints`. The optional `mesh.compact_skin` pack setting removes
  unweighted slots and remaps indices and inverse bind matrices. Review
  bone references before enabling it. The glTF importer cache refreshes once.

## v0.295.0 (2026-12-20)

- [Tune rollback delay and prediction](docs/guides/networking.md#tune-rollback-delay-and-prediction)
  across virtual loopback and paced UDP. `cw netbench --tune` tests up to
  16 combinations, checks every trial against budgets and the reference
  simulation, and returns a reusable plan. Recheck limits offline against
  the saved trials. Existing benchmarks keep their 16-tick window.

## v0.294.0 (2026-12-20)

- [Rollback benchmarks](docs/guides/networking.md#simulate-network-conditions)
  accept one-way latency, jitter, duplication and a network seed on virtual
  loopback and localhost UDP. Reports include copies per peer and identify
  peers that fail to confirm enough ticks. Offline comparisons check the
  network settings and still read earlier reports with the original defaults.

## v0.293.0 (2026-12-20)

- Native GL [dynamic resolution](docs/guides/rendering-3d.md#dynamic-resolution)
  now consumes complete frame totals from batched GPU queries in order.
  The RX 7600 stress test reached 75% scale on frame 81 instead of 481.
- [Inspect resolution decisions](docs/guides/profiling.md#explain-dynamic-resolution-changes)
  with `cw timing`. Traces expose the prior estimate, signed prediction
  error, controller budget and changes of scale.

- [Find connected sections of low contrast](docs/guides/playtesting.md#locate-a-weak-section-of-the-outline)
  with `cw visibility --weak-gap`. Inspect the affected pixels, compare
  lighting controls on those edges and set a `weakOutline` limit in `cw visual`.

## v0.292.0 (2026-12-20)

- [Search for moving targets](docs/guides/playtesting.md#track-a-moving-target)
  with `equalsField` and an optional tolerance. Replays verify the relation
  on every required frame. Misses retain both field values.

- [Preview compiler corrections](docs/guides/playtesting.md#verify-a-proposed-correction)
  with byte offsets and SHA-256 hashes before and after a proposed edit
  group. Failed builds leave the source untouched.

- [Check packed glTF opacity](docs/guides/resources.md#check-material-opacity)
  with optional `cw assets` budgets. Reports identify the mesh, primitive
  and material when the base alpha fails a mask cutoff or starts a blended
  surface at zero opacity.

## v0.291.0 (2026-12-20)

- [Review exact GCC and Clang fixes](docs/guides/playtesting.md#review-compiler-edits)
  in build failures. Diagnostics put errors first and preserve grouped
  replacements with one-based byte ranges. The CLI leaves source files alone.
- [Precompile shared headers](docs/guides/playtesting.md#precompile-common-headers-for-edits)
  with `EDIT_HEADERS` in Linux development modules. The 3D platformer
  includes a paired benchmark for code-only reloads.

- [Prepare up to 48 starter projects](docs/guides/testing.md#freeze-benchmark-inputs)
  from reviewed blank projects and the six supplied benchmark scenarios.
- [Run the forest benchmark in Godot](docs/guides/testing.md#run-the-godot-forest)
  using the same placements and replay as the other three engines.
  Forest grading now rejects stationary camera captures in either build.
  The [four controls](docs/guides/testing.md#reproduce-four-forest-controls) include 12,000 frame times.

## v0.290.0 (2026-12-20)

- [Benchmark native forest rendering](docs/guides/testing.md#run-the-native-forest)
  on GL and WebGPU with the same scene data as Bevy and Three.js.
  Recompute six paired comparisons from the published frame times.
  Studies can pin each API’s exact renderer string for one physical GPU.

- [Freeze benchmark inputs](docs/guides/testing.md#freeze-benchmark-inputs)
  for all 12 tasks from a source checkout. Pin starter and evaluator
  files before a study, stage a clean project for each attempt and
  reject changed files or missing staging records when scoring.

## v0.289.0 (2026-12-20)

- [Budget WebGPU texture memory](docs/guides/resources.md#budget-webgpu-texture-memory)
  with `cw assets`. Compare BC7 and RGBA8 profiles and see which KTX2
  images fall back because of dimensions or missing mip levels.
- Check texture and geometry payloads separately in rendered previews.
  Set absolute or growth limits for each. Rebuild clients using the
  expanded `cw_res_stats` structure and recapture memory baselines.
- Resource totals count glTF mesh and texture payloads once across
  subresource aliases. GL and WebGPU now sum generated mip levels
  exactly, including long, narrow images.

## v0.288.0 (2026-12-20)

- [Run rollback over local UDP](docs/guides/networking.md#run-rollback-over-local-udp)
  with `cw netbench`. Pace two to eight native processes at 60 Hz, check
  traffic in both directions on each link and budget wall-clock input
  confirmation and scheduling delay. Recheck the published trials offline.
- On reference divergence, both rollback transports report the peer, tick
  and expected and actual state hashes in the CLI error.
- Bind a native UDP transport to 127.0.0.1 with `cw_net_udp_loopback_new`.

## v0.287.0 (2026-12-20)

- [Benchmark rollback](docs/guides/networking.md#measure-rollback-cost-and-input-delay)
  for two to eight players with `cw netbench`. Budget local input delay,
  confirmation latency, resimulation work, bandwidth and memory. Recheck
  the published eight-player trials offline or run them in a desktop SDK.
  Live runs compare every confirmed tick with an all-local simulation.

## v0.286.0 (2026-12-20)

- [Check a subject's visible area](docs/guides/playtesting.md#catch-a-subject-shrinking-or-disappearing)
  with `cw visibility --min-pixels`. Use `--all --max-pixel-drop` to
  flag a sudden loss on either backend and inspect the two samples
  around the change. The checks work on existing object ID captures.

## v0.285.0 (2026-12-20)

- [Compare a subject across GL and WebGPU](docs/guides/playtesting.md#compare-subject-visibility-across-backends)
  with `cw visibility --min-iou`. Compare coverage even when object IDs
  differ. Add `--all` to check each diagnostic sample, locate the first
  failure and inspect a pixel that belongs to only one mask.

## v0.284.0 (2026-12-20)

- [Diagnose missing meshes](docs/guides/playtesting.md#diagnose-a-missing-mesh)
  with `cw visibility`. New object-ID captures record disabled drawables
  and their nearest hidden ancestors, including meshes with zero pixels.
  Failed `minPixels` checks link to the visibility report.
- Keep camera and animation updates running during packed diagnostic
  captures. Opaque rim-lit meshes now contribute to ID and overdraw
  masks. A [Jetski regression test](docs/guides/testing.md#check-a-vehicle-and-rider-separately)
  checks the stand-up hull, distant model and rider on GL and WebGPU.
- When a shader is missing, `cw capture` exports the reported program
  states for [table regeneration](docs/guides/playtesting.md#recover-a-missing-diagnostic-shader).

## v0.283.0 (2026-12-20)

- [Find small checkerboard patches](docs/guides/playtesting.md#find-small-checkerboard-patches)
  in `cw visual` with `tiling` and `motionTiling`. A new check catches
  alternating detail that the two-pixel filter can erase. Findings
  include the affected box, sample spacing, color channel, contrast
  and pixel evidence from both phases.

## v0.282.0 (2026-12-20)

- [Test a gameplay objective](docs/guides/playtesting.md#test-a-gameplay-objective)
  with `cw test PROJECT --objective NAME`. Agents can set a per-seed attempt
  budget, run parallel workers, diagnose a missed goal and minimize a winning
  route. The project defaults to `explore.json` for named goals and keeps
  `cw.json` for recorded tests. Help and command schemas describe both modes.

## v0.281.0 (2026-12-20)

- [Steer a running Linux simulation](docs/guides/playtesting.md#steer-a-live-game)
  with `cw timeline` and `advance`. A new Jetski campaign drives all five
  courses and checks every recorded frame against a fresh run.

- [Search for a rocket start](docs/guides/testing.md#find-a-rocket-start-on-five-courses)
  on all five Jetski courses. Compare fresh processes, parallel checkpoints
  and replay against two throttle timing controls.

- [Validate command arguments and responses](docs/guides/playtesting.md#look-up-one-command)
  with `cw capabilities COMMAND --schema`. The schemas reflect the options
  available in the running SDK.

## v0.280.0 (2026-12-20)

- [Search a single world in parallel](docs/guides/playtesting.md#reach-the-second-platform)
  with `cw explore --workers 8` on Linux. The search automatically uses
  timeline checkpoints. Seed batches still distribute workers across seeds.

- [Inspect outline contrast by adjacent object](docs/guides/playtesting.md#find-which-object-blends-into-the-subject)
  with `cw visibility`. Compare the effects of lighting on individual
  borders and probe the weakest pixel pair. In `cw visual`, use
  `edgeAgainst` to test a specific border.

- [Measure arena tail latency](docs/guides/networking.md#check-arena-tail-latency)
  and relay CPU with `cw netbench`. Recheck 12 recorded trials offline
  and set separate p99 limits for simulation, moves, acknowledgements
  and synchronization.

## v0.279.0 (2026-12-20)

This SDK also includes the frame pacing, surface tracking and asset checks
from the v0.277.0 and v0.278.0 tags. Those tags have no published SDKs.

- Flush the complete CI gate inventory before exiting. Slow readers
  could lose the last tests and incorrectly fail a release.

- Keep both texture names before the fractional shadow mode when generating
  clustered-light variants. Toggling shadows can now find the correct
  depth program for materials that combine color and alpha maps.

- [Regenerating shader tables](docs/guides/rendering-3d.md) now infers
  masked depth shaders from alpha-tested materials and matching solid
  casters. This covers older tables for skinned hair and instanced foliage.

## v0.278.0 (2026-12-20)

- Use [`normalChannelConflicts`](docs/guides/resources.md#inspect-texture-mappings)
  in `cw assets` to locate normal maps that share channels with occlusion,
  roughness or metalness. Standard packed ORM maps pass.

- [Track a surface through camera motion](docs/guides/playtesting.md#follow-a-surface-through-camera-motion)
  in `cw visual`. Compare moving textures after aligning each frame and
  inspect the corresponding pixels in both captures.

## v0.277.0 (2026-12-20)

- Submit native OpenGL frame fences immediately. In the
  [paired benchmark](benchmarks/gl-pacing/README.md), River Canyon's
  worst p99 on the 780M fell from 20.88 ms to 5.86 ms at 900p High.
- WebGPU timers now include the combined camera motion and depth draw
  in the velocity pass. The separate path remains timed.

- Added [per-run frame time budgets](docs/guides/playtesting.md#check-every-run-against-a-percentile-budget)
  to `cw optimize`. Find the worst p95 and p99 run and its exact frame
  across native and Chromium measurements.

- [Compare work on late frames](docs/guides/profiling.md#compare-stalls-over-a-replay)
  with `cw timing TRACE stalls --against AFTER`. Separate improvements from
  regressions and identify the peak frame for each CPU zone or GPU pass.

## v0.276.0 (2026-12-20)

- Preview replacement input offline with `cw branch --dry-run`. See the first
  changed control and how many frames differ. Both branch modes now reject
  unknown input fields before starting a game. Added command details for
  `build`, `run`, `branch` and `capabilities`.

- Added [authority p99 latency limits](docs/guides/networking.md#check-authoritative-simulation-latency)
  and `relayCores` to `cw netbench`. Replay the three recorded 512-player trials
  offline to identify a state age overrun hidden by the median.

## v0.275.0 (2026-12-20)

- Updated three.c to v0.187.94. [Large-world traversals](docs/guides/streaming.md#separate-gpu-work-from-streaming)
  and asset turntables collect all completed GPU queries on GL and WebGPU.
  Traversals report missing measurements and identify the slowest render.
- Fixed the geometry sample reading `PAGE_VERIFY_COUNTS` before the host
  supplied the setting. The optional direct triangle count now runs when requested.

- `cw explore --replay-baseline --max-segment-delay N` flags slower
  [segments of winning routes](docs/guides/playtesting.md#fail-a-replay-that-catches-up-too-late)
  even when an earlier pickup kept the finish on schedule.

- `cw assets --turntable MODEL --against DIR` now compares draw calls,
  triangles and median GPU time at matching angles, plus loaded resource
  bytes. [Set growth limits](docs/guides/resources.md#compare-rendering-costs-by-angle)
  to reject regressions even when the rendered views match.

## v0.274.0 (2026-12-20)

- `cw new` now writes [a runnable search plan](docs/guides/playtesting.md#search-a-new-project)
  alongside the fixed replay test for all four project templates.

- Added a [platform crossing example](docs/guides/playtesting.md#reach-the-second-platform)
  with serial and parallel route checks, replay verification and a
  reduced search budget that exposes the missing distance.
- Report [time and token savings on the same trial](docs/guides/testing.md#compare-time-and-tokens-on-the-same-trial)
  across engines and per task. Count tradeoffs, ties and shared successes
  that use half or a third of both resources.

## v0.273.0 (2026-12-20)

- Added [relay CPU and tail latency limits](docs/guides/networking.md#budget-relay-cpu-and-tail-latency)
  for `cw netbench` world trials. Recalculate the three recorded
  5,000-client trials offline.

- Added an optional [surface color check](docs/guides/playtesting.md#check-color-after-reprojection)
  to `cw visual`. Inspect changes inside moving objects even when their
  motion vectors land inside the previous silhouette.

## v0.272.0 (2026-12-20)

- Check [intermediate stage deadlines](docs/guides/playtesting.md#fail-a-replay-that-catches-up-too-late)
  in `cw explore` with `--max-stage-delay`. Inspect the original inputs
  at the missed deadline even when the route still finishes on time.
  Compare segment durations across seeds to locate where players lose or regain time.

## v0.271.0 (2026-12-20)

- Added [stage progress across seeds](docs/guides/playtesting.md#find-the-stage-where-a-search-stalls)
  to `cw explore`. Inspect the first recorded miss, unmet conditions,
  hold times and completion frames for ordered goals.

- Added the [packed velocity view](docs/guides/playtesting.md#fast-motion-and-coverage)
  for fast movement on GL and WebGPU. Probe each axis and check how
  much of the subject has usable motion with `minVelocityCoverage`.

## v0.270.0 (2026-12-20)

- Added [motion vector checks](docs/guides/playtesting.md#check-motion-vectors-against-visible-objects)
  to `cw visual`. Agents can locate pixels that project outside the
  previous silhouette using two captures of a replay.

- Track the shared shape of CPU-deformed instanced meshes alongside
  independent instance movement. Each batch keeps one vertex history.

## v0.269.0 (2026-12-20)

- Added opt-in [motion vectors for CPU vertex animation](docs/guides/rendering-3d.md#track-cpu-vertex-animation).
  TAA and motion blur can follow dynamic positions alongside morph targets
  and moving bones. Tracking is off by default.

## v0.268.0 (2026-12-20)

- Wind Arch uses three.c v0.187.93 to extract and light predicted terrain
  layers as they arrive. The [orbit test](docs/guides/streaming.md#measure-replacement-costs)
  separates sample preparation from surface shading.

## v0.267.0 (2026-12-20)

- Added `--elapsed-budget-ms` to every command. The CLI checks elapsed time
  after completion and keeps the result or original error. Persistent sessions
  measure requests independently. Timeline failures now include a category and
  suggested next action.

- Waiting CLI builds now wake on lock release with a polling fallback.
  `cw dev` exposes lock and configuration timings, including on build failures.

- Published [five edit benchmarks](benchmarks/edit-0.266.0/) for the v0.266.0
  Linux SDK and source checkout. CI checks the recorded edits, build times,
  tick results and paired statistics.

## v0.266.0 (2026-12-20)

- [Retry a named search](docs/guides/playtesting.md#choose-a-named-objective)
  with the same output path after a plan validation error. A misspelled
  objective can offer a command to validate a close match.

- [Find widely spaced repeats near the edge of a screenshot](docs/guides/playtesting.md#find-repeating-scenery).
  `cw visual` accepts `tilingWindows` for static textures and moving effects,
  including surfaces viewed in perspective.

- [Check performance evidence across GPUs](docs/guides/playtesting.md#choose-one-build-across-gpus).
  Hardware comparisons count the measurements available on each target.
  Specify `requiredEvidence` to reject incomplete comparisons before ranking builds.

- [Recover from a mistyped command or flag](docs/guides/playtesting.md#look-up-one-command).
  `cw` suggests matching names and points to command-specific help. Ambiguous
  matches offer a choice of read-only lookups. Worker counts outside 1–32
  return the allowed range before a run starts.

## v0.265.0 (2026-12-20)

- [Isolate test saves](docs/guides/testing.md#on-romdev-alone) on romdev v0.163.0
  and newer. Fresh cart tests, timings and traces now ignore prior saves and
  leave player progress untouched. Attaching a trace keeps the live session.

- [Diagnose a failed project check](docs/guides/playtesting.md#find-the-first-failed-project-test)
  with `cw verify --all`. The result identifies the first failing plan,
  the recording that failed and the first difference between trials.

- [Check color separation along an outline](docs/guides/playtesting.md#explain-subject-visibility)
  with `minChannelGap` and `minChannelGapP10`. A failed check points to
  the weakest RGB boundary pair in the original capture.

## v0.264.0 (2026-12-20)

- [Choose a named objective](docs/guides/playtesting.md#choose-a-named-objective)
  with `cw explore PLAN --objective NAME`. Share one set of controls across
  tasks, list available names on a missed lookup and replay the selected goal.
  Exploration accepts `--workers` as an alias for `--jobs`.

- [Discover commands](docs/guides/playtesting.md#look-up-one-command) with
  `cw --help` or `cw COMMAND --help`. Both return the versioned JSON from
  `cw capabilities` without running a game or changing a project.

- Added a [three.js to three.c guide](docs/guides/threejs-to-native.md) with a GLB export example, a C interaction, a desktop SDK replay and a Steam publishing checklist.

## v0.263.0 (2026-12-20)

- [Keep submerged objects visible](docs/guides/water.md#keeping-submerged-objects-visible)
  with `Water3D.keep_refraction`. A game can keep depth fading on Very Low,
  Low and Medium without increasing the quality preset for the whole scene.
  Existing scenes keep their current rendering costs.

- [Wind Arch](docs/guides/streaming.md#stream-a-density-field) now sits in
  a mountain basin with grounded boulders, grass, mineral grain and
  snow lines. The landscape bakes lighting once at startup. The sample
  ships its own six shader variants for GL and WebGPU.

## v0.262.0 (2026-12-19)

- [Check decision history during input repair](docs/guides/playtesting.md#explain-a-failure-with-a-passing-run)
  with `cw explain --decisions`. Inspect the first difference per
  event kind in offline comparisons and follow each saved removal
  from the edit to the failed check using its `why` arguments.

- [Follow a decision across frames](docs/guides/playtesting.md#follow-a-decision-across-frames)
  with `cw why RUN END --from START`. Inspect recorded input, physics and
  animation together. Compare two runs to find a temporary disagreement
  even when the final states match. Trace held controls to the frame
  when each value began, including presses before the selected range.

## v0.261.0 (2026-12-19)

- [Check tiling in perspective](docs/guides/playtesting.md#check-tiling-in-perspective)
  with `cw visual`. Mark a flat surface with `tilingPlane` to find
  repeated textures or animation at changing distances. Inspect
  matching points in the original screenshots.

- [Wind Arch](docs/guides/streaming.md#prepare-the-next-block) now
  samples terrain up to 16 ticks ahead using the same scratch grid
  and eight detail slots. Compare the two schedules in the orbit test
  and inspect how much work remains on demand. Reuse forecast results
  between ticks and [profile the tradeoff](docs/guides/streaming.md#measure-replacement-costs)
  between replacement cost and work on the intervening frames.

## v0.260.0 (2026-12-19)

- [Stream a density field](docs/guides/streaming.md#stream-a-density-field)
  with three.c v0.187.92. The Wind Arch sample refines up to eight
  blocks on GL and WebGPU. Its tests check the detail budget, image
  changes during refinement and agreement across hosts.

- [Review benchmark motion offline](docs/guides/testing.md#review-motion-offline).
  Schedule version 4 includes anonymous full-resolution clips. The scorer
  verifies the original and public frames, checks the player and reports
  repeated frames. Existing version 3 schedules keep their original rules.

## v0.259.1 (2026-12-19)

- [Create a game with a desktop SDK](docs/sdk.md#create-a-game-with-a-desktop-sdk).
  On Windows, macOS and Linux, use `cw new` to start a 2D or 3D project
  and `cw test` to build it and check gameplay. Desktop SDKs now support
  project plans, `verify --all`, `package` and `publish`. Cartridge exports
  use the matching cart SDK and its toolchains.
- Both 3D starters link their shader tables even when the game has a new
  name. Source and SDK playtests use separate native build directories.
- Windows builds replace changed assets on subsequent runs of `cw test`.
  The v0.259.0 tag failed this release check before SDK publication.

- [Check tabletop readability in the agent benchmark](docs/guides/testing.md#grade-a-tabletop-game).
  Schedule version 3 selects the same winning tick across engines. The
  scorer checks visible changes in occupied cells from two camera angles.
  Blind packets include both views and their empty controls. The scorer
  compares both player-by-player readings with the replay. Keep the
  original scorer for earlier schedules.

## v0.258.0 (2026-12-19)

- [Compare GPU regions after an edit](docs/guides/profiling.md#compare-gpu-regions-after-an-edit).
  `cw timing BEFORE tiles --against AFTER --out DIR` pairs matching frames
  and removes the change in one-pixel time from each sweep. The chart
  marks regions whose middle 50% includes zero. JSON keeps the raw times
  and paired changes. New scans record the backend and WebGPU adapter IDs.
- Native WebGPU profiling now allows six pending timestamp reads so that
  callbacks arriving several frames later lose fewer samples.

## v0.257.0 (2026-12-19)

- [Map GPU scene time by region](docs/guides/profiling.md#map-gpu-scene-time-by-region).
  Use `cwtrace.mjs --tiles 3` on a stationary native scene, then
  `cw timing TRACE tiles --out DIR` for a labeled SVG, a PNG and JSON.
  The profiler interleaves full-scene and one-pixel controls. The report
  checks frame coverage, camera stability and geometry counts, and excludes
  missing GPU timestamps.

## v0.256.0 (2026-12-19)

- [Inspect visible detail levels](docs/guides/playtesting.md#inspect-visible-detail-levels)
  with `cw capture --views lod`. Color the object mask by mesh level and
  count visible pixels on GL and WebGPU. The canyon replay shows adjacent
  chunks at different levels on the same wall.
- Set `maxLodLevel` in a `cw visual` region to catch coarse geometry even
  on a still frame. Probe the first offending mesh. Missing levels and
  altered legends fail verification.

## v0.255.0 (2026-12-19)

- [Verify triangle savings offline](docs/guides/playtesting.md#verify-triangle-savings-offline)
  with `cw budget --against BASELINE --culling`. Compare saved WebGPU
  readbacks, render traces and exact color pixels at matching frames.
  Require a percentage reduction with `--min-gain`. If a pixel changes,
  the report suggests a probe at its coordinates in the affected frame.

## v0.254.0 (2026-12-19)

- [Measure triangle rejection](docs/guides/playtesting.md#measure-triangle-rejection)
  with `cw capture --culling`. Native WebGPU color captures report tested,
  surviving and rejected triangles at each requested frame.
- [Cull hidden geometry during camera travel](docs/guides/rendering-3d.md)
  with three.c v0.187.91. Queue depth reads as soon as the grid is ready
  and use local depth to account for camera movement. The canyon test checks
  for fewer surviving triangles and identical pixels both at rest and in motion.

## v0.253.0 (2026-12-19)

- [Inspect an action at a stall](docs/guides/playtesting.md#inspect-an-action-at-a-stall)
  with `cw explore --diagnose`. Replay up to eight controls from a stalled
  route, compare their traces and find movement hidden by coarse coverage
  settings, even when the player returns to the starting state.
- [Refine coverage after a stall](docs/guides/playtesting.md#refine-coverage-after-a-stall)
  with `--diagnose --refine-coverage`. Use differences between controls
  to select narrower buckets and repeat the original search once. Keep
  the original verdict and compare the retry across all seeds.

## v0.252.0 (2026-12-19)

- [Reduce failed replays](docs/guides/playtesting.md#isolate-controls-in-a-failed-recording)
  with `cw minimize --timeline` or `cw test --minimize --timeline` on Linux.
  Reuse unchanged frames across edits, report the frames saved and confirm
  the smaller reproduction twice in fresh processes.
- Use `minimize --timeline` and `explain --timeline` directly on
  [gameplay module recordings](docs/guides/playtesting.md#isolate-controls-in-a-failed-recording),
  including TinyCC builds. The worker checks the host, module and packed
  assets against the recording before replaying the edits.

## v0.251.0 (2026-12-19)

- [Expand glTF instance transforms](docs/guides/resources.md#expand-gltf-instance-transforms)
  with `mesh.expand_instances`. Turn dense translation, rotation and scale
  streams into child nodes sharing one mesh before height fitting and
  collision baking. Invalid transforms identify their node and row.
- Update three.c to [v0.187.90](https://github.com/monteslu/three.c/releases/tag/v0.187.90)
  for faster name lookup when loading repeated placements.

## v0.250.0 (2026-12-19)

- [Budget placed geometry](docs/guides/resources.md#budget-placed-geometry)
  in `cw assets`. Find the largest mesh contribution to a default scene
  and flag nodes using unsupported GPU instance transforms.
- Update three.c to [v0.187.89](https://github.com/monteslu/three.c/releases/tag/v0.187.89).
  Large glTF meshes retain triangle primitives past 64. Shared mesh nodes
  keep independent transforms, child hierarchies and morph weights.

## v0.249.0 (2026-12-19)

- [Check for repeated rewards in the same area](docs/guides/playtesting.md#distinguish-return-trips-from-forward-progress)
  with `rewardLoops[].returnBuckets`. Inspect the departure and arrival
  coordinates for every trip and recheck a saved trace with different widths.

- [Budget a benchmark study](docs/guides/testing.md#budget-a-benchmark-study)
  with `node tools/agent-benchmark.mjs estimate protocol.json`. Choose 3 to
  100 trials per task. Track recorded usage and remaining allowances while
  reviews are pending. Existing three-trial schedules still work.

## v0.248.0 (2026-12-19)

- [Reduce locked borders](docs/guides/streaming.md#reduce-locked-borders)
  with `cw geometry --partition boundary`. On the 200-million-triangle
  relief this reduced the always-loaded root file from 290.0 to 195.7 MB.
  Median partitioning remains the default.

- [Count selected triangles](docs/guides/streaming.md#count-selected-triangles)
  without visiting every mesh. The geometry stream maintains the total
  across page swaps, evictions and instance batches.
- [Traverse 200 million source triangles](docs/guides/streaming.md#traverse-a-large-mesh)
  on a two-axis camera route. Both stress tests report p95 and p99 wall
  intervals and track the peak detail budget across the whole run.

## v0.247.0 (2026-12-19)

- [Identify the largest assets](docs/guides/playtesting.md#find-the-largest-assets-at-a-memory-peak)
  on the peak memory frame and on the slowest frame. Each owner reports
  its texture and geometry estimates, even after an unload or reload.

- [Limit texture and geometry memory](docs/guides/playtesting.md#limit-texture-and-geometry-memory)
  with `cw optimize --limits`. Find the run and frame where loaded texture
  and glTF geometry estimates peak together. Use `cw budget` to check
  individual frames, including startup and streaming transitions.

## v0.246.0 (2026-12-19)

- [Find a faint digit in a bright score](docs/guides/playtesting.md#find-a-faint-digit-in-a-bright-score)
  with `strokeCheck`. The text audit shows where contrast drops within a
  label and reports the colors on each side of the weakest stroke.

- [Check marker pixels](docs/guides/playtesting.md#check-marker-pixels) in `cw visual`
  and `cw capture --labels`. Agents can flag a missing dot, a covered rim or
  a wrong team color and inspect the affected pixels. The optional Lampline
  gallery test covers 267 cities across seven maps.

## v0.245.0 (2026-12-19)

- [Run multiplayer checks from a plan](docs/guides/networking.md#run-multiplayer-checks-from-a-plan)
  with `cw netbench`. Discover the schema, run repeated matches, compare
  medians and recheck individual trials against new limits offline.

- [Set budgets for the pickup race](docs/guides/networking.md#limit-pickup-race-costs)
  with `--max-move-ms`, `--max-rule-ms` and `--max-relay-mib`. A failed
  budget lists all violations alongside the completed gameplay checks.
- The relay frames grouped WebSocket messages in one allocation. Simulated
  players reuse storage for their local scoreboards. The [comparison](docs/guides/networking.md#separate-client-and-relay-costs)
  measures both changes independently.

## v0.244.0 (2026-12-19)

- [Check movement and scoring under load](docs/guides/networking.md#check-movement-and-scoring-under-load)
  with the pickup race in every SDK. Verify each client's view after
  every move. The relay now compares cells directly when a player crosses
  a boundary, reducing CPU time in crowded matches.

- [Run up to 1,024 simulated clients](docs/guides/networking.md#split-simulated-clients-across-threads)
  in one authoritative cell. `bench-authority.mjs --workers N` splits sockets
  across client threads and checks every receiver against acknowledgements.
  Reports include client RSS and the slowest group's scheduling lag.

## v0.243.0 (2026-12-19)

- Reserve the motion shader name `velmorph`. Software rendering checks now
  respect the native runner timeout for forest and prediction captures.
  Full CI distributes the work across the same 22 graphics jobs.

- Compare [edit latency](docs/guides/testing.md#compare-free-engine-workflows) with
  Bevy using `tools/agent-edit.mjs --bevy`. Each measured round includes
  incremental Rust compilation, process startup and first-tick verification.
  [Both 60-pair runs](benchmarks/edit-0.242.0/) include raw timings.

- [Detect repeated scenery at different sizes](docs/guides/playtesting.md#find-repeating-scenery)
  with `cw visual`. Set `motifScales` for stills and motion. Inspect each
  copy's location, scale, rotation and reflection in the report.

- [Search stalled routes in parallel](docs/guides/playtesting.md#search-for-a-way-out-of-a-stall)
  with `cw explore --timeline --jobs N` on Linux. Reuse shared action
  sequences, keep the same recovery order and budget, and report simulated,
  skipped and verification frames separately. Add `--diagnose` to record a
  stalled prefix and retrieve the next untested continuation if one remains.

## v0.242.0 (2026-12-19)

- [Inspect the v0.241.0 gameplay edit timings](benchmarks/edit-0.241.0/)
  against Godot 4.4, Godot 4.8 and Three.js. Run the direct Three.js
  comparison with `tools/agent-edit.mjs --three`.
- [Count unsuccessful attempts](docs/guides/testing.md#count-the-cost-of-unsuccessful-attempts)
  in the extended benchmark's time and token costs per acceptance. Compare
  paired score gaps, acceptance rates and costs with 95% bootstrap intervals.
- [Share command defaults across a project](docs/guides/playtesting.md#share-command-defaults-across-a-project)
  with `--config FILE`. Discover the schema in `cw capabilities`, override
  defaults on the command line and trace each result to its settings file.

## v0.241.0 (2026-12-18)

- [Choose a smaller verified pack](docs/guides/resources.md#choose-a-smaller-verified-pack)
  with `cw assets --optimize`. Compare mesh and archive compression, check
  decoded model data against the regular build and get reusable import
  settings. Reviewed assets keep their file hashes.
- Enable `mesh.exact_indices` with mesh compression to preserve triangle
  corner order in base meshes and generated detail levels.

## v0.240.0 (2026-12-18)

- [Share authoritative updates in dense cells](docs/guides/networking.md#share-authoritative-updates-in-dense-cells).
  Compact clients can receive the same encoded group while each sender
  keeps its own acknowledgement in order. The load test reuses client
  state buffers and checks every delivery.

- [Deploy and select a regional relay](docs/guides/networking.md#deploy-and-select-a-regional-relay).
  Check readiness and response times across compatible endpoints. Drain a
  relay while existing games finish and returning players reconnect. SDKs
  include the selector and an example Linux user service.

## v0.239.0 (2026-12-18)

- [Find and verify a passing input change](docs/guides/playtesting.md#find-and-verify-a-passing-input-change).
  Compare a failed branch to a nearby passing case offline, then test
  individual input changes on the original executable. Batch repairs
  exclude scripts that leave timing checks unfinished.

- [Measure authoritative input under sustained load](docs/guides/networking.md#measure-authoritative-input-under-sustained-load).
  Run the SDK benchmark at a fixed input cadence, verify every recipient
  and set budgets for state age and superseded commands.

## v0.238.0 (2026-12-18)

- [Reuse simulation checkpoints](docs/guides/playtesting.md#reuse-simulation-checkpoints).
  Linux agents can send multiple input batches to `cw simulate PLAN --stdio`.
  Frame budgets account for retained workers and each batch keeps an
  independent replay and optional traces.

- [Diagnose and minimize a simulation branch](docs/guides/playtesting.md#diagnose-and-minimize-a-simulation-branch).
  Compare saved input and state changes against a passing case offline.
  Reduce a failed case directly after verifying a fresh replay.

## v0.237.0 (2026-12-18)

- [Inspect an interrupted simulation](docs/guides/playtesting.md#inspect-an-interrupted-simulation).
  An early quit saves the terminal state, observed work and a standalone
  replay plan. With `--traces`, `cw inspect` checks the interrupted path
  offline, including quits during the shared prefix.

- [Budget a simulation batch](docs/guides/playtesting.md#budget-a-simulation-batch).
  `cw simulate --dry-run` counts repeated prefix frames and the work saved
  by branching. `--max-frames` rejects oversized runs before starting workers
  and reports how many workers fit. `--workers` and `--jobs` select the same
  worker pool.

## v0.236.0 (2026-12-18)

- [Traverse a large mesh](docs/guides/streaming.md#traverse-a-large-mesh).
  The geometry streamer skips blocks of offscreen regions and tracks the
  previous view's candidates to retire detail. An optional GL and WebGPU
  test traverses 100 million unique triangles with two detail budgets.

## v0.235.0 (2026-12-18)

- [Check a geometry budget](docs/guides/streaming.md#check-a-geometry-budget).
  `cw geometry` measures exact root and total sizes before writing GLB pages.
  The packer reuses partition buffers and streams coarse pages directly
  into the root file. Existing CWG1 and CWG2 assets remain compatible.

- [Plan and pack large virtual textures](docs/guides/streaming.md#plan-and-pack-large-virtual-textures).
  `cw texture` reports mip sizes and checks an optional output budget.
  The PNG packer streams rows through the mip levels and preserves the
  existing CVT1 tile format.

## v0.234.0 (2026-12-18)

- [Inspect a simulation batch offline](docs/guides/playtesting.md#inspect-a-simulation-batch-offline).
  `cw inspect BATCH FRAME --case N` reads saved state after a rebuild.
  `cw check BATCH RULES.json` tests new rules on one or all traced branches
  and evaluates their shared prefix once.

- [Compare simulation branches across builds](docs/guides/playtesting.md#compare-simulation-branches-across-builds).
  `cw verify` checks every branch in a simulation batch. `cw retest` repeats
  repaired branches and protects passing ones. Add `--traces` to `cw simulate`
  to see which frame and fields changed.

## v0.233.0 (2026-12-18)

- [Replay one simulation case](docs/guides/playtesting.md#replay-one-simulation-case).
  `cw replay BATCH --case N` checks the executable and inputs, then compares
  a fresh recording with the selected branch’s trace hash and verdict.

- Inspect unfinished timing checks when rewinding or running parallel
  simulations. `cw simulate` saves the first pending case as `pending.json`.
  `cw check` and `cw simulate` accept `--strict` to reject incomplete evidence.
  Plan validation warns about checks outside the available frames.

- [Find timing violations during search](docs/guides/playtesting.md#find-timing-violations-during-search).
  `cw explore` checks temporal rules on each route and confirms failures
  in a reduced replay. Use `from` to skip setup and `pendingTemporal` to
  identify checks that still need more frames.

## v0.232.0 (2026-12-18)

- [Check gameplay over time](docs/guides/playtesting.md#check-gameplay-over-time).
  Replay and `cw check` can enforce response deadlines, sequences, legal
  transitions, dwell times and cooldowns.

- [Check frame pacing across runs](docs/guides/playtesting.md#check-frame-pacing-across-runs).
  Budget recurring misses, cumulative excess, adjacent frame swings,
  paired frame regressions and time between Chromium game calls.

- [Trace delayed field changes](docs/guides/playtesting.md#trace-a-delayed-field-change).
  `cw why --field` finds earlier differences between runs and shows the
  nearby device events, action decisions and UI handling.

- [Explain the slowest measured frame](docs/guides/playtesting.md#explain-the-slowest-measured-frame).
  `cw optimize` pairs the peak interval with the same frame's phase times
  and render counters. Chromium also reports time between game calls.
  Query a retained interval directly with `perf frame 42`.

## v0.231.0 (2026-12-18)

- [Budget render target memory](docs/guides/playtesting.md#limit-render-target-memory).
  `perf N` reports the largest pipeline attachment set over the measured
  frames. `cw optimize` checks its peak across every run.

- [Find stalls across repeated runs](docs/guides/playtesting.md#reject-isolated-stalls).
  Native and Chromium profiles retain ordered frame times. Enforce peak
  and consecutive frame limits and locate the run and frames that failed.

- [Choose one build across GPUs](docs/guides/playtesting.md#choose-one-build-across-gpus).
  `cw optimize --matrix` checks binary hashes and requires every target to
  pass. Added Radeon 610M at 720p and RX 7900 XTX at 1440p Ultra.

- [Check benchmark sensitivity](docs/guides/testing.md#check-whether-one-task-decides-the-result).
  The scorer shows which engine pairs change order when a single task is
  omitted, including ties and failed attempts.

- [Detect collapsed texture transforms](docs/guides/resources.md#inspect-texture-mappings).
  `cw assets` identifies material slots where zero scale turns a texture
  into a stripe or flat color. The report names the affected UV axes.

## v0.230.0 (2026-12-18)

- [Compare packaged launcher art](docs/shipping.md#compare-launcher-art-before-tagging).
  `cw art` checks the images inside a built cart. Agents can compare two
  releases and flag reused pictures, duplicate screenshots and missing shots.

- [Compare multiplayer bot strategies](docs/guides/playtesting.md#compare-three-or-more-seats).
  Run every seat order for each lineup and seed. Separate seat advantage
  from strategy wins and replay an entire set of games when a result changes.

- [Compare mesh proportions](docs/guides/playtesting.md#check-mesh-scale).
  A visual region can check each matching mesh against a reference length
  in the same frame and point to the surface that failed.

## v0.229.0 (2026-12-18)

- [Verify Bevy web ports](docs/guides/testing.md#grade-a-web-port). The
  browser control runs the native pickup system compiled to WebAssembly.
  It checks keyboard input, reload, timeout and restart. All twelve tasks
  now have Bevy controls for testing the graders.

- [Measure Bevy forest optimizations](docs/guides/testing.md#run-the-bevy-forest).
  Run the same 1,250-tree course and input as Three.js. Check five pairs of
  release builds with GPU completion timing and separate 1080p captures.

- [Grade rendering repairs in Bevy](docs/guides/testing.md#grade-a-rendering-repair).
  Compare 18 GPU captures from the original station, a stable reference and
  the submitted repair at two camera distances.

- [Run four engines in one arena](docs/guides/testing.md#grade-a-multiplayer-arena).
  Bevy players and spectators now exercise WebSocket reconnection, score
  recovery and rejected spectator input alongside native, Godot and Three.js peers.

- [Grade Bevy races](docs/guides/testing.md#grade-a-one-lap-race) with the
  same finish ticks, three GPU captures and eight stuck-driver checks used
  for Cartwheel Engine, Godot and Three.js.

- [Measure bloom per material](docs/guides/playtesting.md#measure-bloom-spread-and-lost-detail).
  Inspect the affected slots on a shared mesh and exclude edges between finishes.

- Detect [shimmer and alternating surfaces](docs/guides/playtesting.md#find-shimmer-and-clipped-tones)
  in captures with repeated frames. Set `flickerHold` on visual check
  regions to allow up to 15 repeats between changes. Each finding traces
  one pixel through four observations with probe commands for scene captures.

- [Compare intermediate stages](docs/guides/playtesting.md#find-a-delayed-or-missing-stage)
  across builds. A failed baseline replay now points to the first missed
  stage and shows the unmet conditions at its previous completion frame.

## v0.228.0 (2026-12-18)

- [Verify a visit or patrol](docs/guides/playtesting.md#verify-arrival-at-a-destination)
  with `reach` in a gameplay search. A replay checks each stop for the
  requested duration and rejects disconnected routes.

- [Search live 2D grids and 3D navigation meshes](docs/guides/playtesting.md#find-a-path-using-scene-nodes)
  by naming a character and a point or moving node. Use `nav_watch`
  to follow up to four path lengths on native or cart builds.

- [Find synchronized copies of an effect](docs/guides/playtesting.md#find-repeating-scenery)
  against different backgrounds with `cw visual` and `motionMotifs`.
  Inspect three matched regions and their pixel changes across both frames.

- [Read live controls](docs/guides/playtesting.md#read-controls-from-a-running-game)
  in `cw explore` after setup. Each seed records the selected seat and
  searches from the requested frame. Offline validation stays simulation-free.

- [Discover simultaneous inputs](docs/guides/playtesting.md#discover-simultaneous-inputs)
  with `discover.pairs`. Try key, button and axis combinations after
  individual controls and keep secondary controller inputs on their pad.

- [Search without naming buttons](docs/guides/playtesting.md#search-without-naming-buttons)
  with `cw explore`. Use `discover` to try distinct inputs from a recorded
  seat and replay the result without the original catalogue.

## v0.227.0 (2026-12-18)

- [Render clearcoat normals on UV1](docs/guides/resources.md#inspect-texture-mappings)
  with three.c v0.187.88. Recapture project shader tables for models that
  use a separate set of clearcoat coordinates.

- [Exclude earned payments](docs/guides/playtesting.md#exclude-earned-payments)
  from reward-loop checks. Set rates for pickups and spending and inspect
  the surplus on each trip in a search or offline replay.

- [Read individual numeric array elements](docs/guides/debug-channel.md#read-one-array-element)
  in the debug channel, replay plans and gameplay searches. A new Fighter
  integration checks both players’ health and replays the route without
  the attack as a failing control.

- [Page through all offline search results](docs/guides/playtesting.md#look-up-a-working-example)
  with `cw docs`. Misspelled API names, node members and guide IDs now
  suggest nearby entries with commands to open them.

- [Look up one command](docs/guides/playtesting.md#look-up-one-command)
  with `cw capabilities COMMAND`. The CLI rejects repeated options and
  empty values before starting work and points to the relevant lookup.

- [Compare agents by task](docs/guides/testing.md#run-the-extended-agent-benchmark)
  with `byTask` in the extended benchmark report. Inspect matched trials,
  missed checks, budget overruns and failure IDs for each engine.

## v0.226.0 (2026-12-18)

- [Load glTF texture transforms](docs/guides/resources.md#inspect-texture-mappings)
  with three.c v0.187.87. Packed models retain independent atlas mappings
  and clearcoat normal maps. Use `cw assets` to budget additional texture
  views and catch unsupported UV sets and extension maps.

- [Preserve motion vectors](docs/guides/rendering-3d.md#motion-vectors)
  as an instance pool grows or shrinks. Use `cw_velocity_remap_instances`
  when objects swap slots or teleport.

- [Review captures without engine labels](docs/guides/testing.md#review-captures-without-engine-labels)
  in the agent benchmark. Export shuffled screenshots without PNG metadata
  and verify returned visual grades against the original captures.

- [Check intermediate match states](docs/guides/networking.md#check-intermediate-match-states)
  with `cw netsearch`. Require a score by a deadline or limit player deaths
  and verify each observation against the independently replayed match.

## v0.225.0 (2026-12-18)

- [Find a passing input change](docs/guides/playtesting.md#find-a-passing-input-change)
  with `cw test --cases FILE --repair-input`. Replay a matching control,
  isolate the necessary edits and verify the passing trace while preserving
  the original failure.

- [Check mesh scale](docs/guides/playtesting.md#check-mesh-scale) with
  `cw visual`. Bound each visible rigid mesh in world units and probe
  the surface that failed, optionally selecting by material.

- [Compare Bevy gameplay](docs/guides/testing.md#compare-bevy-gameplay)
  with Cartwheel Engine, Godot and Three.js on seven CPU tasks. The grader
  uses a locked Rust build and repeats each route in a fresh process.

## v0.224.0 (2026-12-18)

- [Check a search before building](docs/guides/playtesting.md#check-a-search-before-building).
  `cw explore PLAN --validate` flags contradictory goals and searches
  that cannot run long enough to finish their ordered stages.

- [Diagnose a search in one command](docs/guides/playtesting.md#diagnose-a-search-in-one-command).
  `cw explore PLAN --diagnose --minimize` reports the missed goal or guard
  violation alongside the recorded inputs and a replay command.

- Refresh the native node registry before generating or checking API docs
  in a configured build. The v0.223.0 tag did not publish SDKs.

- [Try actions in parallel](docs/guides/playtesting.md#try-actions-in-parallel)
  with `cw explore PLAN --timeline --jobs N` on Linux, even for a single seed.
  Results keep plan order. Use `--attempts N` to set the budget per seed.

- [Directional hull drag](docs/guides/water.md#directional-hull-drag) lets
  boats resist sideways drift while gliding bow-first. Set `drag_area` on
  `Buoyancy3D` to tune each local axis. Existing scenes keep their old motion.

- [River wakes](docs/guides/water.md) now use hull speed relative to the
  current. A drifting boat no longer stamps a false wake, and fast water
  passing a stationary hull can trigger ripples and entry splashes.

## v0.222.0 (2026-12-18)

- [Investigate failures in one test command](docs/guides/playtesting.md#diagnose-and-reduce-a-test-failure).
  `cw test --diagnose --minimize` reports input routing and saves a
  confirmed reproduction. Parallel batches compare the first failed
  case by index with a passing case that uses the same checks.

- [Measure foot contact on a tilting platform](docs/guides/animation.md#check-feet-on-a-tilting-surface).
  `cw stance` can remove the full rotation and translation of the
  support and flag the first frame above or below a height budget.

- [Scan repeating scenery faster](docs/guides/playtesting.md#find-repeating-scenery).
  Reuse FFT plans, process adjacent columns together and skip the
  transform when no pixel can meet the detail threshold. The 25-frame
  forest scan produced byte-identical JSON before and after the change.

- [Run seven more benchmark tasks in Three.js](docs/guides/testing.md#compare-direct-threejs).
  Replay the same thin-wall collision, scoring regression and per-player
  undo scenarios in Cartwheel Engine, Godot 4 and Three.js. Prepared projects
  include a standalone recording for reproducing the original behavior.
  Test sign repairs and browser exports in Chromium. Run native, Godot
  and Three.js clients together through disconnect and recovery.
  Measure a forest replay in five alternating pairs with GPU fences
  and separate 1080p captures.

## v0.221.0 (2026-12-18)

- [Trace a press through one frame](docs/guides/playtesting.md#follow-input-through-one-frame)
  with `cw why RUN FRAME`. Compare UI handling, mapped actions, gameplay
  decisions and state changes offline. Tracing now includes keys, mouse
  buttons, wheel directions, touch slots and pad axis crossings.

- [Isolate label sharpness and contrast](docs/guides/playtesting.md#isolate-text-over-detailed-backgrounds)
  with `cw capture --labels` and `cw visual`. Compare normal, black and white
  glyph fills over the same scene on GL and WebGPU.

- [Search the local manual](docs/guides/playtesting.md#look-up-a-working-example)
  with `cw docs`. Follow results to sample code and look up inherited node
  properties, signals, C types, macros and three.c functions offline.

- [Compare stalls over a replay](docs/guides/profiling.md#compare-stalls-over-a-replay)
  with `cw timing TRACE stalls`. Rank consecutive late frames and identify
  new and recovered misses across aligned captures.

## v0.220.0 (2026-12-18)

- [Validate replay plans](docs/guides/playtesting.md#validate-a-replay-plan)
  with `cw validate`. Check individual plans or batches before building.
  Report unreachable inputs, late commands and unused axes. Use `--strict`
  to fail on warnings.
- [Compare direct Three.js](docs/guides/testing.md#compare-direct-threejs)
  with Cartwheel Engine and Godot in five source checkout graders. Compare
  tick traces for double jumps, racing, swimming, tabletop and dungeons.

## v0.219.0 (2026-12-18)

- [Remove unused glTF resources](docs/guides/resources.md#remove-unused-material-resources)
  with `mesh.prune_unused`. Report removed materials, textures, images and
  samplers on cold and cached imports. Reject material or texture index
  changes that break scene UID references.
- [Compare model previews](docs/guides/resources.md#inspect-a-model-from-every-side)
  with `cw assets --turntable MODEL --against DIR`. Check every view,
  locate changed pixels and measure byte savings. The preview now covers
  additional skinned and textured material combinations and reports
  missing shader states on render failure.

## v0.218.0 (2026-12-18)

- [Reduce rotation keyframes](docs/guides/resources.md#reduce-linear-keyframes)
  with `animation.rotation_error_degrees`. Bound local angular error between
  keys and preserve the direction of turns. The setting is opt-in.

- [Find repeated scenery](docs/guides/playtesting.md#find-repeating-scenery)
  with `cw visual` and `motifs`. Locate three matching patches at irregular
  intervals, even after quarter turns or reflections. Inspect their
  relative orientations, scene objects and material slots.

## v0.217.0 (2026-12-18)

- [Search multiplayer inputs](docs/guides/networking.md#search-alternative-multiplayer-inputs)
  with `cw netsearch PLAN`. Rank changes by a gameplay field and independently
  verify the best replay. Keep the closest result when the goal is missed.

- [Seek and branch multiplayer replays](docs/guides/networking.md#seek-and-branch-a-multiplayer-replay).
  Keep indexed snapshots, change individual player inputs with `cw netreplay --edits`
  and undo them in the arena with `net_edit`. Track intentional changes
  separately from desyncs in the verified prefix.

## v0.216.0 (2026-12-18)

- [Replay a multiplayer session offline](docs/guides/networking.md#replay-a-multiplayer-session-offline)
  with `cw netreplay` and `cw_rollback_replay_new`. Verify every state
  from confirmed inputs or reproduce the predictions a peer used.

- [Find the first rollback difference](docs/guides/networking.md#find-the-first-rollback-difference)
  with `cw desync` and `cw_rollback_set_trace`. Compare confirmed ticks,
  input bytes, node properties and physics fingerprints even when peers
  render at different rates.

- [Pace background transfers](docs/guides/networking.md#pace-snapshots-on-a-slow-uplink)
  with `cw_net_set_bulk_rate` per connected peer. Simulate a shared upload
  rate and finite queue, then inspect congestion separately from random
  loss. Rebuild consumers with the matching headers for the extended
  network statistics and simulator settings.

## v0.215.0 (2026-12-18)

- [Reduce linear keyframes](docs/guides/resources.md#reduce-linear-keyframes)
  on import with separate local error limits for translation and scale.
  Both settings default to off.

- [Inspect packed animation clips](docs/guides/resources.md#inspect-animation-clips)
  with `cw assets`. Budget decoded keyframes, find ignored pointer channels
  and trace malformed tracks to a clip, channel and sampler.

- [Audit skinned characters](docs/guides/resources.md#check-and-reduce-skin-weights)
  with `cw assets`. Find broken skeletons and vertices with duplicate,
  unnormalized or ignored weights. Enable `mesh.reduce_skin` to combine
  duplicates and pack the four strongest influences per vertex.

## v0.214.0 (2026-12-18)

- [Replay earlier inputs](docs/guides/playtesting.md#replay-baseline-inputs-during-a-search)
  with `cw explore --against REPORT --replay-baseline`. Detect a lost winning
  route even when the current search finds a replacement. Inspect the first
  divergent frame and the old route's outcome on the current build.

- [Compare two missed goals](docs/guides/playtesting.md#compare-two-missed-goals)
  with `cw explore --against`. Inspect changes in score gaps, milestones
  and hold durations even when the selected frame and inputs stay the same.

- [Simplify near misses](docs/guides/playtesting.md#simplify-a-near-miss)
  with `cw explore --by-control`. Keep the closest frame, recorded state
  and ordered progress while removing redundant inputs.

## v0.213.0 (2026-12-18)

- [Trace visual issues to scene pixels](docs/guides/playtesting.md#trace-a-visual-issue-to-scene-pixels).
  `cw visual` reports sampled colors, available mesh paths and material
  slots. Inspect both sides of a seam or matching detail across repeats.

- [Locate texture seams](docs/guides/playtesting.md#locate-texture-seams)
  with `seams` in a `cw visual` manifest. Inspect the strongest horizontal,
  vertical or diagonal crack or discontinuity in each region without a
  reference. Diagonal findings include both endpoints in image pixels.

## v0.212.0 (2026-12-18)

- [Explain a slow frame](docs/guides/profiling.md#explain-a-slow-frame)
  with `cw timing TRACE worst` or a recorded frame ID. Inspect exclusive
  CPU zones, overlapping workers, sampled GPU passes and unmeasured time.
  Add `--against AFTER_TRACE` to compare the same frame and ticks.
- Profile traces now mark incomplete wall intervals and GPU pass overflow.
  River Canyon prepares its action prompts during warmup to avoid glyph
  baking when a snag first comes into range.

## v0.211.0 (2026-12-18)

- [Waterfall spray and mist](docs/guides/water.md#waterfall-spray-and-mist).
  Use `cw_waterfall_evaluate` to find the impact of a falling sheet and
  `cw_waterfall_step` to drive droplets, drifting mist and ripple foam
  without adding water to the channel.
- River Canyon now animates the falling sheet, varies rock profiles and
  includes close and wide waterfall views. New tests isolate each effect.

## v0.210.0 (2026-12-18)

- [Spatial batching for static scenes](docs/guides/streaming.md#batch-nearby-copies).
  `cw_geometry_stream_open_batched` groups nearby copies into instanced
  meshes and skips placement tests for offscreen groups. Existing packs
  work without conversion. Profile each update with `geometry.stream`
  and inspect batch tests, placement tests and detail bytes.
- Added a 100,000-tree traversal and pixel comparisons against individual
  meshes at both coarse and full detail.

## v0.209.0 (2026-12-18)

- [Static GLB scene streaming](docs/guides/streaming.md#stream-a-static-glb-scene).
  Pack a whole scene with `geometry-pages.mjs --scene` and bind materials by
  GLB index with `cw_geometry_stream_open_scene`. Repeated nodes keep their
  transforms and share detail reads and decoded geometry. The new manifest
  reports unique and placed triangles. Existing single-mesh packs still work.

## v0.208.0 (2026-12-18)

- [Visual-only streaming sources](docs/guides/streaming.md#load-scenery-for-a-spectator)
  let spectator cameras prepare scenery without activating distant cells
  or shifting the floating origin. Call `cw_stream_source_set_visual_only`
  to switch roles on the next simulation tick.

## v0.207.0 (2026-12-18)

- [Shared virtual texture atlases](docs/guides/streaming.md#share-a-texture-atlas-across-views)
  now support overlapping views at different resolutions. Use
  `cw_virtual_texture_update_views` to share tiles and preload a pan.
  During a zoom, a resident parent can cover incoming detail when space
  permits. Live tiles have priority over forecasts.

## v0.206.0 (2026-12-18)

- [Multi-camera geometry streaming](docs/guides/streaming.md#share-mesh-pages-across-cameras)
  shares one page budget and read limit across views. Pass the cameras to
  `cw_geometry_stream_update_views` once per frame. Set `prefetch` on a
  future camera to load offscreen detail with spare capacity. Inspect
  `ahead` and `pending_ahead` to track progress.

## v0.205.0 (2026-12-18)

- [Layered material variation](docs/guides/rendering-3d.md#hide-repeats-in-a-material-layer)
  breaks up repeating color and normal detail on GL and WebGPU. Set
  `LayeredSurface3D.variation` to the desired cell density. Painted masks
  and parallax relief stay in place. Existing scenes default to zero.

## v0.204.0 (2026-12-18)

- [Reflection probe updates](docs/guides/rendering-3d.md#refresh-reflections-near-moving-objects)
  replace outdated face or filter work without losing scheduling priority.
  Monitor discarded jobs with `cw_gi_stats.reflection_discarded`.
  Updates requested inside capture hooks now survive the current capture.

## v0.203.0 (2026-12-18)

- [Moving reflectors](docs/guides/rendering-3d.md#stabilize-reflections-during-camera-motion)
  can now use mesh velocity on GL and WebGPU. Enable
  `PostProcess.ssr_object_motion` alongside `ssr_history` to follow slow
  motion and discard old reflections when the surface moves quickly.
  Camera-only filtering remains the default.

## v0.202.0 (2026-12-18)

- [Fractional shadows](docs/guides/rendering-3d.md#fractional-shadows)
  with three.c v0.187.86. Set `MeshInstance3D.shadow_dither` to let
  opacity and texture masks control shadow coverage. Sun cascades and
  the lamp atlas refresh after edits. Existing scenes keep solid
  shadows by default. Regenerate caster variants for your game.

## v0.201.0 (2026-12-17)

- [Sun shadow filtering](docs/guides/rendering-3d.md#contact-hardening-sun-shadows)
  reduces grain on wide shadow edges. Set `shadow_filter_samples` on a
  cascaded DirectionalLight3D to choose 5 to 32 samples. Changing the
  count reuses cached maps. The default remains five. Regenerate program
  tables that use cascaded shadows after upgrading.

## v0.200.0 (2026-12-17)

- [Probe visibility](docs/guides/rendering-3d.md#reduce-bounce-light-through-walls)
  reduces light leaking through walls within one LightProbeGrid3D.
  Enable `depth_visibility` to use the six existing capture views and
  tune `visibility_bias` in world units. The check is off by default.
  Regenerate GI program tables after upgrading.

## v0.199.0 (2026-12-17)

- [Doorway lighting](docs/guides/rendering-3d.md#blend-bounce-light-at-a-doorway)
  blends a bounded LightProbeGrid3D with its enclosing grid per pixel.
  Set `blend_distance` in world units. Zero keeps hard room boundaries.
  The read-only `blend_copies` counter tracks GPU copies. Regenerate GI
  program tables to use the new shader.

## v0.198.1 (2026-12-17)

- [Alpine Lake](docs/guides/water.md#explore-alpine-lake) opens a view
  through the spruces to the mountain pass. Curved branch shading and a
  finer needle texture break up flat highlights. Smaller swells keep the
  reflections from forming long horizontal bands.

- The [agent benchmark](docs/guides/testing.md#run-the-extended-agent-benchmark)
  now exits cleanly after rejecting invalid evidence. On Node 24 it could
  hang during shutdown after printing the diagnostic.

## v0.198.0 (2026-12-17)

- [Emissive material tracking](docs/guides/rendering-3d.md#track-emissive-materials)
  refreshes bounce light and optional reflections when a stationary
  mesh changes emission. Set `track_emission = false` on its child
  `LightProbeRegion3D` to keep manual control.

- [Screen-space bounce lighting](docs/guides/rendering-3d.md#preserve-thin-foreground-details)
  now leaves thin foreground details alone when all nearby depth samples
  belong to the background. This also prevents background ambient
  occlusion from darkening them.

- [Camera-following probe grids](docs/guides/rendering-3d.md#follow-the-camera-with-bounce-light)
  extend the last edge lighting across newly exposed strips until their
  probes refresh. Zero-bounce grids no longer add an extra bounce when
  capturing those strips.

## v0.197.0 (2026-12-17)

- [Camera-following bounce light](docs/guides/rendering-3d.md#follow-the-camera-with-bounce-light)
  keeps overlapping probes on the GPU, including across consecutive
  steps. Nest grids with different spacings and inspect `reused_probes`
  and `dirty_probes`. Uses the new render target copies in
  [three.c v0.187.85](https://github.com/monteslu/three.c/releases/tag/v0.187.85).

- Moving or resizing a [fallback light probe grid](docs/guides/rendering-3d.md#separate-bounce-light-between-rooms)
  now discards light from its previous location, including moves while
  hidden. Capture and shading share the same world bounds for each view.

## v0.196.0 (2026-12-17)

- [Search comparisons](docs/guides/playtesting.md#compare-search-results-across-builds)
  track which seeds gained or lost a win after a rebuild. `cw explore
  --against` also reports changed frames and winning inputs, including
  for searches without layout checks.

- [Placement checks](docs/guides/playtesting.md#validate-generated-positions)
  flag crowded or out-of-bounds spawns in 2D and 3D. Seeded searches
  report the failing slots and link to the recording. Arena Game now
  retries spawns near the player, crates or other coins. This changes
  layouts for affected seeds.

- [Bot tournaments](docs/guides/playtesting.md#run-a-bot-tournament) schedule
  every pair of strategies in both seat orders. `cw balance` now reports
  matchup records, seat advantages, draws and incomplete pairs, saves
  replay plans and catches changed winners across builds.

## v0.195.0 (2026-12-17)

- [Stage difficulty](docs/guides/playtesting.md#find-where-players-drop-out)
  shows where simulated players drop out. `cw balance` compares completion
  times on matched seeds, catches lost stages across builds and saves
  verified examples of missed objectives with `--traces`.

- [Offline gameplay checks](docs/guides/playtesting.md#check-a-recording-against-new-rules)
  run new assertions, limits, progress deadlines and reward rules against
  a saved trace with `cw check RUN RULES.json`.
- [Reward discovery](docs/guides/playtesting.md#detect-repeated-rewards)
  watches combinations of `returnFields` without requiring the agent to
  predict the exact room or inventory state that leads to repeated gains.
- [Gameplay cycle detection](docs/guides/playtesting.md#check-for-loops-between-states)
  reports groups of coverage states with no observed exit. Set
  `recovery.cycles` to true to try longer routes from each state and
  save replayable escapes under the existing recovery budget.

## v0.194.0 (2026-12-17)

- [Decision verification](docs/guides/playtesting.md#verify-recorded-decisions)
  adds `--decisions` to replay, verification and repair checks. Agents can
  detect a changed input handler even when state matches, and check that
  repaired games repeat their decisions in a fresh process.

- [Input explanations](docs/guides/playtesting.md#explain-a-failure-with-a-passing-run)
  accept `--save-removals` to save a failed recording for each individually
  tested edit in the final repair. Inspect the first decision and state
  differences even when multiple controls changed on the same frame.

- [Offline diagnosis](docs/guides/playtesting.md#diagnose-a-recording-offline)
  and `cw explain` can locate a changed click in the middle of a long run.
  Rebuild the native game to record decisions beyond the first 4,096 and
  before the final 64 in a hashed `decisions.jsonl` file. Older recordings
  still report gaps.

## v0.193.0 (2026-12-17)

- [Multi-field goals](docs/guides/playtesting.md#compare-several-goal-fields)
  report gaps in each field's units. When routes tie, `cw explore` can
  prefer a smaller gap on one field while preserving the others.

- [Numeric sequence goals](docs/guides/playtesting.md#guide-a-search-with-a-numeric-target)
  guide `cw explore` without custom rewards. The planner uses the gap at
  each action boundary to break ties. Check `attempts[].goalGap` for the
  distance to the next target or range.

- [Missed stages](docs/guides/playtesting.md#inspect-a-missed-stage)
  in `cw explore` now report unmet conditions, numeric gaps and remaining
  frames. Replays capture the closest observed approach between actions
  and check the measured distance. A missed seed with a recording
  supplies an inspection command.

## v0.192.0 (2026-12-17)

- Core WebGPU uses BC7 for eligible KTX2 textures with
  [three.c v0.187.84](https://github.com/monteslu/three.c/releases/tag/v0.187.84).
  On an RX 7600M XT the WaterBottle preview's estimated loaded payload
  fell from 179.2 MB to 44.9 MB. Compatibility mode retains RGBA8.
  Use `CW_KTX2_TARGET=rgba8` for a side-by-side comparison.

- [Model previews](docs/guides/resources.md#inspect-a-model-from-every-side)
  now report load costs and per-angle GPU samples. Use `cw assets --turntable`
  with `--limits` to catch oversized models, expensive draws, clipping and
  blank views. A GPU time limit requires three samples per angle.

## v0.191.0 (2026-12-17)

- [Compact spatial groups](docs/guides/networking.md#compact-groups)
  share a header across consecutive equal-size updates or deltas.
  Request `?batch=2` and decode with `cw_net_world_unpack`. Every SDK
  now includes the relay, sample authority and load tests.

- [Measure relay latency](docs/guides/networking.md#measure-delivery-latency)
  for players, spectators and the last recipient of each update. Use
  `bench-world.mjs --batch` to compare grouped delivery, client and relay
  CPU time and WebSocket payload sizes.

- [Rank changed fields across seeds](docs/guides/playtesting.md#rank-changed-fields-across-seeds)
  in `cw balance`. Replay the longest episode for each field, including
  changes that resolve before the final score. Fixed a false divergence
  when a strict replay added the tick counter in a different field order.

- [Isolate controls in a failed recording](docs/guides/playtesting.md#isolate-controls-in-a-failed-recording)
  with `cw minimize --by-control`. Set a trial budget and replay the
  reduced plan even if the search runs out of attempts. The reducer
  now checks the failure against the saved trace before testing edits.
  Use `cw explore --by-control` to simplify both successful routes and
  violations during search while keeping setup inputs intact.

## v0.190.0 (2026-12-17)

- Combine [moving hulls](docs/guides/water.md#moving-river-obstacles)
  at each sample inside a river cell. Hulls occupying different parts of
  the same cell can now close a channel together. Fixed a use-after-free
  when changing the wave mask after submitting obstacles.

- [Explain subject visibility](docs/guides/playtesting.md#explain-subject-visibility)
  with `cw visibility`. Measure coverage and outline contrast against
  obstacle and lighting controls. Check the mean and tenth percentile
  of edge contrast with `cw visual`.

## v0.189.0 (2026-12-17)

- [Import a reconstructed scan](docs/guides/resources.md#import-a-reconstructed-scan)
  with `cw scan`. Convert triangulated PLY meshes to GLB with local
  coordinates, rebuilt normals, vertex colors or a texture atlas.
  The turntable now renders vertex-colored standard materials.

- [Test WebTransport packet sizes](docs/guides/networking.md#test-webtransport-packet-sizes)
  in Chromium. Bridge native sessions over HTTP/3 datagrams and streams,
  then verify delivery after an injected loss.

## v0.188.0 (2026-12-17)

- [Track asset sources and licenses](docs/guides/resources.md#track-asset-sources-and-licenses)
  with `cw assets --provenance FILE` and `cw verify --all --provenance FILE`.
  Check packer inputs, imported bytes and notice references against a
  reviewed inventory. The glTF sample distinguishes model and metadata terms.

- [Find concentrated overdraw and lighting work](docs/guides/playtesting.md#rank-visible-meshes-by-screen-work)
  with `cw hotspots`. Each metric identifies the busiest rectangle across
  mesh boundaries and reports its total and average per pixel.
  Use `cw probe` to compare any pixel with the same size window nearby.
  Discover the required views with `cw capabilities`.

- [Reproduce a flickering station sign](docs/guides/testing.md#grade-a-rendering-repair)
  in Cartwheel Engine and Godot. Compare the original, reference and
  repaired scenes at six ticks during a continuous camera sweep.

## v0.187.0 (2026-12-17)

- [Check hardware targets](docs/guides/playtesting.md#check-a-hardware-target)
  in the profiler and `cw optimize`. Verify each run against the reported
  GPU, picture size, fixed preset and 16.7 ms frame budget. Reject
  measurements with GPU errors.
- Fix Chromium WebGPU timing for spans crossing multiple passes. The
  pinned wasmcart binding now omits unused timestamp indices. Rerun
  earlier Chromium WebGPU profiles affected by validation errors.

## v0.186.0 (2026-12-17)

- [Check a flicker repair](docs/guides/testing.md#grade-a-rendering-repair)
  across 18 matched captures. All 12 extended benchmark tasks now
  require task-specific evidence for accepted results.

- [Verify multiplayer scores](docs/guides/testing.md#grade-a-multiplayer-arena)
  through simultaneous claims, spectator input and reconnects over a
  loopback network with 100 ms of added round-trip delay. Run native
  C and Godot clients together and check the recovered scoreboard
  before accepting new input.

- [Test offline browser ports](docs/guides/testing.md#grade-a-web-port)
  against native pickup games across 3,100 ticks, six captures and a
  resource log.

- [Verify swimming](docs/guides/testing.md#grade-a-swimming-course) over
  2,100 ticks with an independent water-height check, forward and reverse
  gate crossings, surface recovery and a dry-land control.

- [Compare up to seven engines](docs/guides/testing.md#run-the-extended-agent-benchmark)
  under one protocol. Audit partial evidence with `progress`, recheck
  jump and race observations, and compare time, tokens and frame duration
  for matched successes alongside all failure counts.

- [Record frame intervals](docs/guides/debug-channel.md#record-frame-intervals)
  with `perf samples N`. The [optimization benchmark](docs/guides/testing.md#grade-an-optimization)
  recalculates paired gains and checks replay, build, resolution, device
  and gameplay observations before accepting an improvement.

- [Grade an undo feature](docs/guides/testing.md#grade-an-undo-feature) with matched Cartwheel Engine and Godot starter projects. The extended benchmark now checks twelve recorded runs before accepting a feature attempt.

## v0.185.0 (2026-12-17)

- [Measure camera obstruction](docs/guides/playtesting.md#measure-camera-obstruction)
  with `cw capture --occluder PATH --views occluder_off`. Set a
  `maxObstruction` limit and probe the hidden mesh. Visual failures
  with a capture and pixel location suggest the matching probe command.

- [Check bloom in the final image](docs/guides/playtesting.md#measure-bloom-spread-and-lost-detail)
  with `cw capture --views bloom_off`. Limit the area brightened and
  the fraction of edges washed out in a rectangle or on a visible mesh.

- [Measure foot sliding](docs/guides/animation.md#measure-foot-sliding-in-a-recording)
  with `cw stance RUN CONFIG`. Check planted travel on fixed or moving
  surfaces and inspect the first frame over budget without running the game.

- [Alpine Lake](docs/guides/water.md#explore-alpine-lake) adds drooping
  spruce shoots, shoreline shrubs and a reproducible six-second flight.

- [Grade tabletop submissions](docs/guides/testing.md#grade-a-tabletop-game)
  with repeated input traces on Cartwheel Engine and Godot. The scorer
  checks 56 wins, occupied cells and resets and requires two distinct
  camera views. Use a new schedule for the updated prompt.

## v0.184.0 (2026-12-17)

- [Check shadow contact](docs/guides/playtesting.md#check-shadow-contact)
  with `cw capture --caster PATH --views caster_off` and a `maxShadowGap`
  visual check. Use `maxSelfShadow` to flag possible shadow acne on flat
  surfaces. Capture rejects scene commands scheduled beyond the replay.

- [Alpine Lake](docs/guides/water.md#explore-alpine-lake) demonstrates
  procedural terrain, cutout spruce branches, granite normal maps and
  lake reflections from two camera heights.

- [Supply procedural lake depths](docs/guides/water.md#supply-a-lakebed-from-terrain-heights)
  with `cw_water_set_floor_depth`. Render and query a shoreline without
  building collision shapes. The water_shore sample adds a sandbar control.

- [Ribbon](docs/guides/rendering-3d.md#compare-metal-finishes) compares polished,
  satin and matte finishes on a rotating metal sculpture in a procedural HDR studio.
- [Grade dungeon runs](docs/guides/testing.md#grade-an-autonomous-dungeon-run)
  with matched seeds, directional replay, a locked exit and idle controls.
  The extended scorer verifies every recorded step offline.

## v0.183.0 (2026-12-17)

- [Keep geometry detail near a threshold](docs/guides/streaming.md#keep-detail-near-a-threshold)
  with `cw_geometry_stream_set_hysteresis`. Visible regions can keep a
  finer page or finish a pending read when the detail budget permits.

- [Guide each search stage](docs/guides/playtesting.md#change-the-destination-after-each-stage)
  with its own navigation field. The `tiles2d` example visits both patrol
  posts after a door closes. Search tries removing repeated inputs together
  and verifies the result. Failed searches can suggest the recorded frame
  to inspect.

- [Grade collision repairs](docs/guides/testing.md#grade-a-collision-repair)
  in matched Cartwheel Engine and Godot projects. The benchmark scorer
  now checks ten saved collision traces for each accepted repair.

- `cw capabilities` exposes a JSON Schema for command responses.
  [Failed commands](docs/guides/playtesting.md#failure-recovery) and
  `dev --stdio` requests include a category and a machine-readable next
  step, including offline diagnosis for recorded assertion failures.

- Updated three.c to [v0.187.83](https://github.com/monteslu/three.c/releases/tag/v0.187.83)
  for asynchronous WebGPU timing. Model previews report support, measured
  view counts and the median of the available results.

- [Inspect packed models](docs/guides/resources.md#inspect-a-model-from-every-side)
  with `cw assets --turntable MODEL` on GL or WebGPU. Review a contact
  sheet, 12 full-size views, draw counts and available GPU timings.

## v0.182.0 (2026-12-17)

- Include `cwfit` in desktop SDKs so [ragdoll fitting](docs/sdk.md#fit-a-ragdoll-in-a-desktop-sdk)
  works in a game checkout without a local engine build.

- [Budget decoded geometry](docs/guides/resources.md#audit-a-game-pack)
  with `meshBytes`. Asset reports suggest repairs for missing UVs and rank
  the largest contributors to exceeded budgets.

- [Unwrap missing UVs](docs/guides/resources.md#generate-missing-uvs) in
  cwpack and both editors with xatlas. Existing source checkouts need
  `scripts/fetch-deps.sh --only xatlas` before rebuilding.

- [Merge duplicate glTF materials](docs/guides/resources.md#merge-duplicate-materials)
  while preserving independent animation targets and material variants.
  Use the `materials` limit in `./cw assets` to catch regressions.

- [Fit static glTF models to scene units](docs/guides/resources.md#fit-a-static-model-to-scene-units)
  with optional height and ground alignment. The same transform applies to
  baked collision meshes.

- [Resume interrupted transfers](docs/guides/networking.md#resume-a-partial-transfer)
  on ordered and background channels. Save a checkpoint on disconnect,
  verify the received prefix and queue only the remaining fragments.

## v0.181.0 (2026-12-17)

- Added [matched replay repair projects](docs/guides/testing.md#grade-a-replay-repair)
  for Cartwheel Engine and Godot. The benchmark checks the first
  divergent field and regrades all eight traces for accepted repairs.

- Published [first-tick timing data](https://github.com/monteslu/cartwheel-engine/tree/v0.181.0/benchmarks/edit-0.180.0) with
  source hashes, paired Godot 4.4 observations and an offline checker.

- Added a [12-task agent benchmark](docs/guides/testing.md#run-the-extended-agent-benchmark)
  for reviewer-graded comparisons between two engine revisions. It
  checks budgets, records evidence hashes and includes failures.

- [Measure lighting at a pixel](docs/guides/playtesting.md#measure-lighting-at-a-pixel)
  with matched replays. Inspect difference images and signed RGB changes
  for a light, its shadows and screen-space global illumination.

- [Measure LOD popping](docs/guides/playtesting.md#measure-lod-popping)
  with `cw visual` and `maxLodPop`. Object masks report the selected
  level for tracked meshes. Fixed a one-frame lag in diagnostic geometry
  when the visibility manager switched levels.

- [Find alternating visible surfaces](docs/guides/playtesting.md#find-alternating-surfaces)
  with `cw visual` and `maxObjectFlicker`. Inspect the pixel coordinates
  and both scene paths when investigating possible z-fighting.

## v0.180.0 (2026-12-17)

- Capture [`material_id`](docs/guides/playtesting.md#identify-the-material-at-a-pixel)
  to inspect the material at a pixel. Check visible material coverage
  and catch missing color and normal maps with `cw visual`.

- `cw visual` can [locate temporal shimmer](docs/guides/playtesting.md#find-shimmer-and-clipped-tones)
  over four frames and limit crushed blacks and clipped highlights separately.

- [Morph targets](docs/guides/rendering-3d.md#motion-vectors) contribute
  their own motion to TAA and motion blur, including on skinned meshes.
  The velocity pass follows both absolute and relative targets.

- Added [shader warmup budgets](docs/guides/rendering-3d.md#shader-warmup-budgets).
  Set loading-frame limits with `cw_scene_warmup_budget` and inspect
  the results with the `warmup` debug command.

- Added an opt-in [native GL program cache](docs/guides/rendering-3d.md#native-gl-program-cache)
  for materials and pipeline passes using [three.c v0.187.82](https://github.com/monteslu/three.c/releases/tag/v0.187.82).
  Inspect reuse and fallback with `pipeline cache`.

## v0.179.0 (2026-12-17)

- [Temporal upscaling](docs/guides/rendering-3d.md#temporal-upscaling)
  uses full-size history for a single scaled camera on GL and WebGPU.
  Enable `taa` and `taa_upscale` on PostProcess.
  Fixed a WebGPU scissor error when a resolution change reused texture IDs
  from a larger velocity pass.

- [Render target budgets](docs/guides/rendering-3d.md#render-target-budgets)
  reclaim idle attachments. Inspect the largest persistent allocation with
  `pipeline memory` and check per-frame byte limits with `./cw budget`.

- [Dynamic resolution](docs/guides/rendering-3d.md#dynamic-resolution)
  predicts GPU cost and adjusts scene size within player settings. Games
  can poll native timers or supply measurements directly.

- [Reactive masks](docs/guides/rendering-3d.md#reduce-transparent-trails)
  let TAA follow changes in blended surfaces and particles. The optional
  `taa_reactive` setting controls the contrast gain on GL and WebGPU.

- [Depth rejection](docs/guides/rendering-3d.md#reject-stale-depth-history)
  gives TAA an optional check for newly exposed surfaces on GL and WebGPU.
  Set `taa_depth_rejection` to a relative distance tolerance to enable it.

- [Branch motion](docs/guides/terrain.md#branch-motion) adds damped wind and
  impact response for individual trees. The new `forest-branches` gate checks
  motion in the `scatter_layers` sample.

## v0.178.0 (2026-12-17)

- Added [procedural forests](docs/guides/terrain.md#procedural-forests) with seeded groves, broadleaf trees, grass in canopy gaps and leaf litter. Try `grove walk` in scatter_layers.
- Updated three.c to [v0.187.81](https://github.com/monteslu/three.c/releases/tag/v0.187.81) to fix WebGPU draws when mesh parts share instance transforms and use different colour attributes.
- Added [seasonal terrain scatter](docs/guides/terrain.md#seasons-and-wind) and irregular wind gusts that gameplay can sample with `cw_wind_gust`. Regenerate foliage program tables to update the wind shader.
- Added [moving river obstacles](docs/guides/water.md#moving-river-obstacles) with immediate flow updates that preserve sediment inventories. Try `driftwood` in River Canyon.
- Added optional [depth-aware ripples and breaker foam](docs/guides/water.md#shallow-ripples-and-breakers) on rivers and baked beaches. The `breakers` command in water_shore shows the effect.
- Added [propeller wash](docs/guides/water.md#propeller-wash) with a gameplay velocity query and a separate conservative ripple impulse. Try `propeller` in water_ripples.

## v0.177.0 (2026-12-17)

- Added [volumetric clouds](docs/guides/rendering-3d.md#volumetric-clouds) with wind-aware temporal reprojection, directional self-shadowing and projected shadows on opaque terrain. Try `clouds` in the fog valley sample.
- Added [Weather3D and deterministic weather queries](docs/guides/rendering-3d.md#moving-weather-fronts). Stations drive fog, precipitation, lightning and wet surfaces. Ground patches retain rain and frozen water through runoff, thaw and drying. Try `weather storm` in the weathering sample.
- Added optional [date-driven sun and moon](docs/guides/rendering-3d.md#date-driven-sun-and-moon) to ProceduralSky. The new `cw_sky_ephemeris` query and `environment` command expose the directions and lunar illumination. GL and WebGPU shade the visible moon from the sun direction.
- Added [sparse world partitions](docs/guides/streaming.md#dynamic-world-partitions), runtime cell filtering and removal of streaming sources. Grid storage now scales with the live set. A grid can address up to 2,147,483,647 cells.
- Added `cw_stream_position` for persistent cell-relative coordinates and [predictive cell loading](docs/guides/streaming.md#predictive-loading) with a separate cap on speculative cells. Compare readiness and activation waits in `open_world` with `ow predict 120`.

## v0.176.0 (2026-12-17)

- Added optional [WebGPU foliage placement](docs/guides/terrain.md#webgpu-placement) to `TerrainScatter3D` and `cw_scatter_def`. Terrain counters distinguish cells placed by compute from CPU placement. The API reference now includes every field of long structs.
- Added [virtual textures](docs/guides/streaming.md#stream-a-color-texture) for opaque sRGB maps. The desktop packer builds bordered tiles and the `cwvirtual` surface samples a fixed atlas. Updated three.c to v0.187.80 for rectangular uploads on GL and WebGPU.
- Added [static mesh streaming](docs/guides/streaming.md#stream-a-static-mesh) with three.c v0.187.79, a desktop GLB packer and the `geometry_stream` sample. Set a pixel error target, a byte budget for detail and a limit on parallel reads. Coarse meshes stay visible when reads fail.

## v0.175.0 (2026-12-17)

- Updated three.c to v0.187.78. The visibility manager, glTF and three.c LOD objects now share the [screen-space error calculation](docs/guides/rendering-3d.md#visibility-culling-lod-and-impostors). WebGPU processes up to 512 tile counts per iteration when preparing indirect draws.
- Added [WebGPU meshlet occlusion](docs/guides/rendering-3d.md#webgpu-meshlet-culling). Enable `meshlet_occlusion` with meshlet culling and the camera depth grid. Inspect `render.meshlets_hiz` to see how many clusters received depth data.
- Added [WeatheredSurface3D](docs/guides/rendering-3d.md#weather-a-surface) for wear, dirt, rain, puddles and stochastic texture variation. The engine reserves the surface name `cwweather`.

## v0.174.0 (2026-12-17)

- Added [thin-film thickness, anisotropy rotation, transmission and volume absorption](docs/guides/rendering-3d.md#set-thin-film-and-glass-absorption) on mesh primitives. `OpticalSurface3D` uses the reserved `cwoptics` part for spatial control. Transmissive meshes skip static batching.
- Fixed a stale material on surface nodes when a primitive’s look changes. Animated parameters release unused material copies.
- Added [HairSurface3D](docs/guides/rendering-3d.md#shade-anisotropic-hair) and the reserved `cwhair` surface. Surface modules can add a per-light specular response with `directSpecular`.
- Added [FabricSurface3D](docs/guides/rendering-3d.md#brush-fabric-and-velvet) and the reserved `cwfiber` surface. Custom Physical surfaces can return sheen, sheen roughness and anisotropy nodes.
- Added [thickness-dependent subsurface scattering](docs/guides/rendering-3d.md#control-subsurface-scattering-by-thickness) to Standard and Physical materials. Set `thickness_mm` and `radius_mm` in C or glTF. The character sample uses the new `skinsss` part, which is now reserved.
- Added optional [parallax occlusion](docs/guides/rendering-3d.md#recess-details-with-parallax-occlusion) on layered meshes. Mask alpha controls height with depth in metres, adjustable ray steps and distance fading.
- Added [LayeredSurface3D](docs/guides/rendering-3d.md#blend-material-layers) and the built-in `cwlayers` surface. Blend a second albedo, roughness and metalness with a painted mask. Give fine tangent-space normals their own UV scale. Projects using the name `cwlayers` for a custom part must rename it.

## v0.173.0 (2026-12-17)

- [Specular occlusion](docs/guides/rendering-3d.md#reduce-reflection-light-in-tight-corners) uses ambient visibility, roughness and viewing angle at the reflecting surface. Set `ssr_specular_occlusion` with SSR and SSAO enabled.
- [Planar reflections](docs/guides/rendering-3d.md#reflect-offscreen-objects-on-a-flat-surface) fill screen-space misses on a floor or wall with a clipped mirror view on GL and WebGPU. Off by default.
- [Place reflection probes](docs/guides/rendering-3d.md#place-reflection-probes-automatically) within room bounds, reject blocked origins and edit the generated nodes.
- [Refresh nearby reflections](docs/guides/rendering-3d.md#refresh-reflections-near-moving-objects) from moving regions or explicit world boxes. The scheduler now considers probes beyond the first 64 due and respects a reduced frame cap during spread captures.
- Enable [`ssr_roughness_filter`](docs/guides/rendering-3d.md#keep-reflections-on-the-same-finish) on PostProcess to keep reflection blur from crossing a change in surface finish.
- [Temporal reflection filtering](docs/guides/rendering-3d.md#stabilize-reflections-during-camera-motion) smooths camera pans on GL and WebGPU. Each perspective view keeps its own history. Off by default.
- [Hierarchical screen-space reflections](docs/guides/rendering-3d.md#hierarchical-screen-space-reflections) can skip twelve depth samples at once. Enable `ssr_hierarchical` on PostProcess for high-quality rays. Each split view gets its own depth hierarchy.

## v0.172.0 (2026-12-17)

- [Cutout shadows](docs/guides/rendering-3d.md#cutout-shadows) on GL and WebGPU with three.c v0.187.76. The shadow atlas and sun cascades now follow changes to `alpha_test`, mask pixels and UV transforms. Regenerate project program tables for masked casters with shader extensions or a second UV set.
- [Stabilize sun cascades](docs/guides/rendering-3d.md#stabilize-cascades-during-camera-motion) with `cascade_snap` and `cascade_depth_snap`. A rigid caster outside one stabilized map can move without invalidating that map. Track cumulative redraws with `cw.csm.total_rendered`.
- Fixed stale shadows on windblown and bent foliage in sun cascades and the local light atlas. Paused wind and stationary movers can still reuse maps.
- [Estimate virtual shadow page costs](docs/guides/rendering-3d.md#estimate-virtual-shadow-page-costs) from native camera traces. Includes a reproducible comparison of six camera and caster paths on OpenGL and WebGPU.

## v0.171.0 (2026-12-17)

- [Screen-space contact shadows](docs/guides/rendering-3d.md#screen-space-contact-shadows) trace short rays toward a selected directional light on OpenGL and WebGPU. Set `contact_light` on PostProcess to enable the pass. It clips rays to each split-screen view.
- [Contact-hardening sun shadows](docs/guides/rendering-3d.md#contact-hardening-sun-shadows) on OpenGL and WebGPU. Set `shadow_light_slope` on a cascaded DirectionalLight3D to soften shadows with distance from the caster. The default keeps fixed PCF. Regenerate project program tables that use `src/render/extensions` when upgrading.

## v0.170.0 (2026-12-17)

- [Verify generated worlds](docs/guides/playtesting.md#validate-generated-state-across-builds) with `cw explore`. Detect repeated layouts, inconsistent generation and changes against saved recordings. Fixed setup inputs can enter a match before search begins. Added a Groundswell integration test covering four worlds.
- [Tune shadows per light](docs/guides/rendering-3d.md#adjust-shadow-softness-and-strength) with `shadow_radius` and `shadow_intensity`. Cascades now refresh when the filter radius or normal bias changes. Inspect redraws through `cw.csm.rendered`. Reflected Light3D defaults now match newly created lights.

## v0.169.0 (2026-12-17)

- [Search generated layouts](docs/guides/playtesting.md#search-generated-layouts) with `cw explore`, `seeds` and `--jobs`. Each seed gets its own input search, replay evidence and result. The Arena Game example finds coins at different spawn points.

- [Detect repeated rewards](docs/guides/playtesting.md#detect-repeated-rewards) with `rewardLoops` in tests, searches and balance studies. A failing replay records each departure, return and gain. The Platformer3D example shows how inventory distinguishes finite pickups from suspected farming.

## v0.168.0 (2026-12-17)

- Fixed Android compilation of the TCP debugger by including the protocol definitions explicitly. The v0.167.0 tag failed the Android SDK build. This release includes its changes below.

- [Guide gameplay searches around obstacles](docs/guides/playtesting.md#guide-search-around-a-closed-door) with a navigation distance. The `tiles2d` example uses its current grid to find a detour after a door closes.

- [Replay the closest observed value](docs/guides/playtesting.md#replay-the-closest-observed-value) when a numeric goal falls short in `cw explore`. The recording checks the observed value, and the search still reports the unmet goal.

- Fixed a false exhaustion report when `cw explore` ran out of recovery trials partway through a round. Each incomplete route now includes an exact remaining count and a runnable plan for its first untested continuation.

- Native TCP debugger replies avoid delayed acknowledgments between the header and JSON. Linux GCC and Clang builds skip optimization for C in the temporary live edit module. Full reloads and shipped games keep their build flags. The platformer edit benchmark now handles quoted pack arguments.

- [Record and replay live edits](docs/guides/playtesting.md#record-and-replay-live-edits) in Linux CPU sessions. `tools/iterate.mjs --record` saves the loaded modules, inputs, assets and debug commands. Replay checks the host and saved bytes before running and reports the first request with different observations.

## v0.166.0 (2026-12-17)

- [Diagnose a run offline](docs/guides/playtesting.md#diagnose-a-recording-offline) with `cw diagnose RUN --offline`. Add `--against PASSING_RUN` to compare inputs, decision history and gameplay fields across builds. The CLI rechecks the failure from the saved trace and reports gaps in older recordings.
- Native recordings retain the first 4,096 decisions and the latest 64. `cw explain` uses a complete saved history to locate earlier input events without extra replays.
- Desktop SDKs can inspect source-project recordings offline. Linux SDKs can run `cw retest FAILED_RUN --dev --build-dir build/native` on a local Ninja build for one recording or a batch.

## v0.165.0 (2026-12-17)

- [Linux SDKs](docs/sdk.md#playtest-an-sdk-game) ship a prebuilt `cwhot` CPU replay host. Configure a native game with Ninja, then run `cw dev`, `cw explore --dev` or `cw retest --dev` without compiling the engine. Use `cw verify` to check the full executable. Linux x64 also supports optional TinyCC gameplay builds.
- Measure the installed edit loop with `node tools/agent-edit.mjs NEW_DIR 30 --dev --sdk DIR`. Reports identify the SDK commit and separate CMake configuration time from the timed edits.

- [Audit a single benchmark attempt](docs/guides/testing.md#audit-one-attempt) with `node tools/agent-suite.mjs audit GRADER_DIR`. The offline scorer now rechecks jump and race plans, every recorded tick, race captures and stuck-driver checker results. Passing jump and race reports from earlier graders need fresh grading to supply the new evidence.

## v0.164.0 (2026-12-17)

- Added an independent [background transfer channel](docs/guides/networking.md#background-transfers). Use `cw_net_send_bulk` and `cw_net_on_bulk` to send snapshots while gameplay continues. Inspect `supports_transfers` before sending to older peers. A new eight-client WebSocket test checks that all seven recipients receive a gameplay message before completing a 1 MiB broadcast.

- Fixed reliable bursts that could stall after 256 messages on lossy links. The sender now stays inside the receiver’s sequence window even when acknowledgements arrive out of order.
- Added [large game messages](docs/guides/networking.md#large-game-messages) with ordered delivery up to 1 MiB, separate opt-in handlers and per-peer progress. Reliable sends now return false when a peer’s 4,096-slot queue is full. A broadcast that cannot fit queues nothing. Scene replication retries blocked removals so deleted objects disappear on every peer.

## v0.163.0 (2026-12-16)

- `cw balance --traces` saves a compressed gameplay trace per variant and
  seed. Compare a build with `--against BASELINE/balance.json --strict`
  to catch temporary changes even when the same player wins. The report
  identifies the first differing fields and includes a recording for
  `cw retest`. The desktop SDK includes this workflow.
- `tools/state-trace.mjs` reads gzip traces directly for tick inspection
  and comparisons.

- `cw explore --dev` searches in the Linux gameplay module. Combine it
  with `--timeline` for checkpoints or `--tcc` for standalone C projects
  on Linux x64. The graphics verifier checks a matching standalone
  recording before rendering a module route. Use `--check` on the
  verifier to validate those inputs without a GPU.

- Fixed missing gameplay code in hot reload and CPU replay modules when
  a game adds shared sources via `target_sources()` after `cw_add_app()`.
  This fixes Lampline's missing BoardKit symbols.

- On Linux, `cw retest FAILED_RUN --dev` and the `retest` request in
  `cw dev --stdio` check a repair in the gameplay module. Both accept
  single recordings and batches, repeat repaired cases and compare every
  frame of previously passing cases. Use `cw verify` on the result to
  check the standalone build.

- `cw explore` starts the game directly for each fresh candidate and checks
  every action before the search begins, including actions beyond the budget.
- `cw explore` and `cw balance` keep standalone project builds locked through
  the last simulation. Studies build each project once, even through symlinks.
  Both commands reject results if the executable changes during the run.

## v0.162.0 (2026-12-16)

- `cw capture --at violations --limits FILE` saves the first and worst
  frames for each budget breach. The Night Street example catches two
  different light limits before they recover in the final frame.
- `cw budget CURRENT --against BASELINE` compares recorded work offline
  without a limits file. It reports the first, largest and longest changes
  in each direction and checks that replay inputs match the plans.
- `cw explore` can search for ordered goals with simultaneous conditions
  held over consecutive frames. Reduced replays and recovery plans check
  each stage. An unfinished sequence can save a verified partial replay
  while still reporting `GOAL_NOT_REACHED`. The rendered exploration verifier
  now ships in desktop SDKs and compares every frame against the CPU
  recording on GL and WebGPU.
- `cw explain` preserves events at the first retained input change on both
  runs. It recovers missing focus and input decisions by replaying a
  verified prefix, including when later activity fills the 64-event snapshot
  before anything is evicted from the engine history.

## v0.161.0 (2026-12-16)

### Added

- Edit benchmarks preserve failed rounds, including process exits after a correct tick. The JSON report distinguishes incomplete runs from completed comparisons.
- `tools/agent-suite.mjs` schedules 24 alternating Cartwheel Engine and Godot attempts, lists missing evidence and verifies the client records, grading decisions and submitted artifacts before writing receipts.
- Playtest assertions can compare two fields at the same frame with `equalsField`. An optional numeric `tolerance` allows small differences. Failures include both field names and values.
- `cw drift RUN LEFT RIGHT` measures the first and largest numeric gaps, longest disagreement and recovery frame in a saved run. Use `--tolerance` to ignore small differences.
- `maxMismatchFrames` on an `equalsField` assertion limits consecutive frames outside tolerance. Rewinding a timeline restores the start of the disagreement.
- Orbital Dispatch checks the position gap throughout each flight and requires the two peers to agree on position, cargo and ownership for the final 41 frames.
- The Orbital Dispatch endurance test follows 200 parcel serials and 400 ownership transfers over 72,000 frames. It detects stale deliveries even when both cargo bays are full.
- Replay verification hashes recordings in chunks to avoid loading a full trace into memory.

### Changed

- Standalone projects build directly in the playtest driver. `cw test`, `cw verify` and `cw retest` keep the native project build lock through the gameplay checks, including parallel cases.
- Standard `cw dev` C edits on Linux x64 with GCC reuse the replay host’s C and math libraries, as TinyCC edits already do. Standalone executables and exports keep their normal link settings.

## v0.160.0 (2026-12-16)

### Added

- The host can hand a static scene node to a player with `cw_net_assign_authority`. Late joiners receive the owner, disconnects return control to the host and stale updates from earlier assignments are ignored.
- Orbital Dispatch shows two peers exchanging RPCs, synchronizing a courier and spawning deliveries. The GPU-free `tests/playtests/dispatch.json` replay checks two trips over a lossy link.
- Chromium captures with `tools/run-cart.mjs --until-tick N --frames LIMIT` stop at the exact gameplay tick even when the number of loading frames varies. Missing or skipped ticks fail the run.
- `tools/bench-startup.mjs` compares scripted and neutral Chromium runs on GL and WebGPU. Measure cart download size, loading time, first frame and first gameplay response. Set byte and time limits for a regression check. Use `--profile-calls` to rank synchronous browser graphics calls by frame and inspect the shader uniforms behind slow GL queries.

### Changed

- The first empty shader warm-up slice leaves Water3D for the next slice, separating water compilation from post-processing. The new `warm-water` gate compares state and pixels with eager water at the same tick.
- River Canyon uses the engine worker pool to generate cliff heights and shade the walls in parallel before the first gameplay tick.

### Fixed

- Early scene debug requests wait for the tree during startup. The Chromium runner queues subsequent commands and reports conflicts with explicitly scheduled frames. Previously a camera edit could fail before the scene loaded and the next edit would hide its error.

## v0.159.1 (2026-12-16)

This is the first published desktop SDK with `cw`. The v0.159.0 tag failed the Windows host check before publication. This release includes its single-run `cw retest`, `--build-dir`, `cw explain --by-control` and split-screen reflection fixes, including `ssr_edge_fade`.

### Added

- `cw hotspots CAPTURE` ranks visible meshes by extra opaque layers and clustered light candidates at their exact pixels. Night Street includes the shaders needed for instanced object masks.

- Run native scenario batches with `cw test PLAN --cases FILE --jobs N` in a checkout or desktop SDK. `cw retest BATCH` checks repairs twice and requires previously passing cases to keep their original traces.

### Changed

- Native CPU playtests launch the game directly, reusing the executable digest while the build stays unchanged. Each case still has its own process, save file and input script.

### Fixed

- Windows `cwpack` normalizes native path separators before resolving manifest-relative art and creating output directories. This fixes `cw assets` in external SDK games.

## v0.159.0 (2026-12-16, tag only)

### Added

- `cw retest FAILED_RUN` rebuilds a game, checks the original failure against its trace and repeats a passing repair to confirm matching gameplay. Use `--build-dir DIR` with retest, verify or replay to run a recording in a different CMake tree.

- Desktop SDKs now include `cw` for configured CMake games. Agents can discover commands and SDK identity, search API docs, audit assets, run assertions and replay games without an engine checkout.

- `cw explain --by-control` isolates the necessary inputs within a frame and reports the failure when each retained change is removed. It works with fresh processes and Linux timeline checkpoints.

- Set `PostProcess.ssr_edge_fade` to soften screen-space reflections as their hits leave a camera's view. The fade is relative to each view's shorter side and defaults to zero.

### Fixed

- Screen-space reflections no longer sample the adjacent player's color along split-screen seams. Equal distance fade endpoints give a hard cutoff. If the nearest-depth grid cannot be allocated, the trace uses full-resolution depth directly.

## v0.158.0 (2026-12-16)

### Added

- `perf-frame.mjs --visual-dir` records hashed debug state alongside each screenshot. Add checkpoints with `--visual-at` and compare gameplay fields with `--match-state`. `cw optimize` rejects candidates with mismatched state.

- `cw assets` flags missing normal-map frames, invalid tangent vectors and triangles mixing opposite tangent signs at every LOD. Set `mesh.orthogonalize_tangents true` to correct skew and length while preserving the authored signs during mesh optimization.

- `cw capture --limits` and `cw budget` check clustered light lists, dropped lights, discarded references and shadow redraws on every frame. The same counters are available from `perf render` and `perf peaks`.

- `cw capture --views light_count` maps clustered light candidates at scene depth on GL and WebGPU. Inspect a pixel with `cw probe`, check grid overflow in the manifest and set `maxLightCount` on a region in `cw visual`.

### Fixed

- Chromium profiling now measures the exact frame window in the player loop and counts WebGPU timestamps by submission time. `cw optimize` checks summary rows against clean runs. Older Chromium reports need a fresh run to record frame boundaries.

- `agent-score.mjs --verify-evidence` rejects incomplete or contradictory passing reports. It checks the jump and race controls and reconstructs pickup and repair traces before accepting their hashes.

## v0.157.0 (2026-12-16)

### Added

- `cw capture --views overdraw` measures overlapping opaque fragments on GL and WebGPU. Inspect one pixel with `cw probe` or set `maxOverdraw` on a fixed or moving region in `cw visual` to find the frame and pixel that exceeded the limit.

- `cw capture --at 3,12,23` saves earlier frames with their own state and pass data during each playback. `cw probe` and `cw visual` check the recorded PNG hashes before using those images.

- `cw capture --views object_id` and `cw probe` identify visible meshes, scene paths and pixel bounds. Use `node` and `minPixels` with `cw visual` to test visibility and framing. Regenerate game shader tables that use the `gibuf` extension.

- `cw visual` accepts per-frame subject boxes with limits on edge clearance, size, contrast, saturation, sharpness and clipping. These checks can run without a reference image.

- Add `flows` to a playtest limit to check every balance change against earning and spending counters. Search, replay and seed comparisons report the first incorrect payout and its contributing counters.

- `agent-score.mjs --paired --suite --verify-evidence` checks each trial's build, grader output and usage record before scoring a comparison. All four graders identify the task in their reports.

### Fixed

- Update three.c to v0.187.75 for explicit blending on opaque materials. WebGPU now honors the selected blend mode and GL blends in linear space before sRGB encoding.

- WebGPU could clear the first material or object mask after drawing it. The initial clear now runs before the scene draw.

- Unlit meshes without normals participate in the object ID pass. Captures now reject missing shader programs before interpreting the frame.

- Godot benchmark replays isolate recorded actions from physical input. A connected controller could move a player during a headless run.

## v0.156.0 (2026-12-16)

### Added

- **Match recovery.** Run `cwrelay --match 2 --resume-ms 10000` to reserve disconnected slots. Save a private ticket with `cw_net_relay_ticket` and use `cw_net_relay_resume` on a replacement transport to rejoin the original match. Each successful return rotates the ticket.

- **Rollback recovery.** Set `wait_for_reconnect` on every peer to keep missing inputs provisional. Use `cw_rollback_rebind` to detach and resume a running game on a new session with the same slot and protocol. Peers stall at `max_prediction` and correct their predictions when input returns.

- **Visual checks for build selection.** `perf-frame.mjs --visual-dir` captures native screenshots after timing. `cw optimize --visual` checks their hashes and excludes visual regressions. Use `maxChanged` on a subject region and `--min-gain` to require a repeatable p95 improvement.
- **Moving texture checks.** `cw visual` can scan changes between captures for repeating effects with `motionTiling`. It reports both ticks, the affected pixel box and the offset between repeats. Mark camera cuts to keep sequences separate.
- **Race trials.** Check headless and rendered finish orders, compare all eight drivers tick by tick and test a submitted regression check by holding each driver on the grid with `tools/agent-race.mjs`.
- **Double jump trials.** Compare Cartwheel Engine and Godot movement with individual jump inputs removed, retry while airborne and check the first jump after landing with `tools/agent-jump.mjs`.
- **Seeded pickup trials.** Grade Cartwheel Engine and Godot submissions with `tools/agent-pickups.mjs`. Replay both seeds twice, verify movement and scoring every tick, and test the last active tick and first expired tick independently.

- `cw assets ROOTS --ragdoll MODEL --parts N` generates an editable C
  header, a capsule thumbnail and measurements from a packed skinned
  model. Build the native `cwfit` tool alongside `cwpack`.
- `cw_ragdoll_fit` fits up to 32 capsules directly from a bound rest pose.
  It combines bones along chains to preserve separate limbs under a
  smaller part budget. Generated ball joint limits are starting values.

- `cw assets ROOTS --collision MODEL --lod N` bakes the packed glTF
  scene into a welded static collision mesh and a `collision.png` thumbnail.
  The report records bounds, actual levels, triangle ranges and a checksum.
- `cw_mesh3d_load` reads the result from the game's assets. Use
  `cw_mesh3d_decode` for in-memory data. Both build a reusable Box3D
  collision mesh for static bodies.

- `cwrelay --match N` forms isolated mesh matches for 2–8 players per
  URL path. Players join automatically or use `?ready=0` for explicit
  ready checks. Inspect waiting counts with `cw_net_relay_lobby` and
  change readiness with `cw_net_relay_ready`. New arrivals never fill
  slots in a running match.
- `tests/net.mjs --match` runs WebSocket rollback checks through the
  matchmaker, including the deliberate desync controls.

- Spatial players and spectators can request `?batch=1` to receive ordered
  groups of updates in one WebSocket message. Use `cw_net_world_unpack`
  with `CW_WORLD_BATCH_MAX` slots for both grouped and single packets.
  Existing connections keep the original protocol by default.
- `tools/bench-authority.mjs --batch` reports WebSocket message counts and
  checks all neighbor states and acknowledgements in dense rooms.

- Run fixed-step server rules with `cwrelay --world --authority tools/arena-rules.mjs`.
  The sample resolves contested pickups, limits movement and keeps scores on the server.
  Players send sequenced controls with `cw_net_world_input` and receive their own
  state, tick and input acknowledgement in `CW_WORLD_SELF`. Spatial filtering,
  deltas, spectators and reconnects remain available.
- `tools/bench-authority.mjs` measures dense rooms and checks every player's
  acknowledgement and reconstructed neighbor state after each round.

- Spatial worlds support independent spectator slots. Start `cwrelay`
  with `--world --spectators N`, connect with `?spectate=1` and move the
  camera with `cw_net_world_watch` after `CW_WORLD_SPECTATOR`. Cameras
  receive nearby updates without publishing state. Reconnect tickets
  keep the role and restore the camera's previous cell.
- `tools/bench-world.mjs` measures mixed player and spectator rooms,
  checks every timed delivery and verifies both roles after an outage.

- `cw explore` can test longer action sequences after a suspected stall.
  The optional `recovery` search saves a plan for each stalled prefix,
  verifies escapes in fresh game processes and reports budget cutoffs
  separately from searches that exhausted every allowed continuation.

- `cw verify BATCH_DIR --jobs N` checks a complete dev batch against one
  standalone build. Each case reports the first frame and fields that
  diverged, including differences that still satisfy all assertions.

- Optional `cw dev --tcc` for standalone Linux x64 C projects. Gameplay
  modules use TinyCC and the system linker. Replay selects the recorded
  module and `cw verify` checks it against the regular executable. The
  edit benchmark accepts `--tcc` with either `--dev` or `--session`.

- Linux `cw dev` can test several scenarios per build with `--cases FILE --jobs N`
  or a single JSON request in `--stdio`. Each scenario runs in its own process
  with independent saves and replay artifacts. Results stay in request order,
  including failures. Missing debug fields now identify their first frame.

- Water3D can layer a deterministic three-band FFT ocean over authored waves.
  Set `ocean_height`, `ocean_wavelength`, `ocean_heading` and `ocean_seed` to
  reproduce a sea state. Buoyancy, `cw_water_sample_at`, the surface and the
  underwater pass share the same fields. Existing scenes default to zero height.
- The `water-ocean-surface` gate compares rendered heights with gameplay
  probes and checks that removing or mistiming the ocean breaks agreement.

- Attach `LightProbeRegion3D` to moving props to refresh old and new influence boxes in overlapping DIRTY lighting grids. The region follows parent transforms, visibility and removal. Use `padding` to extend its reach and `invalidate` for stationary material changes. Updates share existing probe budgets.

- `cw budget CAPTURE --limits FILE` evaluates saved color traces offline. Both budget commands report the first breach, earliest peak and number of frames over each maximum. Use inclusive `from` and `to` windows to separate startup from steady gameplay.
- `cw budget --against` checks `maxIncrease` per frame against a matched capture and rejects mismatched input or gameplay.
- Native `CW_TRACE_RENDER=1` includes per-frame work in state traces. `cw capture` stores a separate rendering digest alongside gameplay evidence.

- `perf render [FRAME]` reports historical 3D submissions, visibility, projected LOD error and lighting updates. `perf slow` includes the work performed on the slowest frame.
- `perf peaks` records the first frame and tick of each maximum since reset, including the last render and spikes older than the timing ring.
- `cw capture --limits FILE` checks color replay peaks on each backend. A `RENDER_BUDGET` failure keeps the images, traces and offending metrics in the capture directory.

### Changed

- **Faster TinyCC edits.** On Linux x64 with GCC, `cw dev --tcc` reuses the replay host’s C and math libraries when linking ordinary gameplay modules. The standalone verification build keeps its normal link settings.

- Rebuild clients against the new SDK. `cw_world_event` now includes
  `tick` and `sequence` for authoritative snapshots.

### Fixed

- The pickup repair starter now uses the built-in sans font for its score, timer and controls.

- The animation sampler test generates its keys with `cw_sincos` so
  native and wasmcart compare identical inputs. It also releases the
  skinned glTF fixture after the test.

- When gameplay requests Quit, Linux timelines retain the parent
  checkpoint. Exploration records the terminal frame and can continue
  on another route. Short replays report `EARLY_EXIT`.
- macOS SDK packaging uses Python 3 to avoid a GNU tar source download.
  Linux packaging now checks the archive process directly.

- Underwater light shafts use a per-pixel integer hash on GL and WebGPU to remove diagonal sampling patterns.

## v0.143.0 (2026-12-16)

### Added

- `cw_gi_set_grid_budget` shares a per-frame capture limit across bounce lighting grids, including bakes and refreshes. `cw_gi_get_stats` reports the cap and `grid_deferred` count.
- `LightProbeGrid3D.prioritize_camera` gives nearby changes an early update while reserving turns for distant changes. Inspect `last_probe` to see which probe was captured most recently.

### Changed

- Linux `cw dev` hashes the existing host during gameplay compilation and checks its identity again before replay. CPU playtests load the project settings without importing platform exporters.
- `tools/agent-edit.mjs` now reports paired Cartwheel Engine and Godot timing ratios with 95% bootstrap intervals by launch order. First verified tick and process exit are measured separately.

## v0.142.0 (2026-12-16)

### Added

- Procedural meshes can pin silhouette edges and attachment points at every detail level with `cw_procedural_lod_desc.vertex_locks`.
- `cw_visibility_get_stats` identifies the mesh, procedural chunk and level with the largest projected camera LOD error. Read the estimate in pixels from `VisibilityManager.lod_peak_px`.
- Unit suites expose the first failing function, expression and source line through `unit.first_failure` and `unit.failure_line`. The cross-host gate prints them on failure.

### Fixed

- Native hot reload and code-only edits inherit app include paths, compile definitions and compiler options added after `cw_add_app()`.
- Orthographic cameras now keep mesh detail stable when moving along the view axis. Perspective LOD uses camera depth for glTF, procedural chunks and regular meshes, accounting for depth changes near the edges of a wide view.
- The resource gate now runs on WebGPU and checks that texture uploads release CPU pixels while retaining a backend texture.

## v0.141.0 (2026-12-16)

### Added

- `cw explain FAILED_RUN --against PASSING_RUN` isolates input edits that make a recorded test pass, checks the effect of removing each retained edit within a trial budget, and saves a verified replay alongside `explanation.json`. Linux executable recordings can reuse a checkpoint with `--timeline`.
- River Canyon exposes `canyon.clear_held`, `canyon.reachable` and snag decisions so a replay can distinguish early releases from missed interaction windows.

## v0.140.0 (2026-12-16)

### Added

- 3D rollback now captures the Box3D solver, including rigid body velocities, contact caches and Area3D overlaps. Restoring a snapshot reconnects recreated nodes to their bodies and joints and retains triangle mesh geometry. Consecutive snapshots share identical collision geometry. The desync check includes Box3D’s state hash.

## v0.139.0 (2026-12-16)

### Added

- `cw verify PACKAGE_DIR --against OTHER_PACKAGE_DIR` checks both receipts and compares the exported files. The same option on `cw publish` requires matching builds before release creation.

### Fixed

- Source-built exports map build and project paths in compiler messages to stable names. SDL's embedded file paths no longer change Linux binaries between worktrees.
- ZIP exports use UTC timestamps. Linux tar exports handle apostrophes in output paths and report compression failures.

## v0.138.0 (2026-12-16)

### Added

- `cw assets` measures collapsed UVs and zero-area triangles on packed base meshes and LODs, checks normals and identifies the first affected triangle or vertex. The audit supports meshoptimizer-compressed streams.
- `mesh.lod_uv_weight` optionally includes the first UV set when simplifying geometry. The glTF cache version changed so the importer applies the new setting to cached models.
- `cw visual` audits label sharpness, contrast, overlap, expected names and map marker placement without reference screenshots. Labels and expected names can change per frame.

### Fixed

- `cw visual` checks overlapping areas near the edges of large screenshots for repeated textures and reports the affected box in screenshot coordinates.

## v0.137.0 (2026-12-16)

### Added

- `cwrelay --world --delta` sends a changed byte range to existing neighbors. `cw_net_world_apply` rebuilds complete snapshots. The relay shares frames and batches writes, and `bench-world.mjs --dense` checks every recipient in a crowded cell.
- A `NetSpawner` authority can hand a live child to another player with `cw_net_transfer_authority`. Late joiners receive the current owner. Synchronizers track update sequences separately for each sender so observers can follow a change of owner.

## v0.136.0 (2026-12-16)

### Added

- `cwrelay --world --resume-ms` and `cw_net_world_join` restore a disconnected player’s ID, snapshot and current neighbors with a rotating room ticket. Recovery is opt-in.
- `cw assets` reports the largest textures, stored mip levels, RGBA8 footprint and conflicting color and data uses. Projects can set limits on each texture edge, total RGBA8 bytes, unknown images and transfer conflicts.

### Fixed

- The glTF importer encodes embedded clearcoat normal maps as linear data. Its cache version changed so existing packs pick up the correction.
- Invalid IES files now fail packing without freeing an uninitialized pointer.

## v0.135.0 (2026-12-16)

### Added

- Bounded LightProbeGrid3D volumes separate bounce light across room boundaries. Moving a volume restarts its bake, and moving receivers select a grid per draw.
- three.c v0.187.74 generates shader tables with concurrent mock captures and checks each new state twice. Set `T3_CAPTURE_JOBS` to adjust concurrency.
- `cw explore` saves verified recordings for reduced failures and successful routes. Inspect the first violation with `cw diagnose` and retest the saved plan after a fix. Replay plans now support timed commands, field limits and delayed progress checks.
- `cw explore` and `cw balance` build standalone projects before running trials. Variants and seeds share one build per project.

## v0.134.0 (2026-12-16)

### Added

- Set progress deadlines in replay, exploration and balance plans. A missed deadline reports the baseline, expected value and first failing frame. Rewinding restores each active deadline.
- Linux `cw dev` runs gameplay modules in a fresh CPU host. Keep the driver open with `--stdio`, recover from build failures and use `cw verify` to compare the standalone executable with the recorded run.
- Matched Cartwheel Engine and Godot repair projects, a tick-by-tick replay grader and a warm edit benchmark that separates time to verified output from process shutdown.
- Standalone native playtests reuse the Ninja configuration across source edits. Changes to project settings or the build cache trigger configuration again. Projects with plugins keep the full configuration step.

### Fixed

- Native playtests record input from tick one, including single-frame runs. Seeking no longer delays queued commands by one frame to enable tracing.

## v0.133.0 (2026-12-16)

### Added

- **Performance comparisons.** Use `cw optimize` on interleaved `perf-frame` results to compare paired timings and select builds within p95, p99 and GPU budgets.
- **Repeating scenery.** Enable `tiling` in `cw visual` to flag repeated detail and report the pixel offset, including diagonal repeats. Works without a reference screenshot.
- **Project workflow.** Create a project and replay with `cw new`. Build it with `cw test`, repeat the suite with `cw verify --all`, export presets with `cw package`, check file integrity with `cw verify` and preview a GitHub release with `cw publish --dry-run`.
- **Material inspection.** Capture roughness, metalness and linear diffuse contribution with `cw capture`. Use `cw probe` to read the values at a pixel on GL and WebGPU.
- **Local bounce lighting.** LightProbeGrid3D can refresh nearby probes when point or spot lights change. Choose `DIRTY` with `track_lights`, or queue world-space boxes with `cw_light_probe_grid_invalidate`. Inspect `dirty_probes` for work remaining.

### Fixed

- Very Low terrain breaks up the repeating ground texture using smooth coordinate offsets. The base layer still samples each map once.
- `cw new` creates projects on Node 24.22.3 while refusing to overwrite existing directories.
- Native exports accept an SDL2 source tree with the engine patches already applied. Linux SDK jobs use the same signed Ubuntu package sources and retry logic as main CI.
- A full grid rebake during an incremental sweep now includes probes before the current cursor. Incremental updates visit each probe at most once per frame.

## v0.132.0 (2026-12-16)

### Added

- **Paired benchmark intervals.** The agent scorer reports time, cost and token ratios per accepted task with paired bootstrap intervals. Mixed machines or protocols fail validation.
- **Asset audits.** `cw assets` builds a game pack, checks packed model references and reports file hashes, duplicate bytes, LODs and model notices. Use `--limits` to fail builds over budget.
- **Vertex deduplication.** Enable `mesh.deduplicate` in cwpack to merge identical vertices before mesh optimization while preserving UV seams and morph deltas.
- **Spatial worlds.** Run `cwrelay.mjs --world` to exchange nearby snapshots with 32-bit player IDs. `tools/bench-world.mjs` tests up to 5,000 connections in a single world and reports relay CPU and memory separately.
- **Cross-host multiplayer.** `cw_net_websocket_new` connects a native player and a wasmcart player to the same relay. Native builds use bq_websocket with unencrypted IPv4 `ws://` connections. Run `scripts/fetch-deps.sh --only bq_websocket` when updating an existing native source build.
- **Paired balance tests.** `cw balance` compares bots and playthroughs across seeds, records completion and win rates, checks for regressions against a previous build and saves replay plans.
- **Action discovery.** `actions [seat]` reports bindings and strengths. `cw actions PLAN` saves replay choices and flags shared bindings. Search plans can now use action names.
- **Gameplay coverage.** Use `cw explore` to search for new combinations and transitions, check per-frame bounds and gains, and report routes where none of the available actions changed the selected fields.

### Fixed

- The relay releases a room slot when a client disconnects without sending a WebSocket close frame.
- Hex Board bots step inward when a row narrows. They could previously stall indefinitely pressing toward an off-board cell.

## v0.131.0 (2026-12-16)

### Added

- **Screenshot checks.** `cw visual` compares named regions with approved frames and flags lost sharpness, contrast or saturation, clipping, possible ghosting and abrupt changes.
- **WebGPU meshlets.** three.c v0.187.73 adds ordered meshlets and a bounds hierarchy. Try `PostProcess.meshlet_culling` on full draws and check `render.meshlets_tested`. The default remains fixed tiles.
- **Frame spikes.** `perf slow N` reports the slowest individual frame and its largest phase alongside the average bottleneck. `perf N` and `tools/perf-frame.mjs` report p99.
- **Rendered diagnostics.** `cw capture` replays a checked CPU plan on GL and WebGPU and compares selected state at every frame. `cw probe` reads a pixel from the saved views. The new PostProcess `WORLD_NORMALS` view shows geometric surface normals in world coordinates.
- **Linux CPU checkpoints.** `cw timeline` pauses at a frame, branches with alternate input and rewinds using copy-on-write processes. `cw simulate` checks batches on parallel workers. `tools/explore.mjs --timeline` reuses shared prefixes while still confirming reduced recordings in fresh processes.
- **Agent CLI.** `./cw test` builds a native game, runs a CPU replay and checks frame ranges. Inspect a frame, replace the remaining input, diagnose the first failed assertion or reduce its input while retaining the same observed state. Each command returns one versioned JSON result. The CLI and live C iteration driver share compiler diagnostics and spelling suggestions.

## v0.130.0 (2026-12-16)

### Added

- **CPU playtesting.** Run native games with `tools/run-cart.mjs --simulate` to step gameplay without a display, GPU or audio device. Run independent simulations with `tools/simulate.mjs`. Set `CW_SIM_AUDIO=1` for games driven by the mixer clock.
- **Replay diagnosis.** Trace selected fields after each update, find the first differing tick and reduce a recording to a shorter reproduction. The debug channel can explain input routing and game decisions, freeze recent input and restore a scene checkpoint.
- **C iteration.** `tools/iterate.mjs` keeps a paused native game alive across compatible code changes. It reports compiler errors and lets you retry an edit without losing the running module.
- **Automated playtests.** `tools/explore.mjs` searches for goals and forbidden states. Verify reduced input on GL and WebGPU, check framing and texture repetition in captures, and compare matched agent trials with `tools/agent-score.mjs`.
- **Flowing rivers.** Water3D models discharge, wind waves and sediment transport. Sample local current and bed depth with `cw_water_river_at`, or combine the current with a swimmer's stroke using `cw_water_swim_velocity`. The new River Canyon sample lets you steer, dive and break persistent driftwood snags.

### Changed

- **Seeded runs.** Native and romdev runs accept `--seed`. Arena Game demonstrates a pickup and a miss with identical inputs and two different seeds.
- **Continuous integration.** Pull requests and main pushes build native games and dual carts, run CPU and unit checks and select graphics checks by changed paths. The full 22-job graphics matrix runs nightly and on manual dispatch.

### Fixed

- **Rollback.** Wide input histories now split across messages when a resend window exceeds the transport limit. The stress tests compare two, four and eight peers with a local simulation under packet loss, jitter and duplication.
- **Simulation timing.** Shell starts advance on simulated frames. The physics scaling benchmark measures time inside step batches so rendering between updates cannot skew the comparison.
- **River rendering.** Wind bands fade when the mesh cannot resolve their wavelengths, reducing repeating diagonal patterns while preserving the motion sampled by gameplay.

## v0.129.3 (2026-12-15)

### Fixed

- **A debug build of a game no longer stops at shutdown over what the game still holds.** `cw_res_shutdown` frees every resource whatever holds it, and two of its checks called that an error: a glTF scene with instances still alive ("a glTF scene freed with N live instances") and a sub-resource, such as `model.glb#material/0`, that was never released ("sub-resource ... still referenced while its parent is freed"). Games do not release what they loaded before they end: instances stay in a three.c scene of the game's own that nothing frees, or under a node whose object the game kept a reference to (the tree is freed at shutdown, the object is not). Both are let go of at shutdown now: an instance keeps its own references to the geometry and materials it draws and stops being an instance. Outside shutdown both checks stand as they were. Release builds have no asserts and were not affected; the debug SDKs were. Gate `res-shutdown-live` (`unit_res_shutdown_live` ends holding three instances and two sub-resources; controls `CW_TEST_RES_SHUTDOWN=strict`), which `scripts/sanitize.sh` also runs under ASan.
- **A debug build compiles `cw_r2d_text` with a style written in the call.** Without `NDEBUG` the header wraps `cw_r2d_text` in a macro that notes the caller's file and line; it named four arguments, and the commas of `&(cw_text_style){ .size = 20, .color = c }` are arguments to the preprocessor, so the call did not compile ("macro cw_r2d_text passed 5 arguments, but takes just 4"). The macro is variadic. Gate `text-caller-macro` (control: the four-argument macro).

## v0.129.2 (2026-12-14)

### Fixed

- **Clustered lighting: a larger output after a lower graphics preset no longer writes past the light grid's counts.** The froxel grid's per-thread counts (one for each cell of a depth slice) were made again only when its scratch grew, and the scratch is a slice's cells times the lights a cell keeps: Low and Very Low effects detail keep fewer lights a cell, so a grid that then got more cells (a window made larger, or since v0.129.0 a cart's Display resolution raised) still fit the scratch it had and kept the counts of the smaller grid, and binning the lights wrote past them. The damaged heap stopped the game some frames later, wherever the block was next walked or freed. The counts now grow with the cells. Found by picking a larger Display resolution on Very Low in a game with clustered lights. Unit case `froxel.regrow` (control `CW_TEST_FROXEL_COUNTS=old`).

## v0.129.1 (2026-12-14)

### Fixed

- **Display resolution: a GL host that does not resize is found out for a smaller size too.** v0.129.0 looked only for a frame too small (the far corner of the new frame). On a wasmcart host before 0.47.2 a pick under the size the host made at load (720p in the game where the web player asks for 1440p) passed that check, and the game drew a 1280x720 picture into the corner of the host's 2560x1440 frame, the rest of it stale. The first frame after a change now also reads the pixels just past the new frame's right and top edges: where they exist the host kept its larger frame, the output goes back to the size the host's frame has before anything draws, and the setting is no longer offered on that run. `cw_gfx_set(CW_GFX_DISPLAY, ...)` does nothing where the setting is not offered, as its header says. Gate `display-resolution` picks 720p under Auto's 1080 lines on GL (control `CW_TEST_DISPLAY=grow`, the check of v0.129.0: the corner picture).

## v0.129.0 (2026-12-14)

### Added

- **Display resolution: a cart's players choose the output's size in the game's own Graphics page** (`cartwheel/quality.h`, the rendering guide, "Graphics settings"): Auto (the default: the size the host prefers, as before), 720p, 1080p, 1440p or 2160p, as a PC game's resolution list. A web player that asks every game for 720p no longer decides: the player picks 1440p in the game and gets a 2560x1440 picture. The width comes from the picture's shape (the host's under `cw_app_desc.fit`, else the design size's). The cart resizes its own frame between two frames through wasmcart's runtime resolution change (the GL default framebuffer or the WebGPU surface takes the new size and `wc_info_t` says so); the logical size, the 2D canvas and every layout stay as they were, so the HUD and text get sharper, never smaller, and the app gets a `CW_EVENT_RESIZE`. Resolution (the 3D scene's share, 50% to 100%) and the Upscaler apply on top of it, unchanged. It is the player's alone, as they are: no preset, Auto step or scope changes it, and it is kept in the same save word (three bits the word had free; an older word reads as Auto, and an older engine reading a new word keeps everything else). The shell's Graphics page shows it as its first setting; `cw_gfx_*` take it by its id `CW_GFX_DISPLAY`, which is outside the listed settings (`cw_gfx_count`, the scope cap arrays and the lever ids are unchanged), and `cw_gfx_offered` says where it is a choice. It is offered in a cart only: natively the window, or the screen when fullscreen, is the output; a deterministic run keeps its fixed size; an app with `pixel_scale` or `ui_min_lines` keeps its own pixel size. A size is never larger than the GPU holds in one texture (2160 lines of a 21:9 picture on a device limited to 4096 across become the largest frame of that shape that fits). Debug: `quality set display auto|720|1080|1440|2160`, field `cw.display`.
- **The Graphics page asks before it keeps a larger size.** Picking a Display resolution with more pixels than the one in use changes the picture at once and shows `Keep 2560x1440?` with the accept and back prompts and a ten second countdown: accept keeps it, back (or no answer, or the game closing the page) goes back to the size before, and the save word holds the size before until it is kept. A size the device cannot draw, where the picture is black, the GPU is lost or the page dies, is so never what the next run starts at. A smaller size is kept at once; `cw_gfx_set` from a game's own menu or a tool keeps its value at once. Auto (the preset) is not left lower by a size the player turned down: going back puts it on the rung it had before the question, a kept larger size goes on from the rung it reached, and a kept smaller size starts Auto from the top again, as a run does (where only frame time is measured, a browser or GL, Auto never climbs by itself).
- **A GL host that does not resize is found out before a frame is drawn into it.** wasmcart's hosts before 0.47.2 (and wasmcart-native before its matching fix) keep a GL cart's first framebuffer, so a larger frame would be a cropped corner. In the first frame after a size change the engine clears and reads one pixel at the far corner of the new frame; when the host did not follow, the output goes back to the host's size before anything draws, the setting returns to Auto and is no longer offered on that run. WebGPU needs no check: the cart configures its own surface, and every WebGPU host tried (wasmcart 0.46 in Chromium, romdev) follows.
- Gates: `quality-unit`'s `display` case (the values, the save bits beside every choice, an older word, a scope, the page's question kept, refused, unanswered and closed, Auto's rung after each, the resize between two frames with the logical size unchanged, a native window; controls `CW_TEST_DISPLAY=stuck`, `CW_TEST_DISPLAY_NO_TRIAL` and `CW_TEST_DISPLAY_AUTO_STAYS`) and `display-resolution` (the pick in the shell's Graphics page in headless Chromium: a 2560x1440 frame on WebGPU with the page unchanged, back to the size kept before on East, a whole picture on GL whether the host follows or not, a deterministic run on romdev fixed; control `CW_TEST_DISPLAY=stuck`).

## v0.128.0 (2026-12-14)

### Added

- **A cart says how many play at once** (`cw_add_app(... PLAYERS n)`, or `players = n` in `project.cwproj` for the app the project names; `cmake/app.cmake`): the manifest's `players`, the most pads the game reads at the same time, from 1 to 4. A game that passes one pad between players is 1. A launcher or a site reads it to offer a game to several people (play.wasmcart.org does for a value above 1). Without it, or with 1, the manifest has no `players` and a host reads that as one player; a value that is not a whole number from 1 to 4 stops the configure. The project templates carry a commented-out `players` key, and [Ship your game](docs/shipping.md) has a section on it. Test `tests/cart-players.mjs` (the rule, the project key, the configure, the pack tool, the built `shell_join` carts; its controls must fail).

## v0.127.5 (2026-12-14)

### Changed

- **Fewer first-draw stalls when new characters or expressions appear on WebGPU** (three.c v0.187.72): skinned meshes whose skeletons differ by a few bones now share one shader program, and morphed meshes share one whatever their vertex count, so a new rig or facial expression mesh no longer builds its own pipeline the first time it draws. In a four-player Street Toughs fight, new pipelines over the first fight fell from 31 to 10.

### Fixed

- **No false "unsupported material" error for water on Very Low with a reflection probe** (`src/gi/reflection_probe.c`): Water3D switches its material to the `waterlow` extension on the Very Low preset, and global illumination left it alone as it does `water`, but still logged it as a material it could not light. Test case `shading_cache/gi_water`.
- CI installs its Ubuntu packages from the runner's Ubuntu sources only, so an unavailable third-party package feed no longer stops a build.

## v0.127.4 (2026-12-13)

### Fixed

- **Large uploads no longer abort WebGPU on a scene change** (three.c v0.187.71): geometry, index, instance and culling data each went to the GPU queue as one write of any size, and a write of tens of MiB could abort in Dawn (seen on Vulkan when a game changed scenes and uploaded the new one's geometry at once). Each upload now goes in writes of 4 MiB at most, as the 2D renderer's stream already did; the buffers hold the same bytes.
- **A light at zero energy no longer takes a volumetric fog slot** (`fog_energy`; `src/scene/render3d.c`): the fog lights a fixed number of lights, taken in tree order, and a shown light with energy 0 (a pooled ExplosionFlash waiting for its next blast) took one, so with enough of them idle a light later in the tree lit no fog. Checked every frame, so a light takes its slot again when its energy returns. Gate `fog-volumetric-idle` (samples/fog_shafts with the spot at energy 0: one fog light, the sun; its control restores the spot).

## v0.127.3 (2026-12-12)

### Changed

- **Objects kept on the drawn ground update faster** (`cw_terrain_follow`, and scatter's ground offsets): points in the same finest terrain patch share one level-of-detail lookup within a camera update or worker job; each point still gets its own height and morph. The follower update for 768 batches of eight nearby instances fell from 756 to 572 microseconds.

### Fixed

- **A native build with `CW_WGPU=OFF` compiles and links again** (shadows, water and scene warm-up). Carts still ship with both GL and WebGPU.

## v0.127.2 (2026-12-12)

### Fixed

- **Adding many terrain followers is fast** (`cw_terrain_follow`): registering an object places only that object for the last camera instead of re-placing every follower already registered. A game adding 768 batches of eight instances spent 432 ms on registration; it now takes 1.4 ms. Registering an object also no longer applies another follower's pending height change early; the rest follow at the next `cw_terrain_update` as before.

## v0.127.1 (2026-12-11)

### Fixed

- **An instanced model whose geometry is swapped draws whole on GL** (three.c v0.187.70): a t3_instanced_mesh given another geometry at the same version (a level of detail, another body) drew the new geometry's index count from the old one's buffers: figures missing parts, or a crash when the old geometry had been freed. One that casts with a `shadow_geometry` of its own had the same fault. Its vertex array is now kept by the geometry's id. WebGPU drew these right.
- **Instance matrices or colours replaced by another attribute are drawn and culled as they are** (three.c v0.187.70, GL and WebGPU): the instances' bounds, and on GL the buffers, were kept from the attribute before when the two were at one version.
- **Triangle culling on WebGPU no longer drops triangles of geometries that share an index** (three.c v0.187.70): the second was culled by where the first one's triangles are.

## v0.127.0 (2026-12-10)

### Added

- **Show controls** (`cartwheel/shell.h`): a game that draws its controls on screen during play sets
  `cw_shell_desc.prompts_setting`, and Settings gets a saved "Show controls: On / Off" row, On by default, between
  Controls and the game's own rows. `cw_shell_prompts_shown()` says whether to draw the reminder; the debug field
  `shell.prompts` publishes it. A game that does not ask for it keeps its Settings page as it was.

## v0.126.7 (2026-12-10)

### Fixed

- **CI shares fit their time again** (`tests/ci-times.json`, measured from three CI runs): `velocity-copy` takes about 16 minutes and had no measured time, so it counted as 30 seconds, and the share it landed in ran out of time; v0.126.6 was tagged but not released for it.
- **`cw_loading_begin` documentation**: it said a list of `t3_object` pointers stays valid across renders; it does not (terrain, a MultiMesh or a glTF model can replace theirs in a render).

## v0.126.6 (2026-12-10)

### Fixed

- **A Water3D keeps its surface's mesh object when it rebuilds it** (`src/water/water.c`): the surface is rebuilt in the water pass, inside a render, at a graphics preset change (and for a new grid, size or wave height), and the rebuild made a new mesh object and freed the old one. A game that keeps a list of the scene's objects across renders then wrote through a freed object: Tinsel Tracks' warm-up draws every graphics rung a few renders a frame under a loading screen, hiding and showing each kind of shadow caster from a list made before the first, and its river is a Water3D. Under AddressSanitizer that is a heap-use-after-free in the game's warm-up, the object freed by `water_exec` in the render before. (Its warm-up has also trapped in a cart, memory access out of bounds; that trap was not reproduced, so whether this was its cause is not known.) The mesh object now stays and takes the new geometry, as an engine mesh's level-of-detail swap does; the pictures are byte for byte those of before (water_shore after Very Low and back to High, GL and WebGPU on romdev). Gate loading-free: `samples/loading_phase` `LP_RUNGS=1 LP_FREE_IN_STEP=1` (a step that renders once a call with a Water3D's grid changed each time, keeps a list of the scene's objects from its first render and frees a node in its last call), the profiler on, GL and WebGPU, natively and through romdev; every listed object is still in the scene after each later render (matched by address and id, never read through the list), and the cart runs on past the phase; control `CW_TEST_WATER_NEW_MESH=1` (a new mesh, as before) leaves one stale. `cw_loading_begin` says a step may render and free nodes, and that a list of object pointers does not outlive a render.

## v0.126.5 (2026-12-10)

### Fixed

- **A game with many debug fields no longer writes over the engine's statics** (`src/debug/fields.c`): the debug field table held 512 fields, and a release build (where `CW_ASSERT` is compiled out) went on writing past it into the statics that follow. Sky Fighter registers over 520 by its 719th frame and overwrote the effects' uniform location cache: natively a SIGSEGV in `cw_map_get` (from `psys_prepare`), in carts a memory access out of bounds. The table now holds 1,024 fields (what wasmcart hosts read of a cart's table); a field past it is not registered and logs one error, in every build. Gate `debug-fields-full` (app `unit_debug_fields`: 1,100 more fields at frame 2, the table full and each field past it refused, a field already in it still re-pointed; control `CW_TEST_DEBUG_FIELDS_UNBOUNDED=1`, no bound as before, into spare room past the table).
- **A native WebGPU game with triangle culling on no longer crashes now and then** (three.c v0.187.69): each draw asked which opaque item it was by a pointer subtraction, the items of the other draw lists (transparent ones, say) too; an item of another list got any index, and a negative one read the culled-draw table far out of bounds (a SIGSEGV in `wgpu_draw_prog` every few runs of Gingerbread Builders natively; where the lists sat in memory decided it, so the same run passed or crashed). An index that landed in range could also draw a transparent mesh with an opaque one's culled list. The index is now taken only for an item of the opaque list.

## v0.126.4 (2026-12-10)

### Fixed

- **The program survey walks Auto's ladder, not just the presets** (`tools/programs.mjs`, `tools/lib/programs-args.mjs` `qualityRuns`): Auto steps through rungs between the presets (High with shadows Medium, Medium with ambient occlusion off, Low with effects Very Low), and those ask for program states no preset asks for (Low's omni shadows with Very Low's plain lighting model, say). The survey switched only between presets, so a game Auto stepped onto such a rung drew those meshes with near programs (no shadows or fog) and logged an error for each (one game's table lacked 16). Every native and `--carts` survey now runs each rung from the start, High to each and back, and every step of the ladder both ways; `--presets` takes `rung1`, `rung3`, `rung5` and `--no-rungs` leaves them out (the old runs exactly). Re-survey a game's tables to pick up what its rungs draw. New debug request `quality rung <0-6>` (and natively `CW_QUALITY=rung<0-6>`): Auto on that rung of its ladder, held there in a test run. Gate `programs-rungs` (apps `unit_programs_rungs`, `unit_programs_rungs_off`: natively on GL and WebGPU, the dual cart through romdev, the survey native and `--carts`; controls: the table surveyed `--no-rungs` misses `standard+instbig+shadow+l1200+xplain`, and the survey with `--no-rungs` finds nothing). Rendering guide, "Program tables".
- **A program table of thousands of states regenerates** (three.c v0.187.68): three.c's `tools/gen-project-table.mjs` handed its state lists to its generators as one argument, which Linux caps at 128 KiB, so a 3,582-state table failed with "gen-project-table failed (exit 1)" and no cause. The lists now go in files; a failed regeneration names the step and its cause (`tools/programs.mjs` prints the generator's last line, or the spawn error).

## v0.126.3 (2026-12-09)

### Fixed

- **Gate `loading-screen` runs in CI**: it ran only through romdev, which CI does not have, so main CI failed from v0.126.0 on and the v0.126.2 SDKs never reached their release. It now runs natively too (`tools/run-cart.mjs --warmup-spread` on the fixed clock; two consecutive frames of the held bar from one run's frame dump), on GL and WebGPU, with the same checks and controls (`CW_TEST_LOADING_INIT_SHARED=1`, `CW_TEST_LOADING_STILL=1`); `--hosts native,romdev` (native alone under `CW_TEST_GPU=software`).

## v0.126.2 (2026-12-09)

### Fixed

- **The same .wasc on every development host, so the release SDKs reach their GitHub release**: the hosts packed three different carts from one game. cwpack now makes an sRGB texture's mip chain itself (Basis Universal's Kaiser filter, its tables computed without the C library's `powf`, which macOS arm64 rounds differently: its base colour mips differed); the archive lists each asset directory sorted (`patches/wasmcart*/`: wasmcart-pack took the file system's order, case-insensitive on Windows); and dependency checkouts keep their committed line endings on Windows (`core.autocrlf false` in `scripts/fetch-deps.sh`; three.c's LICENSE.md files were packed with CRLF). Linux carts are unchanged byte for byte. Control: `CW_TEST_CWPACK_LIBM_SRGB_MIPS=1` restores the old mips, which change when `powf` moves by one ulp; the new ones do not.

## v0.126.1 (2026-12-09)

### Fixed

- **The release SDKs reach their GitHub release again**: the macOS host check (`scripts/sdk-host-check.sh`) stopped at `TOOLCHAIN[@]: unbound variable` (macOS bash 3.2 treats an empty array as unset under `set -u`), so the v0.124.0 to v0.126.0 tag runs built every SDK but skipped the release. An empty toolchain list now expands to nothing.

## v0.126.0 (2026-12-09)

### Added

- **The loading screen never stands still**: a soft light sweeps over the bar on every frame it draws, and a stage that has run past 1.5 s shows the seconds it has taken, so a long stage no longer looks like a game that has locked up (under reduced motion, the seconds alone). Gate `loading-screen`, with controls (`CW_TEST_LOADING_STILL=1`, the old still screen, fails it).

### Changed

- **Loading frames are shorter**: with a spread warm-up (every player's host), a scene app's main scene loads in a frame of its own, the app's `init` runs in the next, and the first warm-up step in the one after, so the scene's load, a long init and a long first step never add up to one frame the screen cannot be drawn in. A test (a deterministic run) still does all of it in its first frame. Gate `loading-screen` (control `CW_TEST_LOADING_INIT_SHARED=1`). The guide (app platform, warm-up) says to keep each warm-up step to a few tens of milliseconds and to put long CPU work on `cw_job_background`.

## v0.125.0 (2026-12-09)

### Changed

- **Auto is the graphics default**: a game that names no quality starts on Auto at its top rung (High) and the engine measures it at the end of every frame by itself (in play unless a loading phase runs or the debugger holds the game), so a game need not call `cw_quality_auto` or `cw_quality_auto_measure`; one that calls `cw_quality_auto_measure(in_play)` still decides what counts as play. What a game starts at, first match wins: the player's choice (picked, or saved and restored); a test (`CW_QUALITY`, a deterministic run, `quality lock`: a fixed preset); the host's preferred preset; the game's own preset (`cw_quality_set(q, false)`, or `cw_quality_auto(false, ...)` for High); else Auto. Auto starts at the top because where only frame time is measured (GL, every browser) it never climbs: a slow device reaches its rung within a couple of seconds, a fast one stays at High. The graphics page shows Auto as the choice. Gate `quality-auto-default`, with controls (`CW_TEST_QUALITY_OLD_DEFAULT=1`, the old default, fails it).
- **The host's preferred quality is a fixed preset, Auto off**: a host that asks for one (wasmcart `preferred_quality` 1 to 5, a player's setting on a web player) overrides Auto, also for a game that asks for Auto; the player's choice in the game overrides the host's. A host that asks for none (0) gets Auto. Gate `quality-host` updated.

### Added

- `cw_quality_forget()`: drop a saved graphics choice and go back to where nothing was chosen (the host's preset, else Auto), for a game whose older version saved a choice the player never made.

### Fixed

- **The graphics page no longer reads the press that opened it**: a game that opens it from a fixed tick (`cw_quality_menu_open`, then `cw_quality_menu_update` in its ticks) ran a second tick in a slow frame (under 60 frames a second), whose update took the same press as accept and moved the preset one forward: High became Ultra, and the shell saved it, so a weak machine kept drawing Ultra. Gate `quality-auto-default` (control `CW_TEST_QUALITY_MENU_OPEN_PRESS=1`).

## v0.124.0 (2026-12-09)

### Added

- **Develop a game on every desktop host**: Linux x64 and arm64, macOS on Apple silicon and Intel, and Windows x64 (in Git Bash, which Git for Windows brings). Each host gets wasi-sdk 33 and Binaryen 123 built for it (sha256 pinned in the SDK's `fetch-deps.sh`), with the release's host-independent wasi sysroot and builtins, so a cart builds on any of them. A new `macos-x64` SDK, and the `windows-x64` SDK builds games on Windows itself with llvm-mingw's Windows build of the release the SDK is made with (the SDK's libraries are clang, libc++ and mingw-w64 objects, which MSVC cannot link). The SDK workflow builds a sample natively on each of the five hosts, runs it headless and packs its release cart, and a release needs the five cart hashes to be one. SDK guide ("Development hosts").
- **The same game builds the same `.wasc`, byte for byte, on every host and in any folder**: no producers section and no ThinLTO module hashes in the cart (`tools/wasm-normalize.mjs`), source paths mapped (`-ffile-prefix-map`), and fixed zip entry times and modes (`tools/lib/wasc-normalize.mjs`). Unit test `cart-normalize`, with controls.

### Changed

- **Fields that are facts of the device or backend are no longer compared between GL and WebGPU**: `host.terrain.bc7` and `host.terrain.bc7_device` (were `terrain.bc7` and `terrain.bc7_device`; a GL host reads 1 where WebGPU reads 0) and `cw.gpu.pass_builds` (was `cw.pass_builds`: the passes and pipelines a backend built). Every dual-backend game with terrain failed its gate on them. One shared rule (`vsGlFields`, `tools/lib/state-diff.mjs`) now decides which fields GL and WebGPU runs are compared on, where `tests/gate.mjs` had it written three times; the native comparisons now also skip `text.*_where`, as the romdev one did. Unit test `state-diff`, with controls (each old field name fails).

## v0.123.0 (2026-12-09)

### Added

- **The host's preferred quality is where the graphics settings start** (`src/render/quality.c`, `src/platform/cart.c`): a cart now sets wasmcart's `WC_FLAG_HOST_QUALITY` and reads `wc_host_info_t.preferred_quality` (wasmcart v0.46.0: Very Low to Ultra, or none). When the player has chosen nothing, the settings start at that preset instead of High, and a game whose default is Auto (`cw_quality_auto(true, ...)`) starts Auto on that preset's rung (Ultra's is High's, the top; Auto still steps up from it where it times the GPU). A saved choice and the player's choice on the graphics page replace it, and nothing is saved for the host's start itself. A deterministic run and a test host (`test_run`, `quality lock`) ignore it and draw High, as before. The web player on play.wasmcart.org asks for Medium unless its player picks another, so a game opens at a load a laptop can carry. The debug field `cw.quality_host` holds what the host asked for (0 none, 1 Very Low to 5 Ultra), the `quality` command reports it as `host` and `host_start`, and natively `CW_HOST_QUALITY=medium` (or `0` to `5`) plays such a host. A game that sets Auto's rung itself after init (`cw_quality_set(CW_QUALITY_HIGH, false)` while on Auto) still moves it there. Gate `quality-host` (`tests/quality-host.mjs`, `tests/unit/test_quality_host.c`, no GPU): a host preferring Medium starts at Medium and an Auto default on Medium's rung, the player's pick replaces it and is saved, a saved Ultra stays Ultra, a deterministic run stays High, and the cart in wasmcart's Node host with `preferredQuality: 3` starts at Medium. Controls: `CW_TEST_QUALITY_HOST=ignore`, `=over_save` and `=det` each fail their case, and the cart with no preference starts at High. Rendering guide ("Graphics settings and presets"), testing guide.

### Changed

- wasmcart v0.46.0 (from v0.45.0), for `wc_host_info_t.preferred_quality`.

## v0.122.1 (2026-12-09)

### Changed

- **WebGPU: the velocity pass's camera motion is written by the linear depth copy, the same pictures** (`src/render/pipeline_wgpu.c` `cw__pw_depth_copy_vel`, `src/render/pipeline_post.c` `cw__velocity_fused_copy`): the copy of the depth the passes after the opaque phase sample writes the camera's motion as its second attachment, with the full-screen program's arithmetic on the same linear depth at the same pixel and uv, so the velocity target holds the same bits and the velocity pass draws only the meshes that moved; the frame reads its depth once less. Ember Throne at 1920 x 1080 on a Radeon 780M (WebGPU, 2600 MHz, six areas, one interleaved run): the velocity pass 0.29 to 0.47 ms down to 0.10 to 0.26 ms, the frame's GPU time down by 0.04 to 0.14 ms. Gate velocity-copy (post_stack, physical_materials, showcase, motion_vectors byte for byte; `CW_TEST_VEL_COPY=0` the separate pass, control `CW_TEST_VEL_COPY=2`). GL is unchanged. Rendering guide.

## v0.122.0 (2026-12-09)

### Changed

- **Less main-thread work a frame, the same pictures** (Ember Throne in the web player, bazzite's CPU with the whole host held, RX 7600 lane, frame CPU ms, two interleaved rounds each, sclk 2276 MHz: WebGPU wood 5.24 to 4.73, start 6.64 to 6.19; GL wood 4.79 to 4.40, start 6.43 to 6.21. BAR780, Chromium at auto clocks, sclk median 2422 / 2498 MHz: WebGPU wood 7.59 to 6.88, start 9.16 to 8.50; GL wood 6.81 to 5.74, start 8.70 to 8.10. Pictures byte for byte through romdev with a moving camera against v0.121.0: Ember's wood and start on WebGPU, its wood on GL (its start on GL differs between runs of v0.121.0 itself, 1 to 14 pixels by at most 5/255 near the top of the first 100 frames, and the changes fall in the same set of outcomes), and 28 engine samples on GL and WebGPU, each switch below's reference too):
  - **TerrainScatter3D poses its cells while the terrain's followers update** (`src/terrain/scatter.c`, `src/terrain/terrain_render.c`): the cells to pose go to the job pool and the main thread moves the objects kept on the drawn ground (`cw_terrain_follow`) meanwhile, then finishes the pose (spheres, rows to upload, stats); it used to pose with the main thread waiting, then move the followers. The followers now update after the terrain's patches and the scatter's new cells are set up (neither reads what the other writes). `CW_TEST_SCATTER_POSE_WAIT=1` poses and waits where it starts, as before (a reference); `=2` never uploads the posed rows (a control that must draw other pictures).
  - **An animation mixer samples each track from the key it found last** (`src/anim/anim.c` `cw__track_sample_hint`, `src/anim/blend.c`): the key is checked against the time (or the next one, as time moves on), else searched as before, so the answer is the search's. `CW_TEST_TRACK_HINT=0` searches every sample (a reference); `=2` takes the key unchecked (a control). Unit test anim/track_hint.
  - **`cw_morph_set` and `cw_morph_get` read a kept list of the subtree's meshes** (`src/render/morph.c`): a face set each frame, morph by morph, walked its figure's whole skeleton for every call; the list, in walk order, is made again when the graph changes (`t3_graph_version`), on the main thread only. `CW_TEST_MORPH_WALK=1` walks every call (a reference); `=2` sets the first mesh alone (a control).
  - three.c v0.187.67: a skeleton's bone matrices are computed again only for the bones that moved (see its CHANGELOG: a bone's `matrix_world` written directly, or `bone_inverses` changed in place, is seen when that bone's own world matrix is next recomputed).
- three.c v0.187.67 (from v0.187.66).

## v0.121.0 (2026-12-09)

### Added

- **GL's screen-space reflections read less memory, the same pictures** (`src/gi/ssr.c`, `src/gi/gi_mrt.c`): GL gets WebGPU's nearest-depth grid (an R32F target holding each 4 x 4 pixels' nearest view z of the window depth, four march steps' texels read together; a march step in front of its block's nearest depth reads no depth) and reads the G-buffer straight from the scene pass's resolved RGBA16F attachment (no half-size copy). GL render targets gain R32F (nearest filtered). Gate ssr-trace-exact now runs on GL as on WebGPU (controls `CW_TEST_SSR_NEAR=2`, the grid of the farthest depth, and `CW_TEST_GI_MRT_DIRECT=2`, the attachments the wrong way round, must differ; `CW_TEST_SSR_NEAR=0` / `CW_TEST_GI_MRT_DIRECT=0` are the references) and discounts the pixels where two runs of the reference disagree (samples/gi_room: 2 pixels by 1/255 on radeonsi).
- **`cw_node3d_object_touched`** (`include/cartwheel/scene.h`): something other than a Node3D wrote its object's position, rotation, scale, `visible` or `layers`; the node writes them again before the next frame renders. See the change below.

### Changed

- **Less main-thread work a frame, the same pictures** (Ember Throne in the web player, bazzite's CPU with the whole host held, frame CPU / wall in ms: WebGPU start 7.78 / 8.43 to 7.51 / 8.25, wood 6.50 / 7.23 to 5.89 / 6.63; GL start 8.96 / 9.47 to 7.41 / 7.94, wood 7.76 / 8.18 to 5.94 / 6.66. Pictures byte for byte through romdev with a moving camera: Ember's wood and start on WebGPU, its wood on GL (its start on GL differs between two runs of the same cart), and 28 engine samples on GL and WebGPU against v0.120.0, each switch below's reference too):
  - **A Node3D writes its object only when what it would write changed** (`src/scene/nodes.c`): each node keeps what it last wrote into its three.c object (position and rotation, interpolated where it interpolates, scale, `visible`, layers) and compares against that copy, so the node's public fields written straight (`cw_node3d` is a public struct) are seen as before, with no flag to set. A node still writes every frame when it is on layers of its own or under a node that is (those reach over its subtree each frame), after it moves to another parent, and after `cw_node3d_set_object`. A frame used to write every Node3D's object (Ember Throne: about 1,300 a frame, 95% of them unchanged). The object's position, rotation, scale, `visible` and `layers` are the node's: code that changes them on the object for a moment (a probe capture hook, a pass of its own) puts them back after, as the engine's own passes do, or calls `cw_node3d_object_touched`. `CW_TEST_NODE3D_WRITE=0` writes every node every frame, as before (a reference); `=2` also checks that each object left alone still holds what its node wrote (debug field `render.node3d_stale` counts those that do not, and the first is named in the log; Ember Throne: none); `=3` writes once and never again (a control that must draw other pictures). Debug fields `render.node3d_writes` and `render.node3d_kept`.
  - **The tree's phases run from a kept list of calls** (`src/scene/node.c`): the fixed update, the update and the pre-render each walked every node of the tree, built its type chain and, for the first two, checked its pause mode up through its ancestors, every frame; they now call the callbacks of the nodes that have them, in the same order, from a list made again only when the tree's order, a node type's callbacks (a reload), a node's processing or pause mode, or the tree's pause changes. A call that changes one of those, or queues a node for freeing, has the rest of the phase walked as before. `CW_TEST_PHASE_LIST=0` walks, as before (a reference). Unit test scene/phase_calls.
  - **GL: the sky's sun disk and the depth prepass no longer ask GL for state each frame** (`src/render/sky.c`, `src/render/pipeline_post.c`): the sun disk asked for the viewport, the scissor test and the scissor box (three `glGetIntegerv`), and the prepass checked its depth framebuffer's completeness (`glCheckFramebufferStatus`) after attaching the scene's depth again; in a browser each such answer waits until the GPU process has caught up (Ember Throne on a Radeon 780M's CPU: about 1.6 ms and 0.6 ms of the main thread a frame). The pipeline starts each pass on its target's whole viewport with the scissor off, so the sun disk takes them from there; the prepass attaches and checks again only when the scene's depth is another one or a target's storage was made or deleted since. `CW_TEST_SUN_GL_QUERY=1` and `CW_TEST_PREPASS_FBO_EVERY=1` ask every frame, as before (references); `CW_TEST_SUN_GL_QUERY=2` (half the viewport) and `CW_TEST_PREPASS_FBO_EVERY=2` (never attached again) are controls that must draw other pictures.
  - **The 2D canvas pass walks from the 2D nodes** (`src/scene/canvas.c`): it walked the whole tree every frame for CanvasLayer, Node2D and CanvasSettings nodes, a 3D game's thousands of Node3Ds included; it now starts from the topmost of those, kept while the tree's structure stands. `CW_TEST_CANVAS_WALK_ALL=1` walks from the root, as before (a reference); `=2` from no node (a control).
  - three.c v0.187.66: the scene update checks a parent's world matrix for the identity only when a child recomputes its own; the renderer's scissor box is set again when its test is turned on after `T3_FORGET_SCISSOR`.
- three.c v0.187.66 (from v0.187.65).

## v0.120.0 (2026-12-09)

### Added

- **cw_render3d_set_world_static takes any Node3D in a tree, as many as the game likes** (`src/scene/render3d.c`): before, only top nodes (no Node3D above them), at most eight a tree. Now a still building, rock or tree inside a world whose other children move can be left out of the engine's once-a-view world update; the nodes between it and the scene are updated each by itself and the rest of the scene as before. Ember Throne's eight slots went to its figures, so the 5,900 objects of its world were walked every view (about 0.5 ms a frame of its main thread on a Radeon 780M's CPU). Gate world-static runs gi_room a second way, eleven nodes inside the room static (the moving gold ball among them): the whole-scene update's picture byte for byte, `render.world_static_skipped` 11, and its control (moved nodes not updating their matrices, `CW_TEST_WORLD_STATIC_NODES=0`) must differ. Rendering guide, render3d.h.

### Changed

- **Less main-thread work a frame, the same pictures** (Ember Throne in the web player on WebGPU, bazzite's CPU with the host held, interleaved: wood frame CPU 8.05 / 7.69 to 6.23 / 6.38 ms, start 9.24 / 9.15 to 8.18 / 7.65; wall wood 8.72 / 8.36 to 6.83 / 6.99, p95 10.00 / 9.73 to 8.00 / 8.12; Ember's areas through romdev with a moving camera byte for byte on WebGPU (wood, start, meadow, thorn, spire) and GL against v0.118.0):
  - three.c v0.187.65: a skeleton's bone matrices are kept across the renders of a frame while no world matrix changed (each render recomputed every bone: the depth passes, the prepass, the colour and transparent passes); the flattened scene's walks skip subtrees of bones, empty groups and cameras; a scattered model's parts share one instance record, and a record made again writes only its changed rows where it sits.
  - A TerrainScatter3D cell posed again marks only the rows whose matrix or colour changed (`src/terrain/scatter.c`): one whose pose came out the same uploads nothing, and a few changed rows upload those (every drawn row went up at each pose, the camera moving every frame; with three.c's records written by their rows, Ember's queue writes fell by most of a millisecond a frame on the 780M's CPU). `CW_TEST_SCATTER_ROWS=0` marks every drawn row, as before (a reference).
  - The velocity pass finds the meshes that moved through a list of the scene kept while its graph is (`t3_graph_version`), without the subtrees that hold nothing it draws (a figure's bones), in place of a walk of every object a frame (`src/render/velocity.c`; `CW_TEST_VELOCITY_WALK=1` walks, as before).
  - `cw_gltf_instance_auto_lod` brings the instance's world matrices up to date by the scene update's rule (an object recomputed only when its transform or its parent's world changed) instead of multiplying every object of it, a figure's bones included, each call (`CW_TEST_LOD_WORLD_FORCED=1`: as before).
  - A Node3D whose rotation did not change leaves its object's quaternion and euler angles as they are (the angles cost a matrix and three inverse trig calls a node a frame).
- three.c v0.187.65 (from v0.187.64).

## v0.119.0 (2026-12-09)

### Added

- **The view's culling tests on the job pool while the shadow maps draw** (the `cull_ahead` pass, three.c v0.187.64's `t3_renderer_cull_ahead`): with an occlusion depth applied (WebGPU's `occlusion_cull`), a worker walks the flattened scene as the scene render will and the pool tests what it reaches (each mesh's sphere against the frustum and the occlusion depth, the blocks of instances an InstancedMesh draws in runs against the depth) while the main thread draws the cascades; the scene render reads each answer in place of its test, only for the very sphere values and world version tested. The same objects and instances drawn: Slop New York's route frames 300 to 4150 byte for byte on WebGPU and GL. A render that comes first stops the run and waits at most 50 us for it; a run whose thread is preempted is left to end on its own (read by nothing) and joined before the post chain (`cull_ahead_end`); after 4 such runs in a row none starts for 120 frames. Slop New York, Steam Machine RX 7600 at automatic clocks, the browser route: WebGPU main thread 4.44 / 4.51 / 4.44 to 4.17 / 4.15 / 4.17 ms on all its CPUs; with the browser held to 4 CPUs (GPU at 2370 MHz), three runs each: WebGPU 4.51 / 5.09 / 5.05 to 4.85 / 4.92 / 4.86 ms (p95 5.66 / 6.58 / 6.42 to 6.20 / 6.29 / 6.24, p99 6.29 / 7.69 / 7.53 to 7.23 / 7.24 / 7.20), with the crowd rigs below as well 4.95 / 4.78 / 4.86; GL with both 5.22 / 5.30 / 5.29 to 5.07 / 5.06 / 5.04 (p95 6.50 / 6.59 / 6.58 to 6.34 / 6.33 / 6.36). The GPU time is unchanged. `CW_TEST_CULL_AHEAD=0` turns it off, `=2` also without an occlusion depth, `CW_TEST_CULL_AHEAD_WAIT=1` waits for every run; debug fields `render.cull_ahead.*`. Gate `cull-ahead` (vis_city on native WebGPU, every frame byte for byte with the run waited for and racing the shadow maps; control `T3_TEST_CULL_AHEAD_WRONG=1` must break the bound).
- **`cw_parallel_each(count, min_batch, each, ctx)`** (`cartwheel/jobs.h`): a loop of independent items on the job pool, each item once on any thread, its result the serial loop's to the bit at any thread count (file-scope scratch made `_Thread_local`). `CW_TEST_JOBS_SERIAL=1` runs them in order on the caller. Slop New York's crowd updates its pedestrians' rigs with it after the loop that decides their walk, the same rigs and pictures to the bit. unit_core case `parallel_each`.

### Changed

- **The clustered lights' froxel grid is taken by the first lit draw** instead of at the end of the lights pass: the main thread goes on to the scene's lists while the binning's last slices finish on the pool (`CW_TEST_LIGHTS_JOIN_NOW=1`: at the pass's end, as before).
- three.c v0.187.64 (from v0.187.63): the culling tests made ahead (v0.187.61), their timing built without POSIX clocks (v0.187.62), the bounded wait for a preempted run (v0.187.64). three.c's CI now builds and runs its WebGPU tests (lavapipe).

## v0.118.1 (2026-12-09)

### Fixed

- **Terrain layers stay RGBA8 on a software rasteriser** (`cw__gpu_software`, `src/resource/texture.c`): a CPU WebGPU adapter (lavapipe, SwiftShader) or a software GL renderer (llvmpipe, softpipe, swrast) samples BC7 by decoding blocks on every fetch, far slower than reading RGBA8, and v0.118.0 drew its BC7 arrays there too (a terrain scene's frames timed out on Mesa's software renderers). BC7 is now drawn only where the device samples it in hardware. New debug field `terrain.bc7_device` (1 BC7 in hardware, 2 BC7 on a software rasteriser, 0 none); `CW_TEST_TERRAIN_BC_SOFTWARE=1` takes the device as a software one. Gate `terrain-bc7` covers both sides: on a GPU the BC7 arrays are drawn, and taken as software the picture is the RGBA8 one byte for byte; on a software device (`CW_TEST_GPU=software`) the RGBA8 picture byte for byte.

## v0.118.0 (2026-12-08)

### Added

- **Terrain layers drawn block-compressed where the device samples BC7** (`src/terrain/layer_bc.h`, `tools/cwpack/layer_enc.cpp`, three.c v0.187.63's CompressedArrayTexture): cwpack writes each layer image a scene names (Terrain3D `layer<N>_albedo` / `layer<N>_normal`) also as `<image>.cwlayer`, its mip chain in BC7 (Basis Universal's bc7e, its slow preset), each level made with the GPU mip pass's own rounding, so only the compression differs from the RGBA8 arrays. The terrain draws its BC7 arrays where the device samples BC7 (WebGPU texture-compression-bc: a cart's host device carries it where the adapter has it since wasmcart 0.45.0, and native WebGPU now requests it; GL's BPTC, proven by a draw) and draws the RGBA8 arrays everywhere else, from the same packed images. Ember Throne on a Radeon 780M at a fixed 2600 MHz: start, meadow and wood about 0.8 to 1.0 ms a frame faster natively (the layer reads are bandwidth bound there); against the RGBA8 arrays PSNR 46.5 to 58.1 dB. Debug field `terrain.bc7`; `CW_TEST_TERRAIN_BC=0` draws RGBA8 (the reference), `CW_TEST_TERRAIN_BC_SWAP=1` swaps the two BC7 arrays (a control). Sample `terrain_bc7`, gate `terrain-bc7` (GL and WebGPU: the BC7 arrays drawn, within PSNR 40 dB of RGBA8; the swapped control must fall under it). Terrain guide.
- wasmcart 0.45.0 (from 0.44.0): its header declares `glCompressedTexImage3D` and `glGetStringi`; its hosts' WebGPU device carries texture-compression-bc, -bc-sliced-3d, -etc2 and -astc where the adapter has them; its GL_EXTENSIONS lists a compressed format only where WebGL has it.

## v0.117.10 (2026-12-08)

### Changed

- **Alpha-tested cards over the depth prepass are drawn with their depth tested EQUAL** (three.c v0.187.60, from v0.187.59): a foliage card the prepass drew with its own colour program keeps exactly the fragments the prepass kept, and its cut-out parts fail the depth test before the fragment program runs, where they were shaded and discarded. The same picture byte for byte. Ember Throne on a Radeon 780M at a fixed 2600 MHz, WebGPU GPU frame mean / p95: wood 9.79 / 10.38 to 9.12 / 9.66 ms, spire 8.99 / 9.85 to 8.68 / 9.34, start 8.86 / 9.40 to 8.68 / 9.16, meadow 8.96 / 9.42 to 8.71 / 9.24. Debug field `render.prepass_equal` (the scene render's draws tested EQUAL); `T3_TEST_PREPASS_EQUAL=0` draws as before. Gate `prepass-equal` (samples/foliage_field's alpha-tested leaf cards over the prepass, single sampled and with 4x MSAA, GL and WebGPU: byte for byte; control `T3_TEST_PREPASS_EQUAL=2` must fail).
- three.c v0.187.60 also fixes its own test `test_prepass_enclosing_gl`, whose rug check failed on real GPUs (the feature was right).

## v0.117.9 (2026-12-08)

### Changed

Every change below draws the same pictures, byte for byte.

- **Clustered lights find their records with a mask and a shift** (`src/render/froxel.c`, `cluster_part`): the records and items textures are always 1024 texels a row, so a program finds a froxel's record and a light's item with a mask and a shift instead of an integer division and remainder by a width it is not told (on AMD's GPUs some 35 instructions each, their multiplies at a quarter rate: once a fragment, and once a light of the loop).
- **A scene with no shadowed clustered light draws with the shadowless cluster variant, `clusterns`**: the same light loop without the shadow lookup it never takes, so fewer registers a program (Slop New York's road 96 to 80, a plain standard material 72 to 64 on RADV). Materials switch to and from `cluster` as a shadowed clustered light comes and goes, as `clusteries` does, and the variant closure (`tools/lib/program-closure.mjs`) pairs every clustered state with its `clusterns` twin. Every program table is regenerated: a game's own tables need regenerating too (`node tools/programs.mjs --all-tables`, or its survey). Regeneration adds every clustered state's twin (`cluster` and `clusterns`) even in a table with the variant closure off (`# twins: off` leaves them out) and fails a table that ends without them; gate `programs-twins` checks the checked-in tables (no GPU; control: a lone `cluster` state is reported). `clusterns` programs are not given the shadow atlas they do not read.
- **TAA reads its taps as texel loads** (`src/render/pipeline_post.c`): the pixel's own colour, its 3x3 neighbourhood, the nearest depth of the 3x3 and the velocity there, at texel centres. Ember Throne natively on a Radeon 780M at 1920 x 1080 High: the GL TAA pass 1.105 to 0.982 ms in the wood, 1.015 to 0.932 at the start. Gate `taa-taps` (control: the loads a pixel off).
- **WebGPU draws the sun disk in the pipeline's open render pass** (`src/render/sky.c`) instead of a render pass of its own. Gate `sky-sun-pass` (control: no disk).
- **WebGPU uploads the previous poses of moved meshes in one texture a frame, as GL does** (`src/render/velocity.c`): the velocity pass's moved meshes read one atlas instead of a texture each (87 uploads a frame in Ember Throne's wood). Gate `velocity-objects` on WebGPU (control: the atlas read a texel off).

## v0.117.8 (2026-12-08)

### Fixed

- **Occlusion queries answer with the same latency on GL and WebGPU** (`src/visibility/visibility.c`, VisibilityManager `occlusion_latency`, default 2): a frame uses the answers of the queries made exactly that many frames before it on both backends, and an answer not back by then counts as visible (in play nothing waits). Before, an answer was used whenever it came back and a mesh waiting for one was not queried again, so the culled set followed the GPU's timing: GL's answers (read with a wait) and WebGPU's (back when the GPU got to them) culled different meshes, and `vis-city-check` split on Mesa's software renderers (city.visible 757 against 756). With `occlusion_wait` the answers due are waited for, natively, on both. The gate now also compares `city.cull_hash`, every frame's counts folded together; its control `CW_TEST_VIS_LATENCY_SPLIT=1` (GL at one frame, WebGPU at two) must fail it. The `fx-gpu` gate's VisibilityManager waits for its answers (`occlusion_wait`), so its hidden meshes are the same on every host (lavapipe brought its WebGPU answers back three frames late).
- **WebGPU occlusion queries never lose their answers** (`src/visibility/visibility.c`): the query sets hold a query for every record the manager culls, split into sets of 4096 (WebGPU's limit), one render pass each. Before, the set grew to the frame's query count, and growing it dropped the answers still on their way back (those meshes counted as visible), so WebGPU culled fewer meshes than GL on the frames after; a set over 4096 queries would fail validation and cull nothing.
- **GL occlusion queries are exact** (`GL_ANY_SAMPLES_PASSED`, the answer WebGPU's give), not conservative: the conservative query lets a driver answer "passed" for a box none of whose samples pass.
- **GL occlusion queries on Mesa's llvmpipe flush the opaque draws first** (`glFlush` before the query boxes, nothing waits): llvmpipe could answer "a sample passed" for a box with no fragment passing when its query was binned with the frame's opaque draws (on `vis-city-check` one box at tick 654: the same box drawn there with colour writes no pixel, and the same query after a flush passes nothing). With both fixes GL and WebGPU give the same answer to every query of the `vis-city-check` walk. Control: `CW_TEST_VIS_NO_QUERY_FLUSH=1` must fail the gate.
- **A software rasterizer's fault on tiny WebGPU mip levels worked around** (three.c v0.187.59, from v0.187.58): mip levels under 8 texels on a side are drawn into a scratch target and copied into place, the same bytes. Mesa's lavapipe drawing straight into such a level corrupted memory: a lit scene came out +Inf about one CI run in a hundred (the highlight-compression flake). Pictures identical.
- **The KEMAR head-related impulse responses never fail a release's SDK job**: CI's build job saves its dependency cache on main (each tag's run had a cache of its own and missed it), and `scripts/fetch-deps.sh` retries an archive's site, then takes the sha256-pinned copy from this repository's deps-mirror release (`CW_DEPS_MIRROR`; `CW_DEPS_NO_ORIGIN=1` tests the mirror).
- **The web player keeps GL at most 3 frames ahead of the GPU, as WebGPU** (`tools/cwexport/templates/web/player.js`): a fence after each frame, and the next frame waits (yielding to the event loop) for the fence three frames back. WebGL had no limit, so a run without the display's pacing ran ahead until the browser's command queue was full and then waited for all of it at once: Slop New York on a Radeon 780M had a frame of 70 to 115 ms every 15 frames or so (p99 96 ms against WebGPU's 16). With the limit its p99 is 32 ms, its worst frame 41 ms from 115, and the frame callback 8.7 ms from 13.2 (the GPU holds the frame there, so the mean frame stays about the same). Gate `web-gl-pace` (CI): the player's pacing code against a fake WebGL2 context whose GPU is slower than the page stays within 3 frames; its control, the limit off, runs 44 ahead.

### Changed

- three.c v0.187.58 (from v0.187.56): GLES makes fewer GL calls a draw. A texture every program reads from one source (a shadow map, the DFG table, the engine's cluster and cascade textures) has one texture unit for every program, and a uniform block whose bytes another program holds this render (the camera, lights and fog, the engine's lighting values) is read from that program's buffer, so a program change binds neither again. Slop New York's browser route on GL: 7,583 WebGL calls a frame to 4,597, the same pictures.

## v0.117.6 (2026-12-08)

### Changed

- **The meshes around the camera are drawn depth-only first** (`src/render/pipeline_post.c`): the scene render's inline depth prepass also takes the plain opaque meshes of at most 2,048 triangles whose bounding sphere holds the camera (a sky box, a sea or ground plane under a level, a room around the view; three.c `t3_renderer_set_prepass_enclosing`). The opaque queue sorts a mesh by its sphere's centre, and such a mesh has no front or back as a whole, so it often sorted near the front and shaded every pixel the meshes in front of it then covered. Its depth is now laid first and those pixels fail the depth test before they are shaded; the colour draws keep their order, so the pictures are the same. Slop New York (a harbour plane under the city): on a Radeon 780M the scene pass at the street 8.57 to 7.30 ms on GL and 7.55 to 6.66 on WebGPU, the browser route's WebGPU GPU time 11.56 to 11.29 ms; on an RX 7600 the GL scene pass 3.88 to 3.26 ms. Up to 2,048 triangles: larger limits took island-wide chunks whose vertex work saved little. `pipeline_test prepass_enclosing <n>` or `CW_TEST_PREPASS_ENCLOSING=<n>` sets the limit (0: off). Rendering guide.
- three.c v0.187.56 (from v0.187.55).

## v0.117.5 (2026-12-08)

### Fixed

- **`cw_gpu_read_rt` reads a target as it is at the call on WebGPU** (`src/platform/gpu_read.c`): the copy was submitted ahead of the pipeline's pending passes, so a read right after a pass that drew into the target got what the last submit left there, a frame old. The pending passes are now submitted first. Sample `gpu_read_now`, gate `gpu-read-now` (control `CW_TEST_READ_RT_NO_FLUSH=1`).
- **`cw_gpu_read_rt` returns RGBA8 for a float target on both APIs**: each channel clamped to 0..1, times 255 and rounded to nearest even, a one-channel target with green and blue 0 and alpha 255, the same bytes on GL and WebGPU. Before, WebGPU copied the first 4 bytes of each texel (raw half floats) and GL asked a float target for RGBA8 bytes it does not give. Gate `gpu-read-now` (control `CW_TEST_READ_RT_RAW=1`).
- `prompts-device-keys` passes on Chromium again: the gate keeps the engine's touch controls in the cart (`CW_TEST_TOUCH_CONTROLS=1`, as `prompts-glyphs` does).

### Changed

- **CI keeps a failed gate's evidence** (`tests/ci.mjs`, on main since v0.117.4's tag): its whole output and every file it wrote under `out/` while it ran go to `out/ci-failed/<gate>` (up to `CW_CI_EVIDENCE_MAX_MB`, 300 by default), and a failed job uploads them as its `ci-failed-<share>` artifact, so a failure that a rerun does not show again still leaves its pictures and logs. Gate `ci-evidence` (control `CW_CI_EVIDENCE=0`); testing guide.

## v0.117.4 (2026-12-07)

### Fixed

- **Release carts compute what dev carts and native builds compute** (`cmake/flags.cmake`). Cart code is compiled with `-fno-vectorize` because wasi-sdk's clang 22 loop vectorizer miscompiles some loops under `-msimd128` (`tests/repro/wasm-loop-vectorize.c`: a three-trip `fmaxf` loop loses an iteration). A release cart links with ThinLTO, which runs the optimization pipeline again at the link, and the compile flag does not reach that step. So loop vectorization was back on in every release cart (and in a game's release build against the SDK), and a release cart could compute different results from its dev cart and from native. Dev carts, which link without ThinLTO, were not affected. Seen in a skate game's procedural textures: their hash was 317137375 in every release cart and 534662009 in its dev cart and natively, 61 pixels apart at one frame. The ThinLTO link now turns the loop vectorizer off as well (`-Wl,-mllvm,-vectorize-loops=false`), and the release cart's hash is 534662009. A release cart's picture or simulation changes where the miscompile reached it. The ThinLTO cache directory is now `lto-cache-novec`: the cache leaves `-mllvm` options out of its keys, so an old cache would hand back the miscompiled code (CI's cache key moves with it). Gate `cart-lto-vectorize`: the repro built through the real `flags.cmake` and `cart.cmake`, linked with ThinLTO and then through wasm-opt, prints the native answer; its control (`flags.cmake` without the link option) prints 0.
- `tests/env-romdev.mjs`'s control could no longer fail: run-cart sends `--env` with the load, before the game reads anything. The control now sends unit_core's `CW_TEST_EARLY_READ` as an env request after the first frame, which the cart must refuse.

### Changed

- **`cw_test_env` keeps each name's answer until an env request changes the environment** (`src/core/env.c`), so a test switch read for every node or draw costs a table lookup instead of a getenv. Ember Throne read about 200 switches a frame: `CW_TEST_VELOCITY_SCALE_ONLY` 125 times (once for each scale-only instanced mesh in the velocity pass), the foliage, scatter, prompt, fog, shadow-hold, prepass, occlusion and cascade switches the rest. A switch set later by an env request is still seen at its next read. A `setenv` outside the request is not seen once the name has been read (`cartwheel/debug.h`). `unit-core` checks both.
- wasmcart v0.44.0 (from v0.43.0): a render bundle encoder's WebGPU calls skip the host's general import path, and a call given a released object names itself.

## v0.117.3 (2026-12-07)

### Fixed

- **One render drawn twice draws one picture** (three.c v0.187.55): a render kept the instance runs it found for an InstancedMesh under a key two stamps shared, so after a camera move the first render of a scene with a shadow map and InstancedMeshes could draw some instances with the runs the render before found for another view, and the next identical render drew them right. Each render's runs now have a key of their own, and a shadow pass no longer leaves them standing. Slop New York's route frames 300 to 4150 every 150 are the same to the bit on WebGPU and GL.

## v0.117.2 (2026-12-07)

### Changed

- **Lit pixels skip lights that add nothing** (`src/render/extensions/cluster_part.mjs`, `csm_part.mjs`): a clustered light inside its range but outside its spot cone, or at or below the surface for a lighting model that scales every direct term by saturate(N.L) (r187's physical model without clearcoat, Lambert and Phong, the plain model of Very Low), no longer filters its shadow or runs its BRDF; the cascaded sun skips its cascades' filters and its BRDF where it is black or at or below the surface. Those terms were multiplied by 0, so the pictures are the same to the bit (Slop New York's route frames 300 to 4050 every 150 on WebGPU and GL). Toon, clearcoat and skinshade materials, whose light reaches past N.L, keep every light. Slop New York on a Radeon 780M at automatic clocks (sclk 2600 MHz): WebGPU GPU 12.04 / 12.06 to 11.88 / 11.95 ms, scene pass 7.85 to 7.70, GL frame 15.33 to 15.00; on the Steam Machine's RX 7600: GPU 4.83 / 4.85 to 4.71 / 4.73, frame 5.39 / 5.41 to 5.31 / 5.32, GL frame 5.76 to 5.59. Ember Throne on the 780M at 938 MHz: WebGPU 15.66 to 15.55 ms where play starts, GL 17.31 to 17.08. Gate `light-skip`. Every program table regenerated.
- **The clustered lights' binning keeps one depth slice per thread in scratch** (`src/render/froxel.c`): each thread bins a slice into its own scratch (one slice's cells) and writes that slice's lists, and the slices are joined in order; before, the scratch held the whole grid's lists (22 MB at 1080p and 84 slices), which the workers wrote while the main thread walked the scene. The same lists to the bit at every worker count. Slop New York on the Steam Machine (WebGPU): main thread 4.84 to 4.73 ms at 28 slices, 5.18 to 4.90 at 84. `unit-froxel` bounds the binning's memory (the old scratch fails it) and times 24, 28 and 84 slices.

## v0.117.1 (2026-12-07)

### Changed

- **Fewer WebGPU bind group changes a frame** (three.c v0.187.54): programs whose frame group is a uniform block alone share one bind group, and frame blocks with the same bytes are streamed once, so a program change leaves the frame group bound; a render's item signatures are taken once for its depth prepass and colour pass. Slop New York: setBindGroup 1,387 to 1,071 calls a frame; main thread on the Steam Machine's RX 7600 (automatic clocks, interleaved) 4.70 / 4.69 to 4.58 / 4.64 ms; route frames 300 to 4150 byte for byte on WebGPU and GL.
- The SDK workflow keeps the KEMAR measurements between runs (actions/cache keyed on the archive's hash in `scripts/deps.lock`): an outside site's timeout (sound.media.mit.edu) failed v0.116.1's cart SDK job once.

## v0.117.0 (2026-12-07)

### Changed

- **The near terrain's splat costs less a pixel** (`src/terrain/extensions/terrain_shading.mjs`): a layer's top-down albedo and normal read the same stochastic cells, now made once for both (the cells, their two offset hashes and the share) instead of once for each read; a cell whose share is 0 is not read (its read times 0 added nothing: across the floor's band round each cell's middle, a quarter of the ground, one read in place of two); the macro colour (its texture read, sRGB decode and eight noise hashes) is made only past the far fade's start, where it shows; and the macro normal is read once at the top of the splat and kept, where it was read again outside the branch that first needed it. The same picture within rounding: Ember Throne's frames over a moving camera (frames 300, 600 and 900, where play starts and in the wood, GL and WebGPU) differ on at most 0.004% of pixels by at most 3 levels in 255 (the control, the minimum-quality splat, differs on 53% by more than 2). The terrain's colour draw on an RX 7600 (GL, per-draw timers) 1.55 to 1.42 ms where play starts and 0.86 to 0.76 ms in the wood; on a Radeon 780M at 2600 MHz (GL, the first two of the changes) 2.75 to 2.44 and 1.34 to 1.23 ms, WebGPU scene pass 4.45 to 4.38 and 4.52 to 4.36 ms. Programs folded into a loop over the two layers or the two side projections were tried and dropped: a smaller program, but 128 registers in place of 96 and slower.
- **A GL depth prepass skips the lighting of its alpha-tested and skinned draws** (three.c v0.187.53): such a draw keeps its colour program, now built with its colour reduced to its alpha, so the driver drops the lighting it ran with colour writes off; the same depth to the bit. Ember Throne on a Radeon 780M at 2600 MHz (GL, per-draw timers): the prepass 1.22 to 0.99 ms where play starts and 2.13 to 1.61 ms in the wood; on an RX 7600 the GL frame 4.63 to 4.38 and 3.99 to 3.84 ms. Debug field `render.prepass_alpha` counts those draws.
- The program tables of cw_samples, terrain_demo, terrain_detail, open_world, foliage_field and scatter_layers regenerated for the terrain programs.

## v0.116.1 (2026-12-07)

### Fixed

- **The cart-wgpu SDK carries wasmcart's `src/wgpu/fast-imports.js`** (`tools/sdk-pack.mjs`, which now packs the host and every module it imports, followed as the web export follows them): v0.116.0's SDK packed the WebGPU host's files by a fixed list that wasmcart v0.43.0's new module was not on, so a game's cart built against it failed at the import check (`check-imports --wgpu`: "Cannot find module ... src/wgpu/fast-imports.js"). The web export follows the host's imports and was not affected.
- **The SDK check builds a dual cart's import check from the packed cart SDK** (`scripts/sdk-link-check.sh cart-wgpu`): it ran only the SDK's wasmcart-pack, which never imports the WebGPU host; it now runs the SDK's `tools/check-imports.mjs` on a dual cart against the SDK's `src/wgpu/host.js`, as every cart build does (v0.116.0's SDK fails it; `CW_TEST_SDK_DROP=<file>` removes a file from the unpacked SDK first, a control that must fail).

## v0.116.0 (2026-12-07)

### Changed

- **SSAO's composite inside the SSR composite** (no TAA, SSR the next pass of the chain, one view): the SSAO pass draws its half-resolution occlusion only, the SSR trace reads the colour as the scene pass drew it and scales the reflection it takes at a hit by the occlusion of the texel under the hit (filtered as the composite filters it there), and the SSR composite takes its pixel's colour times its filtered occlusion plus the reflection. One full-frame read and write of the HDR colour fewer. A pixel nothing reflects in is the composite's byte for byte (WebGPU; native GL within its own run-to-run noise); reflections carry the occlusion of the texel under their hit where before the hit's four filtered texels each carried their own (samples/gi_room's mirror floor: at most 8/255, 0.03% of the picture over 2/255; Slop New York's route: PSNR 66.8 to 73.0 dB, 0.004% of the pixels at most by more than 4/255). `CW_TEST_AO_SSR=0` keeps the composite (2: the control, the occlusion never applied); `CW_TEST_AO_SSR_HIT=0` leaves the occlusion at the hits out (timing).
- **The SSR trace reads less memory on WebGPU, the same picture byte for byte**: a small pass keeps the nearest view depth of each 4 x 4 pixels (R32F, a quarter of the view a side: 0.5 MB at 1080p against the 8 MB depth the march reads), the march reads four steps' grid texels together and skips the full-resolution read at a step whose ray lies in front of its block's nearest depth; with SSGI off the trace reads the G-buffer straight from the scene pass's two attachments at the texels its half-size copy took (roughness and metalness held to the half the copy held), so the copy is not drawn. `CW_TEST_SSR_NEAR=0` (2: control, 3: a step at a time) and `CW_TEST_GI_MRT_DIRECT=0` (2: control) turn them off.
- Slop New York's route at 1920 x 1080 on a Radeon 780M at full clocks (sclk 2600 MHz): WebGPU GPU 12.83 / 12.85 to 12.14 / 12.16 ms a frame, frame 13.63 / 13.67 to 13.02 / 13.02 ms (the trace 1.06 to 0.88 ms with the grid's pass 0.08, the SSAO composite's 0.54 and the G-buffer copy's 0.15 gone, the SSR composite 0.59 to 0.69); GL frame 15.53 to 15.14 ms. On an RX 7600 (32 MB of cache) the GPU time is about the same: the change saves memory traffic.
- Gates `ssao-ssr-fusion` and `ssr-trace-exact` (new, native GL and WebGPU); samples/gi_room takes `GI_SSAO=1` and `GI_AA=0`. Rendering guide.

## v0.115.0 (2026-12-07)

### Changed

- **Less main-thread time a frame in large scenes** (three.c v0.187.52, wasmcart v0.43.0, and the engine's own hooks and lighting). Slop New York in Chromium on the Steam Machine's RX 7600 (automatic clocks, the two carts interleaved in one timing hold): WebGPU main thread 5.24 / 5.28 to 4.69 / 4.73 ms, frame 5.73 / 5.80 to 5.45 / 5.44 ms, its route frames 300 to 4150 byte for byte on WebGPU and GL. Ember Throne on the same GPU: wood 8.29 / 8.18 to 6.78 / 6.78 ms, meadow 9.82 / 9.77 to 8.20 / 8.62, spire 6.40 / 6.43 to 5.43 / 5.62, thorn 6.64 / 6.56 to 6.05 / 6.37, king 4.80 / 4.64 to 4.31 / 4.28.
- **Draw hooks set a program's values once for each key it meets in a render** (`src/render/ext_slots.h` `cw__fill_memo_hit`, three.c's `t3_extension_program`): the foliage, surface (a surface with no texture that moves no vertex), rim light and skin shading parts set a program's values once a render for each material it draws, not once a draw; the gi part sets a draw's two probes only when they are not the two the program got for its last draw in the render, and the probe grid's values once a render (its render hook). The same values reach every draw. `CW_TEST_FILL_MEMO_OFF=1` and `CW_TEST_GI_FILL_EVERY=1` set every value on every draw, as before.
- **Clustered lights are binned on a worker while the cascades draw** (`src/render/lighting.c`, `src/render/froxel.c`): a view's clustered lights are gathered and their froxel binning started before the sun's cascades, and the binning's slices and compaction run on a worker while the main thread draws the casters; the grid is waited for before its textures are made. The same lists and records (`CW_TEST_FROXEL_BIN_INLINE=1` bins on the calling thread, as before).
- **`getenv` in a cart looks its early names up by hash** (`src/core/env.c`): before a test's `env` request arrives the cart records every name read, and each read scanned the whole list with string compares; a frame's reads cost Ember Throne's meadow 0.15 ms.
- The web player's WebGPU host is wasmcart v0.43.0: a render pass's state and draw calls and buffer writes go straight to the glue's object table, without the general import path's per-call wrapper.

## v0.114.0 (2026-12-07)

### Changed

- **GL velocity pass: one upload a frame instead of one per moving mesh**: on GL, the previous bone and instance matrices of every mesh drawn into the velocity target now go into one texture the engine owns. They are written with one `glTexSubImage2D` before the first draw, and each mesh reads its own texels from an offset (`ext.velInfo`: x the texture's width, y the mesh's first texel, z for a skinned mesh the distance to last frame's bones). Before, each mesh had its own texture and its own upload, and Mesa radeonsi makes every texture upload a GPU copy with a wait around it. In Ember Throne's wood (86 meshes moved a frame) the GL velocity pass took 0.37 ms on a Navi 33 GPU (Radeon RX 7600 class) against 0.19 on WebGPU, and 0.18 with the uploads left out. WebGPU keeps its own texture for each mesh, with an offset of 0. The velocity buffer and the picture are the same bit for bit: Ember Throne's wood frames match the cart before the change on GL and WebGPU, and `tests/velocity-objects.mjs` holds the velocity buffer to the legacy path (`CW_TEST_VELOCITY_LEGACY=1`). A new control that must fail, `CW_TEST_VELOCITY_ATLAS_SHIFT=1`, makes each mesh read 4 texels past its own. Rendering guide.
- **Program tables**: the velocity extension (`src/render/extensions/velbuf.mjs`) changed, so every program table's stamp changed with it. The engine's tables are regenerated, and only their stamp lines differ. A project regenerates its tables when it moves to this release (`node tools/programs.mjs --table ...`, as the configure says), and its programs come out unchanged.

## v0.113.0 (2026-12-07)

### Changed

- **SSAO under TAA costs one full-frame pass less**: when TAA is the next pass after SSAO (one view), the SSAO pass draws its half-resolution occlusion only, and the TAA pass filters it at each pixel with the composite's own depth-aware 4x4 filter and darkens what it reads by that factor. The composite pass, a full-frame read and write of the colour and a read of the depth, no longer runs. Ember Throne's wood at 1920 x 1080 on a Radeon 780M at full clocks (sclk 2600 MHz): SSAO and TAA together 2.13 to 1.59 ms on WebGPU (the frame 10.91 to 10.52 ms) and 2.91 to 2.44 ms on GL (13.07 to 12.34 ms). The pixel is darkened exactly as before; the neighbours that bound TAA's history take the pixel's factor, so a thin edge where the occlusion changes moves a little: over Ember Throne's moving camera, a mean difference of 0.56/255, 1.4% of pixels over 8/255, no area that differs and the same frame-to-frame change, on GL and WebGPU alike. Erosion (no SSAO) draws the same frames to the bit. `CW_TEST_AO_TAA=0` keeps the composite. Gate `ssao-taa-fusion` (new, GL and WebGPU: post_stack's full segment against the composite; control `CW_TEST_AO_TAA=2`, the occlusion never applied, must break the bound). Rendering guide## v0.112.0 (2026-12-07)

## v0.112.0 (2026-12-07)

### Changed

- **Less main-thread time in a large scene's frame** (three.c v0.187.51): the scene walk reads only the meshes it draws (an InstancedMesh's culling sphere is checked when the walk first reaches it shown, and the occlusion depth is tested only for the meshes the walk reaches shown and on the camera's layers, so the meshes under hidden groups are not read at all); the cascades after the first test only the casters the first listed and leave one out of view without reading it; instance runs decide every 8 blocks of instances with one sphere first; GL binds an InstancedMesh's program VAO alone and skips the named-attribute lookup while it is kept. The same pictures. Slop New York in Chromium on an RX 7600 at automatic clocks: WebGPU main thread 6.16 / 6.04 to 5.24 / 5.24 ms a frame, frame 6.69 / 6.55 to 5.74 / 5.74 ms; GL main thread median 5.09 / 5.03 to 4.79 / 4.78 ms; its benchmark route's frames 300 to 4150 byte for byte on WebGPU and GL (a control differs).
- **Clustered light binning keeps each depth slice's totals as it counts** (`src/render/froxel.c`): no second pass over every cell of the grid a frame; the same lists, records and stats (unit-froxel, froxel-determinism). CW_LIGHTING_TRACE and CW_FROXEL_TRACE are read once, not each frame.
- Gates instanced-attributes, multimesh, unit-multimesh, foliage, foliage-field, occlusion-cull, shadow-lod, triangle-cull-cart, vis-held-casters, csm-cull, prepass-loaded, unit-froxel, froxel-determinism, lighting-index and warm-culled on GL and WebGPU.

## v0.111.0 (2026-12-07)

### Changed

- **The near terrain's uv rotation blend is a program of its own** (`terrainfxuv`, `terrainfxlowuv` and `terrainfxminuv` surface parts): a terrain drawing the near-ground options' program (macro tint, macro layer, parallax, or the blend) draws the one with the blend only while `uv_blend` is on and neighbouring control texels differ in rotation or scale, and otherwise the options' program without it, which reads every point's nearest texel as the blend does wherever the four texels agree. The same picture from a fragment program half the size: the blend's reads of each layer at up to four rotations held GPU registers even where they never ran. Ember Throne's near ground (macro tint and parallax, one rotation) draws the same frames to the bit on GL and WebGPU, its scene pass 0.2 to 0.46 ms faster a frame on an RX 7600-class GPU at 1080p High (wood, start and meadow). Debug field `cw.terrain.uv` counts the terrains drawing the blend. A table regenerated without the uv parts draws a terrain that needs them with the program without the blend (three.c's cover, said as loudly as a missing state, and the survey adds them).
- **The sky behind a depth prepass is shaded only where it shows** (three.c v0.187.50): the scene pass over the prepass's depth draws the background depth tested, left out wherever the prepass drew a mesh, whose colour draw covers that pixel anyway. The same picture, byte for byte (Ember Throne's wood, start and meadow on GL and WebGPU), about 0.15 ms of a 780M frame at 1080p where a forest hides the sky.
- Gate `terrain-uv-split` (new, local: native and romdev, GL and WebGPU): samples/terrain_detail with macro tint, parallax and side detile draws the fx program without the blend over one rotation (`td.uv` 0) and with it over a rotation per block (`td.uv` 1); the two programs draw the same frame within 1/255 from a play and a grazing camera (control: the rotation per block without the blend, its seams, differs by more); the forced blend program costs more GPU ms than the noise of interleaved rounds (control: the program without it against itself within the noise). Test switch `CW_TEST_TERRAIN_UV_BLEND=1|0` forces the blend program or none. `terrain-fx-cost`'s control forces the blend program with the fx program, the cost it compares against.
- The program tables of terrain_detail (with its uv parts), terrain_demo, open_world, foliage_field, scatter_layers and cw_samples regenerated. Terrain guide, rendering guide, `cartwheel/shading.h` part list.

## v0.110.2 (2026-12-06)

### Fixed

- **Triangle culling in a cart no longer draws wrong triangles** (three.c v0.187.49): its cached bind groups were keyed by buffer handles, and a cart's handles are addresses reused as soon as an object is let go, so a culling scratch buffer that grew could find the old one's bind group; the compute then wrote into the old buffer while the draws read the new one. Erosion's canyon came out in shards on WebGPU through romdev and its frame on a Radeon 780M at fixed clocks went to 15.85 ms against 12.52 with culling off (windows up to 24.8 ms); native runs were never wrong. Each cached bind group now holds a reference to its buffers. Erosion's frames are byte for byte the ones culling off draws again.

### Changed

- **The scene render culls triangles only when it holds enough of them** (three.c v0.187.49): its large meshes (2,048 triangles or more a draw) must hold 524,288 triangles in all before the culling pass runs; below that they draw as before. The pass costs the CPU 0.13 to 0.16 ms a frame of its own, which a canyon of 300,000 triangles does not repay and a city of a million does: Erosion draws as with culling off, Slop New York keeps its gain (RX 7600M XT at fixed clocks GPU 7.29 to 6.89 ms, frame 7.98 to 7.60 ms; Radeon 780M GPU 23.21 to 22.87 ms, frame 24.03 to 23.70 ms). `pipeline_test triangle_cull 2048` culls every render whatever its size, `pipeline_test triangle_cull 0` none. Rendering guide.
- Gate `triangle-cull-cart` (new, WebGPU): samples/procedural_lod as the dual cart through romdev, culling every render with its scratch buffers made again at every run and kept, every frame byte for byte the one culling off draws, with culled draws made; control `T3_TEST_TRICULL_UNHELD=1` (the bind groups hold no reference, as before) must differ.

## v0.110.1 (2026-12-06)

### Fixed

- **Triangle culling keeps its tile spheres when draw ranges change** (three.c v0.187.48): the spheres are made once for a geometry's whole index and kept on it, so a mesh whose level of detail switches between geometries or ranges finds them made; v0.110.0 made them for each draw range in a table that filled and was cleared, making them again on the CPU and in the vertex arena. The same pictures.

## v0.110.0 (2026-12-06)

### Changed

- **WebGPU: triangles that cannot draw a sample are left out before rasterisation** (three.c v0.187.47, `t3_renderer_set_triangle_culling`): a plain mesh of 2,048 triangles or more in the scene render gets a compute pass, before the render's pass, that leaves out its triangles outside a clip plane, facing away under the material's side, or covering no sample of the pass's pattern, each test with a margin for rounding and the rasteriser's snapping; the kept triangles keep their order and indices and the colour pass and the depth prepass draw them indirectly, so the picture is the same to the bit. RDNA3's Vulkan driver (RADV) culls no triangles in its vertex stage where its GL driver does. Slop New York on an RX 7600M XT at fixed clocks in Chromium: WebGPU GPU 7.29 to 6.89 ms a frame, frame 8.06 / 8.01 to 7.63 / 7.62 ms, the route's frames 300 to 4150 byte for byte (control: the faces the pipeline keeps culled, differs on every frame); Erosion's scene pass on a 780M about 8.6 to 4.2 ms, its native frames byte for byte; Ember Throne's native frames byte for byte. Debug fields `render.triangle_cull_draws`, `render.triangle_cull_tested`; `pipeline_test triangle_cull <n>` (0 off, -1 the default) and `pipeline_test triangle_cull_stats` (native: the triangles the last scene render kept of those tested).
- **Occlusion culling's tests read the depth grid's pyramids** (three.c v0.187.47): the same answer as the texel loops every time, at a fraction of the reads. Slop New York's main thread in Chromium 6.86 / 6.78 to 6.32 / 6.27 ms a frame (with the culling above). `pipeline_test instance_runs <0|1|2>`: three.c's instance runs off, on, or the control, for A/B on one cart.

## v0.109.0 (2026-12-06)

### Added

- **Detail gain for the local highlight compression** (`cw_pipeline_set_scene_highlight_detail(p, gain)`, pipeline.h): a grade whose shoulder is nearly flat where the compression leaves a highlight shows the texture inside at a fraction of its contrast (Erosion's filmic curve at the level that leaves its sunlit walls alone has a slope of about 0.1, so a pool of sun's grain, about 1% like the shaded sand's, showed as a flat cream). The gain (1 to 8, default 1: as before) scales the fine texture inside a compressed region, how far a pixel stands from its own 4 x 4 block up to about 0.2 stop (more is an edge or a pebble and is left alone, so nothing is haloed), ramped in with the stops the region lost. Erosion: pivot 3, ratio 0.05, edge 1, saturation 1, detail 6 (warm cream pools with the grain readable at 1:1, its sunlit walls unchanged). Cost on a 780M at 1080p with those settings: the tonemap pass about 0.07 ms more, bloom's first level 0.01 (WebGPU pass timers); the whole frame in a 6-round A/B, WebGPU +0.11 ms (95% 0.08 to 0.14), GL +0.07 ms (0.03 to 0.11). Gate `highlight-compression`: a gain of 3 brings the sample pool's grain up by 1.25 at least with no bright rim (control `HC_DETAIL=1`).

## v0.108.0 (2026-12-06)

### Added

- **Local highlight compression** (`cw_pipeline_set_scene_highlight_compression(p, pivot, ratio, edge_stops, saturation)`, pipeline.h, `CW_HAS_SCENE_HIGHLIGHT_COMPRESSION`): bright regions are brought down into the tone curve's range while the texture inside them keeps its contrast and the colour stays the surface's, so a pool of sun many times white on a sandy floor keeps its grain and its sand colour instead of clipping to white or flattening to cream under a roll-off. Each pixel's brightest channel, in log2 at the curve's input, splits into its neighbourhood's base and the detail above it; over `pivot` the base keeps `ratio` of its stops (soft knee a stop wide), the detail is kept and the channels are scaled alike; a pixel under the knee with no highlight beside it is left as it is. The neighbourhood is the frame's log brightest channel at half size, in the alpha of bloom's first level (or one small `highlight_base` pass without bloom), read by joint bilateral upsampling from five reads with the base held near the pixel's own, so a rim is compressed as its middle; an edge's antialiasing that mixes a little of a highlight into the dark beside it is brought down as the highlight is (no pale outline). `saturation` (0 to 2) raises the compressed colour's ratios to its brightest channel by the stops the region lost, so light that clips whiter than the lit surface (a white sun on sand) does not read as a grey decal; a region just over the pivot keeps its colour. Runs after bloom's composite and before the scene grade and the curve; works with the scene exposure, its 1 x 1 texture and the highlight roll-off (which then runs after the compression). For Erosion: pivot 3, ratio 0.05, edge 1, saturation 2 (its sunlit walls unchanged). Off by default: a pipeline without it draws as before, byte for byte (four samples against v0.106.0's builds, GL and WebGPU). Cost on a 780M at 1080p (Erosion High, its settings): about 0.08 ms a frame on WebGPU and GL (6-round A/B; the tonemap pass 0.07 ms more by pass timers).
- `samples/highlight_compression`: a beam about thirty times white on a sandy floor beside a wall; gate `highlight-compression` (GL and WebGPU: grain kept, no bright rim, the dim floor unchanged, the pool's colour the lit sand's, the exposure texture's picture the same; controls `CW_TEST_HC=skip`, `CW_TEST_HC=noedge`, `CW_TEST_HC=noexp`, `HC_SAT=0`, a pivot under the floor).

## v0.107.1 (2026-12-06)

### Changed

- **WebGPU: InstancedMeshes partly in view draw only their instances in view** (three.c v0.187.45 and v0.187.46, `t3__instance_runs`): blocks of consecutive instances are tested against the view (a shadow cascade's cull box for its map) and, for blocks of 8 or more, against the occlusion culling depth (PostProcess `occlusion_cull`); the instances in view draw as one run (a second only around more than 32,768 hidden triangles), each instance in its place with its own instance index, so the picture is the same to the bit. RDNA3's Vulkan driver (Mesa's RADV) does not cull triangles in the vertex stage as its GL driver does, so on WebGPU every instance out of view cost its whole vertex and primitive work. Slop New York's route on an RX 7600M XT at fixed clocks in Chromium: GPU 7.40 to 7.29 ms a frame, frame 8.09 to 8.03 ms; its route frames 300 to 4150 byte for byte on WebGPU (reference `T3_TEST_INSTANCE_RUNS=0`; the control `=2`, the spheres shrunk, differs on every frame) and GL, Ember Throne and Erosion runs byte for byte. GL draws every instance as before.
- three.c v0.187.46 (was v0.187.44).

## v0.107.0 (2026-12-06)

### Added

- **Shadow maps draw meshes at a level of their own** (VisibilityManager `shadow_lod`, `shadow_lod_texels`, stat `shadow_lod_counts`; three.c v0.187.44 `t3_mesh_set_shadow_geometry`): CAMERA (the default, as before) draws each caster at the level picked for the camera; FULL draws every caster at level 0 in the shadow maps whatever the camera drew, so a game can make its camera LOD coarser (a bigger `lod_error_px`, or `cw_procedural_lod_desc` weights of 0) and keep its shadows; LIGHT picks a caster's level by its error in shadow-map texels where it lies (a single map's, a cascade's at its view depth, an omni or spot map's at its distance) within the map's depth forgiveness (bias over its depth range plus normal_bias). Procedural LOD chunks, mesh resources' LOD chains and SPHERE / CYLINDER primitives; glTF scenes keep the camera's level. Every shadow map takes it: three.c's own, the sun's cascades, the spot and omni atlas and the fog's shadow tiles (`cw__render_shadow_depth` marks its depth renders `shadow_map`; the cascades' and the atlas's caster keys follow the shadow geometry). A held map keeps the levels it was drawn with. LIGHT on a surface that shades itself at a grazing sun covers its small sunlit relief (the rendering guide says when to use which). Erosion with its walls' chunk weights at 0 and FULL under its held sun map: the sun spots of the level-0 picture on its title camera (CAMERA moved them), p95 the same as CAMERA's, 0.2 ms under the weights of 0.5 on an RX 7600 (GL 4.87 to 4.69, WebGPU 4.81 to 4.62 ms) and 0.6 on a 780M (GL 18.4 to 17.8, WebGPU 18.9 to 18.3; WebGPU, 1080p, two rounds each).
- Gate `shadow-lod` (samples/procedural_lod, GL and WebGPU): the sun's map drawn every frame up to tick 150 and held after, the manager's `lod` off from the frame after; with `lod_error_px` 8 and FULL every frame after the hold is the reference's (lod off throughout) byte for byte, also with `cull_held_casters`; LIGHT gives coarser shadow levels. Control: CAMERA must differ. samples/procedural_lod: PL_SHADOW_LOD, PL_SHADOW_TEXELS, PL_HOLD_AT, PL_LOD_OFF, fields pl.slod, pl.lod_seen, pl.slod_seen, pl.slod_coarse_seen.

### Changed

- The VisibilityManager with `lod` off sets a mesh it had left at a coarser level back to level 0 (before, turning `lod` off in play left each mesh at the last level picked).
- three.c v0.187.44 (was v0.187.43).

## v0.106.0 (2026-12-06)

### Added

- **Distance LOD for procedural meshes** (`cw_mesh3d_set_procedural_lod`, `cw_procedural_lod_desc`, `cw_mesh3d_procedural_lod_info`, render3d.h; `src/scene/procedural_lod.c`): a mesh set with `cw_mesh3d_set_procedural` is cut into spatial chunks (8192 triangles each by default), each drawn as a mesh of its own in the source's material, flags, layers and transform (followed every frame). Level 0 of a chunk is the mesh's own triangles there, in their order, with their vertices bit for bit; each coarser level is meshoptimizer's simplification of the one before to a quarter of its triangles, with every vertex on the chunk's open edges locked, so chunks at different levels meet without cracks. A VisibilityManager keeps a record a chunk (frustum, occlusion queries, portals, and the coarsest level whose error is within `lod_error_px` at its distance); three.c and PostProcess `occlusion_cull` test each chunk too. Without a VisibilityManager every chunk draws level 0. Opt in. Measured on Erosion's walls (46 meshes, 1.97M triangles, Ember Slot at 1920x1080, WebGPU, 1200 frames, pinned clocks, both sides in one hold): RX 7600M XT p95 5.73 to 5.17 ms, mean 4.13 to 3.54 (scene pass 2.95 to 2.30); Radeon 780M p95 21.5 to 20.4 ms, mean 14.2 to 13.1 (scene 10.1 to 8.8). Gate `procedural-lod` (samples/procedural_lod, GL and WebGPU): chunks at level 0 draw the plain mesh's frames (at most 8 pixels of a frame differ, where two triangles of different chunks tie exactly in depth), and every silhouette pixel the LOD moves stays within `ceil(lod_error_px) + 1` pixels; control `CW_TEST_PLOD_ERROR_SCALE=0.05` must break the bound.
- **VisibilityManager `cull_held_casters`** (visibility.h; stats `held_casters_culled`, `held_unculled`): while the renderer holds its shadow maps (`t3_renderer_set_shadow_hold`, set by a pass before the visibility pass), the maps hold the whole scene and every shadow light is as it was the frame before (the same lights and map sizes, no cascaded sun), shadow casters are culled as any mesh (frustum without the sweep, occlusion queries, portals). A frame that may draw the maps keeps every caster, whatever `shadow_distance` says, since that map is the one held. If the hold is dropped after the cull, the casters are shown again before the first depth prepass or scene pass (`cw__visibility_hold_check`, src/render/pipeline.c). Opt in. Gate `vis-held-casters` (GL and WebGPU): every frame of a canyon walk with thousands of casters culled is the picture of no VisibilityManager, also with the hold dropped for a frame and the map resized in play; controls `CW_TEST_VIS_HELD_UNSAFE=1` and `CW_TEST_VIS_HELD_KEY=0` must differ.
- `samples/procedural_lod`: a slot canyon of procedural walls under a held sun map, walked by a low camera.

## v0.105.0 (2026-12-05)

### Changed

- **The scene pass leaves the depth to the prepass for what the prepass drew** (three.c v0.187.42, pinned since v0.104.2): after a depth prepass (PostProcess `depth_prepass`, a pass of its own or inside the scene pass with `depth_prepass_layers`), the meshes it drew are drawn with no depth written. Their depth is already the prepass's to the bit, so the picture and the depth are the same byte for byte, and a draw that writes no depth can be depth tested before its fragment program runs even when that program discards: an alpha-tested leaf card behind the nearest leaf is no longer shaded and thrown away. Ember Throne's wood on a Radeon 780M at 1920 x 1080 High: WebGPU 29.0 to 21.5 ms a frame (p95 30.1 to 22.2; the scene pass 18.3 to 10.8 ms), GL 34.4 to 25.3 ms (p95 36.6 to 26.3); the spire WebGPU p95 24.8 to 20.0, GL 30.1 to 23.0; on an RX 7600 the wood WebGPU p95 8.69 to 6.73 ms, GL 9.31 to 7.34. Its frames byte for byte on both backends. Automatic, nothing to turn on; a mesh off the prepass's layers writes its own depth as before. Debug field `render.prepass_loaded` (the scene render's draws that left their depth to the prepass); `T3_TEST_PREPASS_DEPTH_WRITE=1` writes depth from every draw as before. Gate `prepass-loaded` (samples/prepass_layers, its own prepass pass and the prepass inside the scene pass, GL and WebGPU: the picture and the depth buffer on screen, `PL_VIEW=depth`, byte for byte those of every draw writing depth; its control `T3_TEST_PREPASS_LOADED_ALL=1` must change the depth buffer). The rendering guide, "A depth prepass for the big occluders alone".
- **GL: a depth prepass of its own draws with the depth programs** (three.c v0.187.42, pinned since v0.104.2) where they draw the colour programs' depth, as WebGPU's has: before, each mesh drew its colour program with colour writes off.
- Gate `scatter-layers` runs 10 frames and 8 runs a backend (was 60 and 9): its checks pass and its controls fail the same at 8, 16 and 60 frames, and it took about 40 minutes of a CI shard on software rendering.

## v0.104.2 (2026-12-05)

### Changed

- **WebGPU fragment programs hold fewer values across their light loops** (three.c v0.187.43, `t3_gen_sink_statements`): when three.c builds a WebGPU program it moves each statement of the fragment program whose result is only read after a loop or an if to just after it, when the move holds nothing else longer and nothing it passes depends on it. The lighting model's indirect terms, computed before the clustered lights' loop and read only after it, no longer sit in registers through it: on an RX 7600 (RDNA3) Slop New York's clustered-lights road and sidewalk programs go from 96 registers to 80 (10 to 12 waves a SIMD), 387 of its 1,083 fragment programs need fewer. The pictures are the same byte for byte: 26 samples (lit, shadowed, GI, foliage, water, decals) with three.c's pass on and off on native WebGPU, and Slop New York's route frames 300 to 4150 on WebGPU and GL. GL programs keep r187's order. On the route the GPU time moved 7.40 to 7.39 ms (scene pass 5.35 to 5.33 ms): within the run-to-run spread.
- three.c v0.187.43 (was v0.187.41; v0.187.42: the colour draws over a depth prepass write no depth for the meshes the prepass drew).

## v0.104.1 (2026-12-05)

### Fixed

- **WebGPU SSAO: the composite's 16-sample filter reads exact texels** (`src/render/pipeline_post_wgsl.h`): the loop a one-pass split screen draws (and gate `ssao-gather`'s reference) took each AO texel with a linear sample at its centre, which is not exact on every driver: on lavapipe (CI's WebGPU) its filter weights put up to 1/255 of a neighbour in, so the gathers of v0.103.0 (exact texels) differed from it by 1/255 there and `ssao-gather` failed in CI. The loop now reads each texel with `textureLoad`; on a GPU the picture is the same byte for byte (`ssao-gather` on an RX 7600: post_stack and split_array byte for byte, control still differs), on lavapipe both now match.
- **WebGPU passes: a texture read with `textureGather` and `textureLoad` is bound as filterable** (`src/render/pipeline_wgpu.c`): the binding's sample type was worked out from `textureSample*` alone, and `textureGather`'s texture (its second argument after a component) was not seen, so such a pass failed validation.

### Changed

- **CI: each gate under a watchdog, a hang named in minutes** (`tests/ci.mjs`, `tools/lib/gate-watchdog.mjs`): each gate runs in its own `tests/gate.mjs` process under a limit of 300 s plus four times its measured time (an hour when it has none yet), and the share under `CW_CI_DEADLINE_S` (79 minutes, under the job's 90). A gate past its limit is logged as `HANG` with what every process under it was doing (process tree, threads' kernel wait channels, gdb backtraces, Node processes' JavaScript stacks and live handles; the reports are kept as the job's `ci-watchdog-<share>` artifact), killed and run once more (`RETRY`, a warning on the run); a second hang fails it by name, and a share out of time fails the gate in flight by name and lists the gates never reached. Before, a hang ran into the job's limit and the job was cancelled with no log. Gate `ci-watchdog` (control `CW_TEST_CI_WATCHDOG_OFF=1`, no limit, must run until killed).
- **CI times measured again** (`tests/ci-times.json`, from failed and cancelled jobs' result lines too: `tools/ci-times.mjs`): `scatter-layers` was counted at the 30 second default and takes about 40 minutes on CI's llvmpipe, which put v0.104.0's gl-2of14 past its 90 minute limit (it was cancelled while its last gates ran, not hung).

## v0.104.0 (2026-12-04)

### Changed

- **Web export: the player keeps at most three WebGPU frames the GPU has not finished** (`tools/cwexport/templates/web/player.js`): before a frame it waits for the frame three back (`onSubmittedWorkDone`). With the display's pacing the browser stays near that by itself; without it (vsync or the frame-rate limit off, a fast display over a slower GPU) a GPU-bound page ran 20 to 30 frames ahead of the GPU, so the picture lagged the input by as much, what the game read back from the GPU (occlusion culling's depth, auto exposure) came as late, and the WebGPU calls waited on full queues inside the frame. Slop New York's route on an RX 7600M XT, uncapped: the read back from 24 frames late to 2, frame p95 12.3 to 9.7 ms, the frame callback 7.85 to 6.2 ms; alone the cap costs about 0.1 ms of wall time where the GPU is the limit (8.23 to 8.34 ms), and with occlusion culling, which can now use its depth, the route is 8.23 to 8.15 ms (GPU 7.72 to 7.45). A 2D (jewels) and a 3D (destructo) game run as fast with it, without the 300 to 600 ms stalls the uncapped runs had. `?inflight=N` sets another limit (0: none, the control: the read back 24 frames late). docs/export.md.
- **Occlusion culling's depth grid costs a fifth to a tenth as much** (`src/render/occlusion.c`): its two reduction passes read their 4 x 4 and 3 x 3 texels in loops of constant count, the loads all issued before the first is waited for (a count from a uniform kept them one at a time), the same values in the same order: 0.16 to 0.36 ms to 0.035 ms on an RX 7600M XT at 1080p. Gate `occlusion-cull` (its control must differ).
- **Occlusion culling tests large meshes by their boxes** (three.c v0.187.41): a mesh with a bounding sphere of 20 m or more that its sphere keeps is tested again by its world box, so a large low mesh (a district's ground, a block of low buildings) whose sphere reaches up into sky texels is left out when its box is behind the walls in front of it. Slop New York's route: about 35 more of its meshes left out a frame, the pictures byte for byte (route frames 300 to 4150, its control `occlusion 2` differs). The rendering guide, "Occlusion from the last frames' depth".
- three.c v0.187.41 (was v0.187.40).
## v0.103.1 (2026-12-04)

### Changed

- **Bloom without the scene exposure's multiply where its scale is 1** (`src/render/pipeline_post.c`): since v0.96 every bloom level and the composite multiplied each tap by the scene exposure (`cw_pipeline_set_scene_exposure`), 1 unless a game sets one, and the pass took about 5% longer (Beat Sync at 1080p: 0.110 to 0.122 ms on an RX 7600-class GPU, 0.430 to 0.447 ms on the 780M). Programs without the multiply now draw every level after the first, and the first level and the composite when no exposure is set; a scale of 1 multiplies exactly, so the picture is the same byte for byte. Debug field `render.bloom_plain`; gate `bloom-plain` (post_scene_grade, GL and WebGPU, with and without a scene exposure: the picture of the multiply everywhere byte for byte; control `CW_TEST_BLOOM_PRE=1`).

## v0.103.0 (2026-12-04)

### Added

- **A terrain's scatter on render layers of its own** (`TerrainScatter3D render_layers`, `cw_scatter_def.render_layers`): a layer's meshes go on the layers of its mask, as a Node3D's `layers` (before, always layer 0). With the camera drawing that layer (`cull_layers`) the picture is the same, and PostProcess `depth_prepass_layers` can then keep the scatter out of the depth prepass while the terrain and the big occluders stay in it. Shadow casting ignores layers; a one-pass split screen's views keep their own. Measure before using it on dense foliage: in Ember Throne's wood leaving the leaf cards and grass out of the prepass made the frame slower on a Radeon 780M (WebGPU, 1920 x 1080: 29.0 to 33.3 ms, the prepass's 4.0 ms gone and the scene pass 8.3 ms dearer). Gate `scatter-layers` (`samples/scatter_layers`, GL and WebGPU): layer 1 draws the picture of layer 0 byte for byte, a camera of layer 0 alone leaves the scatter out (control `CW_TEST_SCATTER_RENDER_LAYERS=0`), a prepass of layer 0 draws the picture of none. Terrain guide.
- **Scatter shadows from a far LOD** (`TerrainScatter3D cast_shadow_lods`, `cw_scatter_def.cast_shadow_lods`) and **`lod_distance2`** (where LOD 2 takes over; 0: twice `lod_distance`): with `cast_shadow`, the first n LODs cast, so a bush whose far level is its outer leaf cards can switch early and still cast out to the sun's shadow range. Ember Throne's wood with its bushes switching at 25 m (LOD 1 casting, LOD 2 at 80 m) against the full bush to 40 m, Radeon 780M at 1920 x 1080: WebGPU 28.9 to 28.3 ms mean (p95 30.1 to 29.6), GL 34.9 to 33.7 (p95 36.9 to 35.7). 0 and 1 (LOD 0 alone, the default) draw as before, byte for byte. Gate `scatter-layers`: the built-in TREE's LOD 1 casting puts the far trees' shadows on the field (control `CW_TEST_SCATTER_CAST_LODS=1`). Terrain guide.

### Changed

- **SSAO costs a little less, the same picture**: on WebGPU the composite's 4x4 depth-aware filter reads its 16 AO texels with 8 `textureGather` (where the view has the whole AO target; a one-pass split screen keeps the samples), summed in the same order; and the slice rotations' 4x4 Bayer order is worked out from the pixel's bits instead of a table indexed by the pixel (GL and WebGPU). Ember Throne's wood on a Radeon 780M: the ssao pass 1.97 to 1.89 ms; its frames in the wood, the meadow and the spire byte for byte on GL and WebGPU against the engine without the change. Gate `ssao-gather` (post_stack and split_array, byte for byte against `CW_TEST_AO_GATHER=0`; control `CW_TEST_AO_GATHER=2`, the gathers' rows swapped, must differ). `CW_TEST_AO_SKIP=ao` or `comp` leaves out one half of the pass, for timing (the AO pass is about 1.1 ms of that 1.9, the composite about 0.75). Rendering guide (what SSAO costs and what fewer slices or steps change).

## v0.102.4 (2026-12-04)

### Fixed

- **WebGPU's velocity pass draws only the meshes that moved** (`src/render/velocity.c`): it rendered the whole scene with everything else hidden, as GL did before it took `t3_renderer_render_objects`; WebGPU now draws the moved meshes alone too. Showcase at 1920 x 1080 on a 780M (pass timers, native): the velocity pass 0.96 to 0.24 ms on WebGPU (GL 0.20); the TAA resolve itself was not slower on WebGPU there (0.84 ms against GL's 0.92). The picture is the same byte for byte: gate `velocity-objects` now also holds motion_vectors' crowd (63 moving meshes) on WebGPU at frames 75 (the velocity buffer on screen) and 200 to the whole-scene render's picture (`CW_TEST_VELOCITY_SCENE_RENDER=1`), with camera motion only (`CW_TEST_VELOCITY_OBJECTS=0`) as the control that must differ.

## v0.102.3 (2026-12-04)

### Fixed

- **WebGPU 2D: a big moving stream no longer aborts the process inside Dawn**: since v0.99.3 the changed span of a 2D pass's vertex and index streams went up in one `wgpuQueueWriteBuffer`, and a span of several MB (a stream that moves every frame, such as samples/r2d_bench and samples/r2d_stress) aborted inside Dawn on the first frames, ending the host (romdev's WebGPU host lost both samples' sessions). The span now goes up in pieces of at most 4 MB, as a whole stream always did. Gate `r2d-stream-pieces` (r2d_bench on romdev WebGPU over 60 frames ends normally and draws the picture of every byte written each time; control `CW_TEST_R2D_STREAM_DIFF=3`, the span in one write, must lose the run).

## v0.102.2 (2026-12-04)

### Fixed

- **The scene pass stops writing the screen-space G-buffer once SSR and SSGI are off** (`src/gi/reflection_probe.c`): the "gi" pass sets the MRT attachments the scene pass writes and ran only while SSR, SSGI, a reflection probe or a probe grid was on, so a game that turned SSR off with nothing else keeping the pass on went on writing the G-buffer (and the `gimrt` / `gimrtn` parts stayed on its materials) every frame for the rest of the run, with nothing reading it. Since the G-buffer became MRT outputs of the scene pass (v0.95) this cost Beat Sync, which turns SSR on and off with its styles, on every later frame: the pass now runs once more after SSR and SSGI go off and takes the attachments and the parts off. The picture is the same byte for byte (Beat Sync on WebGPU at frames 300 to 1800). Gate `gi-mrt-off` (samples/gi_room with SSR and SSGI off from frame 2, GL and WebGPU: the G-buffer written in 1 frame of 60, the picture byte for byte; control `CW_TEST_GI_MRT_STALE=1`, the pass stopping at once as before, writes it in all 60).

## v0.102.1 (2026-12-04)

### Fixed

- **WebGPU: a large scene could lose every frame** (three.c v0.187.40): a vertex or index arena (the buffer that holds the static geometry of one vertex layout) that outgrew its buffer moved to one twice its contents rounded up to a power of two, and past about a quarter of the device's `maxBufferSize` (256 MiB by default) that asked for a buffer over the limit. The buffer was invalid, and every frame's command buffer that drew from it was refused, so nothing but the 2D layer was drawn, every frame, in some runs and not others (Slop New York's port: about one browser run in four, a 416 MiB request). An arena now grows to at most the limit, starts over when its contents and the new data do not fit, and gives data that never fits a buffer of its own. three.c's test/test_wgpu_arenas.c runs with a 6 MB limit; its control must fail.
- three.c v0.187.40 (was v0.187.39).

## v0.102.0 (2026-12-04)

### Added

- **A game's metered exposure read on the GPU by bloom and the tone curve** (`cartwheel/pipeline.h`): `cw_pipeline_set_scene_exposure_texture(p, rt, decode)` takes the 1 x 1 target a game's metering pass wrote this frame and applies its scale where `cw_pipeline_set_scene_exposure` applies its own (bloom's first level and its composite, the tonemap pass's read), times that scale when both are set (a white balance). `CW_EXPOSURE_TEXEL_RGB` reads the texel's rgb; `CW_EXPOSURE_TEXEL_EV100` a camera's EV100 in red and a gain per channel in green, blue and alpha, the scale gains / (1.2 x 2^EV100). `cw_pipeline_set_scene_highlight_rolloff(p, knee, max)` rolls the exposed colour off from knee toward max by its brightest channel, before bloom. A game's expose pass before bloom (a read and write of the whole HDR frame) goes. Opt in: a pipeline without them draws what v0.101.0 drew byte for byte (scene3d, post_scene_grade, gi_room, water_shore and showcase at frames 3 and 90, GL and WebGPU). On the reference 780M at fixed clocks, `exposure_texture_perf` at 1920 x 1080: the game pass costs 0.19 ms; folded in, the frame is 0.05 ms shorter on WebGPU and 0.09 ms on GL (three rounds, both variants in one hold; bloom's first level rolls off only where a tap passes the knee). Sample `exposure_texture` (and `exposure_texture_perf` at 1920 x 1080, `tests/exposure-texture-perf.mjs`); gate `post-exposure-texture` (GL and WebGPU): the fused picture within 0.05% of pixels over 2/255 and 8/255 at most of the game pass's (measured: none over 2/255, 1/255 at most), one POST pass fewer, the roll-off visible (3.9% of the pixels change without it); controls `CW_TEST_SCENE_EXPOSURE_TEX=skip` and `CW_TEST_SCENE_EXPOSURE=skip` must break the bound. `CW_HAS_SCENE_EXPOSURE_TEXTURE` marks an engine that has them.
- **Reflection probes and a probe grid captured under the loading screen**: a scene app's warm-up goes on drawing the whole scene after its shader phase while the tree owes captures (`cw_gi_pending`: probes with no capture yet, ONCE and ON_DEMAND requests, a grid's bake), at the quality preset's capture budget a frame, the last quarter of the bar; a level of ONCE probes is made before play instead of in its first seconds. A backstop ends it after 900 frames or 60 without progress. A deterministic run is unchanged. `CW_TEST_NO_WARM_BAKE=1` leaves it out.
- `cw_reflection_probe_set_capture_hook(probe, fn, user)` (`CW_HAS_PROBE_CAPTURE_HOOK`): called around each capture of a probe, so a course of ONCE probes can each be captured with a moving object placed where that probe is (changes to three.c objects there show in that capture alone).

### Fixed

- **A held shadow map no longer freezes before its casters exist.** A game holding its sun's map (`t3_renderer_set_shadow_hold` from a SHADOW pass, counting renders) on a player's host froze a map drawn during the warm-up's shader phase, which shows the scene a slice at a time: a world drawn with a few casters' shadows for good. Deterministic loads have no slices and never showed it. While the maps as last drawn hold part of the scene (every warm-up slice and the first whole render after them) the frame's renders draw them whatever the hold, and the hold the frame found is put back when it ends. Reflection probe captures and a grid's bake wait for maps of the whole scene too (a ONCE probe kept a slice's shadows). The engine's own extra renders (probe faces, backdrop captures, the SSR G-buffer, water refraction, the velocity pass, the scene prewarm) now put back the hold they found instead of letting it go. Sample `shadow_hold_warm`; gate `shadow-hold-warm` loads it through romdev as a player's host does (no seed, several slices a frame) on GL and WebGPU: a game holding from its third render draws the deterministic load's picture (0 pixels over 8/255), six ONCE probes all captured before play, a capture hook's marker in the mirror ball's reflection alone. Controls: `CW_TEST_PARTIAL_HOLD=scene` (the ground loses its shadows, 3.5% of the pixels), `CW_TEST_PARTIAL_HOLD=probe` (the reflection keeps a slice's maps), `CW_TEST_NO_WARM_BAKE=1` (two captures before play), no hook (no marker). Rendering guide: Holding a shadow map.

### Changed

- three.c v0.187.39 (was v0.187.38): `t3_renderer_get_shadow_hold`.

## v0.101.0 (2026-12-03)

### Added

- **GL: the depth prepass of some layers drawn inside the scene pass** (PostProcess `depth_prepass_layers`, three.c v0.187.38 `T3_PREPASS_LAYERS_GL`): the opaque meshes on those layers go depth-only first, from the scene render's own sorted list, as on WebGPU since v0.99, instead of a render of their own that walked and sorted the scene again (about 0.9 ms of CPU a frame in a 21,600-mesh city). Not for a split screen's views, which keep the separate pass. Slop New York's port with its buildings' prepass on GL: the browser route from 8.56 to 7.77 ms a frame on an RX 7600M XT (a GPU-limited frame; the picture byte for byte at route frames 300 to 4150). Gate `prepass-layers` checks the default inline run on GL too (its controls keep the separate pass, CW_TEST_PREPASS_SEPARATE=1); three.c's test/test_prepass_layers_gl.c checks the inline prepass draws, with a control that must fail.

### Changed

- **SSAO: the horizon search works out each step's offset once for both sides** (`src/render/pipeline_post.c`, `pipeline_post_wgsl.h`): one step loop over the two sides, with the same values in the same order as a loop per side, so the picture is the same byte for byte (Slop New York route frames 900, 1500, 3400 on WebGPU and GL; control `ssao_steps 5` differs). RDNA3 static throughput of the GTAO program 5439 to 4026; on the RX 7600M XT the pass is unchanged on a street (0.656 ms, bound by its depth reads) and 0.026 ms shorter over the city.
- three.c v0.187.38 (was v0.187.37).

## v0.100.0 (2026-12-03)

### Added

- **Cheaper reflection probe filters, opt in per probe** (`cartwheel/gi.h`, ReflectionProbe3D `filter`): `GGX` (the default, three.js r187's filter, unchanged), `FAST` (32 GGX samples a texel on the sharp levels where r187 takes 256, and an 8-texel source on the three roughest where it reads 16: about a seventh of the filter's work, metal balls of roughness 0.02 to 1 within 1.7 8-bit levels of GGX's on average) and `MIRROR` (the faces' own mip chain on the sharp levels, the rough ones as FAST: the cheapest, for a probe only near-mirror surfaces read; slightly rough pixels see a sharper reflection, without GGX's glow round bright spots). Level 0, what a mirror reads, is the faces in every mode. A probe of 256 on a steel ball captured every frame at 1920x1080 (`probe_filter_perf`, `tests/probe-filter-perf.mjs`) on a 780M at fixed clocks: frame p95 8.02 ms with GGX, 4.82 with FAST, 4.52 with MIRROR on WebGPU; 8.95, 5.60 and 5.36 on GL. The rest of a capture is its six face renders (1.40 ms for a MIRROR capture of 256 whose faces draw only the sky, 0.91 at 64).
- **`spread_filter`** (ReflectionProbe3D): an EVERY_N_FRAMES probe captured over several frames draws its six faces in the first frame and splits the filter over all of them (three.c's `filter_steps`, pieces of about equal work), so no frame carries the whole filter: frame p95 7.55 to 6.23 ms captured every 2 frames, 7.03 to 5.39 every 4 (WebGPU; GL 8.44 to 6.95 and 7.99 to 6.15). The capture is the same; only when its faces are drawn moves. Off by default (the faces spread and the filter in the last frame, as before).
- `cw_gi_stats.filter_share`: the largest share of one capture's filter a probe ran in the last frame (1: a whole filter).
- Gate `gi-probe`: FAST and MIRROR keep the mirror ball's walls where they are and change a rough ball's reflection within bounds (control `CW_TEST_PROBE_FILTER_GGX=1`, every probe filtered as GGX, must fail the difference); spread_filter over 3 frames runs at most a third of a filter a frame with the whole capture's picture (control: without it a frame runs a whole filter). The default filter draws what v0.99.3 drew, byte for byte, on GL and WebGPU (gi_probe_check once, every 3 frames, rough, 64 pixels; gi_room).

### Changed

- **three.c v0.187.37** (e1ddb29): `t3_pmrem_scene_options` `ggx_samples`, `integration_size`, `filter` (`T3_PMREM_FILTER_MIRROR`) and `filter_steps` (`T3_PMREM_FILTER_OPTIONS`); without them a capture is drawn as before, draw for draw.
- `tools/lib/romdev-timing.mjs` passes `series` through (every measured frame's values).

## v0.99.3 (2026-12-03)

### Fixed

- **GL: the scene pass no longer asks the bound framebuffer for its samples every frame** (`src/render/pipeline_post.c`): it read `glGetIntegerv(GL_SAMPLES)` before each scene render to size the screen-space G-buffer's attachments, and on a WebGL host that is a round trip to the GPU process, which waits behind the frame's queued work (about 4.9 ms of a Slop New York frame's main thread in a browser on a Radeon 890M, the largest item in its GL profile). The samples now come from the pipeline's MSAA framebuffer, read once when it is made (the only multisampled scene target). Pictures unchanged: Slop New York's route frames 900 and 1500 byte for byte on GL and WebGPU. Gate `gl-scene-samples`: samples/gi_room on GL with SSR's G-buffer beside a multisampled (msaa 4) and a single-sampled scene draws the per-frame query's picture (`CW_TEST_GL_SAMPLES=query`) byte for byte; control: the multisampled scene taken as single-sampled (`CW_TEST_GL_SAMPLES=0`) must change it.
- **WebGPU 2D: a pass's vertex and index streams go up as the words that changed since the last write** (`src/render2d/wgpu.c`), one write from the first changed word to the last, instead of the whole stream every pass. A HUD over a 3D frame sends its changed glyphs: Slop New York's route uploads 5.5 KB of 2D stream a frame instead of 65.8 KB (all of its WebGPU buffer writes: 680 KB a frame instead of 740 KB). Gate `r2d-stream-diff`: samples/motion_demo on WebGPU draws the picture of every byte written each time (`CW_TEST_R2D_STREAM_DIFF=0`) byte for byte; control: the span written short (`=2`) must differ.
- **Web export: the player no longer reads the page's style every frame** (`tools/cwexport/templates/web/player.js`): its per-frame refit check read `getComputedStyle` (a style recalculation outside the cart's frame) before comparing sizes. The cart's and the viewport's sizes are compared first and the style is read only when one changed; resize and viewport events refit as before. Over Slop New York's 4,210-frame route: one style read a frame before, none now.

## v0.99.2 (2026-12-03)

### Fixed

- **GL: a renderer made after another was destroyed in the same context drew its first frame without some shadows on NVIDIA** (three.c v0.187.36, 272ef26: geometries and InstancedMeshes keep vertex array objects per renderer, so a new renderer draws from new ones).

## v0.99.1 (2026-12-03)

### Fixed

- **Very Low: reflection probes and the light probe grid reached no material without lights or sun cascades** (`cartwheel/gi.h`, `cartwheel/shading.h`): since v0.98.0 the lighting parts go on each draw's material before the gi part does, so a Standard or Physical material whose only part was the Very Low lighting model (`plain`) met gi's own list of parts it composes with, which lacked `plain`. It got no probe light and the log said "gi: material ... does not compose with its extension" once a material. The engine's lighting parts (`cluster`, `clusteries`, `csm`, `plain`, `skinshade`, `meshdecal`) are now one list, which gi and mesh decals both read (a Very Low mesh with only `plain` now takes a mesh decal too). Gate `gi-plain` (gi_room at Very Low: its materials carry gi, no error; control `CW_TEST_GI_PLAIN_ALONE=1` must fail).

## v0.99.0 (2026-12-03)

### Fixed

- **Props floated over steep terrain at a distance** (`cartwheel/terrain.h`, the terrain guide, "Props on the ground as drawn"): past the finest level's reach (morph_start of `lod0_range`: about 95 m at `grid_quads` 32 and 1 m spacing, 0.6 of that at Very Low) the drawn patches are coarser than the samples and morph into the next level, so a steep face is drawn up to metres off the triangles `cw_terrain_height_at` answers for, and a prop placed on that height stood off it (1.6 m at High, 3.1 m at Very Low over terrain_ground's craggy hills; up to 14 m on rougher ground). New: `cw_terrain_drawn_height_at` and `cw_terrain_drawn_height_from` (the surface as drawn for a camera: the selection's levels and the vertex stage's morph on the CPU), `cw_terrain_follow` / `cw_terrain_unfollow` (a mesh, or every instance of an instanced mesh, placed on `cw_terrain_height_at`'s ground and moved each update by the drawn surface's offset under it), and scatter layers stand their instances on the drawn ground on their own (posed again as the camera moves where the levels morph). Gates `unit-terrain-ground` (the drawn height against the drawn mesh rebuilt from the selection's patches within 2 mm; 2 000 followed rocks within 1 cm; control `CW_TEST_TERRAIN_NO_FOLLOW=1`) and `terrain-ground` (red rods sunk under the drawn face, GL and WebGPU, High and Very Low; controls `TERRAIN_GROUND_RAW=1` and `CW_TEST_SCATTER_NO_GROUND=1`); the `terrain_ground` sample build. `lod0_range`'s comment now gives the least range it is raised to (4.5 patch widths at the defaults, 144 m at `grid_quads` 32: a smaller value changes nothing).
- **WebGPU: alpha-tested foliage with `smooth_alpha` under the sun's cascades needed a fifth bind group** (WebGPU allows four): the smooth alpha part kept its frame value in a uniform group of its own beside the foliage part's frame group, the lights' group and three.js's render and object groups, so Tint refused those programs and a table holding them (eight foliage_field states under `FOL_CSM`) could not be made. Its value is in the material's group now: four groups at most. Gate `programs-bind-groups` (control: the part as it was, as a fixture, refused past `maxBindGroups`); every program table regenerated, foliage_field's with the eight states.
- **`tools/programs.mjs` ignored a closure directive with a note after it** (`# closure: off (why)`): a regeneration gave test tables that must stay incomplete their variant closure, and `programs-switch`'s control passed. The directive is read with its note now.
- **A material write did not show while the engine drew a mesh with a copy of its material**: a MeshInstance3D whose `opacity` is under 1, an impostor crossfade and a Surface node draw meshes with copies of their materials, and a copy kept the values it was made with (only its opacity, or colour, followed), so a colour written every frame to a procedural mesh's own basic material (`cw_mesh3d_set_procedural`) never changed on screen. Each copy takes its material's values every frame now (its shading parts and its own overrides kept). Gate `procedural-color` (samples/procedural_color, GL and WebGPU; control `CW_TEST_MATERIAL_NO_FOLLOW=1`).
- **Screen-space reflections no longer follow the opaque draw order.** With the G-buffer written by the scene pass (MRT), only the gi materials wrote it, so under an unlit surface (a MeshBasicMaterial sign over a mirror-like facade) it held the surface drawn before it at that pixel, or nothing: two draw orders gave two pictures. Every other opaque material of the scene (Basic, Lambert, Phong, Toon, and a Standard one whose extension keeps gi out) now carries the "gimrtn" shading part while the scene pass writes the G-buffer ("gimrtna" with SSGI): its view normal, roughness 0 and metalness 0, a surface that takes no reflection (as r187's `mrt()` on the whole scene pass has every material write it; r187 leaves such a material's roughness unset, 0); with SSGI its diffuse colour. Blended draws and a plain extension of a game's own stay out. Program tables gain the `_gimrtn` / `_gimrtna` states of those materials (a table without them draws as before). `CW_TEST_GI_MRT_NONE=0` leaves the part off. Gate `gi-mrt-order` (samples/gi_room with an unlit mat on the polished floor, `GI_SIGN`, drawn before and after the floor: byte for byte on GL and WebGPU, SSR alone and with SSGI on Ultra; control: without the part the two orders differ). Slop New York's port at route frames 900 and 1500: the street details drawn at render order 0 or 10 give the same picture byte for byte (0.052% and 0.020% of pixels differed before); 0.04 to 0.06 ms more GPU in its scene pass on the RX 7600M XT.

### Changed

- **Auto never lowers Resolution** (`cartwheel/quality.h`, the rendering guide, "Full resolution"): a lower Resolution and its upscaler (Bicubic, FSR 1) are the player's choice alone. `cw_quality_full_resolution(false)` used to let Auto go on below Very Low at 85% to 50%; it is now a no-op kept so older games build, and `cw_quality_is_full_resolution` is always true. An older save's Auto word restores at 100%. Gate quality-unit's Auto case holds a slow host at Very Low over budget with the old opt-in called (control: the old engine drops to 75%).
- **The screen-space G-buffer in 6 bytes a sample on WebGPU**: the scene pass writes the octahedral view normal to an RG16F attachment and roughness and metalness to an RG8 one (one RGBA16F attachment before, which GL keeps: radeonsi's GL drew a scene pass's colour a few levels apart with the two attachments), as Slop New York's original keeps its normal in half floats and its reflection terms in bytes; the half-size copy the screen-space passes read gathers the two. Slop New York's port (RX 7600M XT, 1920 x 1080, MSAA 4x): GPU 7.63 to 7.36 ms at route frame 900, 8.11 to 7.88 at 1500, 7.86 to 7.79 at 3400 (scene pass 0.04 to 0.07 ms less, SSR 0.02 to 0.20 less). The picture moves by the bytes' rounding of roughness and metalness: 0.67% of pixels differ, 0.002% by more than 2 levels, none by more than 24 (samples/gi_room: 0.005% of pixels, at most 11 levels; gate `gi-mrt`'s bound against the G-buffer drawn on its own holds).
- **three.c v0.187.35 (b4e6a75): the instanced meshes' culling spheres checked once a frame.** `cw_pipeline_render` marks each frame (`t3_renderer_begin_frame`), so three.c checks an InstancedMesh's sphere against its instances at the frame's first render instead of at every render of it (the cascades and the scene); a mesh hidden then and shown later in the frame is tested the scalar way. `CW_TEST_T3_FRAME=0` marks no frames, as before. Slop New York's port: `flat_instances` 0.55 to 0.38 ms a frame (browser profile). Gate `t3-frame` (samples/motion_vectors' crowd at frames 75 and 200, samples/foliage_field under a dollying camera, GL and WebGPU: byte for byte against every render checking; three.c's control test/test_inst_frame.c must fail).
- **CI: the gates over fourteen GL and eight WebGPU jobs** (were ten and six), from CI times measured again (`tests/ci-times.json`): the shares had grown past an hour each, and jobs reached their 90 minute limit.

## v0.98.0 (2026-12-03)

### Added

- **A static world** (`cw_render3d_set_world_static(node, on)`, `cartwheel/render3d.h`): a Node3D with no Node3D above it whose world matrices the game keeps itself, as three.js code does with `scene.matrixWorldAutoUpdate = false` and an `updateMatrixWorld()` of the parts that move. The engine's once-a-view update of the scene leaves its subtree alone (setting it updates it once); a Node3D inside it that moves updates its own matrices; three.c objects the game moves itself it updates with `t3_object_update_matrix_world`. A city of 21,600 meshes with its moving parts updated as its original does: 8.27 to 7.29 ms of CPU a frame (three paired rounds on an RX 7600 class GPU), the same pictures. Debug field `render.world_static_skipped`; `CW_TEST_WORLD_STATIC_OFF=1` updates the whole scene as before. Gate world-static (gi_room static with moving nodes: the whole-scene picture byte for byte; control `CW_TEST_WORLD_STATIC_NODES=0` must differ).

### Changed

- **The lighting and gi shading parts are put on the materials as three.c draws them** (three.c's material hook, `src/render/material_hook.c`): each draw's material is marked before its program is picked, by a memo of its extension, and the scene's meshes are walked only when its structure changes, where the lighting pass and the gi pass each walked every mesh every frame to catch a swapped material. The same city: 8.88 to 7.31 ms of CPU a frame, the same pictures. Debug field `render.material_hook_calls`; `CW_TEST_MATERIAL_SCAN=1` walks every frame as before. Gate material-hook (gi_room, custom_surface, street_sun and night_street: the walks' pictures byte for byte; lighting_changes' material swapped in by writing `mesh->materials[0]` marked; control `CW_TEST_MATERIAL_HOOK_DROP=1` leaves it bare).
- **The sun's cascades are drawn in one call** (three.c `t3_renderer_render_depth_views`): the scene is walked once for the casters of every cascade being redrawn, each cascade its own camera, in place of a render call a cascade. `CW_TEST_CSM_VIEWS=0` keeps a call a cascade.
- **The clustered lights and cascade shadow parts set their per-render values once a render a program** (three.c `t3_renderer_set_extension_render`): the light grid, cascade matrices and splits go to each program once a render instead of at every draw; the cascade receive flag stays per draw. `CW_TEST_RENDER_FILL=0` sets every value at every draw as before.
- **The froxel records and items textures upload only what was written** (three.c texture update ranges): the cells and items filled this frame, not the whole texture.
- three.c v0.187.33 (271515f: v0.187.32 with several depth views in one call, an extension render hook and texture update ranges; v0.187.33 with the depth prepass inside the colour render, which turns on the engine's inline prepass for `depth_prepass_layers` on WebGPU).

## v0.97.0 (2026-12-03)

### Added

- **A game's own exposure and grade inside the engine's post passes** (`cartwheel/pipeline.h`): `cw_pipeline_set_scene_exposure(p, rgb)` scales the scene's colour per channel before bloom (bloom's first level and its composite read the scene times it, and so does the tonemap pass), and `cw_pipeline_set_scene_grade(p, glsl, wgsl)` hands the tonemap pass a scene-linear grade (`vec3 cw_scene_grade(vec3 c, vec2 uv)` and its WGSL twin, two vec4 parameters from `cw_pipeline_set_scene_grade_params`) that it runs after bloom's composite and before the tone curve. Each value is rounded as the RGBA16F target of a pass of its own would hold it, so the picture is the one the game's own POST passes draw (an exposure before bloom, a grade between bloom and the curve), with three full-frame passes fewer: those two, and bloom's composite, which the tonemap pass then takes in. `CW_HAS_SCENE_GRADE` marks an engine that has them; with either set, Low and Very Low keep FXAA and the height fog in passes of their own. The `pipeline` debug command reports `fuse_bloom` and `scene_grade`. Slop New York's port on an RX 7600M XT at 1920 x 1080 (profile_standard clocks): 0.30 ms of GPU time a frame less, every pixel within 1/255. Sample `post_scene_grade`; gate `post-scene-grade` (GL and WebGPU): the fused picture within 0.05% of pixels over 2/255 of the passes' (measured: none over 1/255), two POST passes fewer, bloom's composite fused; controls `CW_TEST_SCENE_GRADE=skip` and `CW_TEST_SCENE_EXPOSURE=skip` must break the bound. Bloom's shaders multiply by the exposure (1 without one): showcase, msaa_hdr, open_world and water_shore draw byte for byte what they drew before on GL and WebGPU.
- **A depth prepass for the big occluders alone**: PostProcess `depth_prepass_layers` (`cw_post_settings.depth_prepass_layers`, `CW_HAS_PREPASS_LAYERS`) is the layer mask the depth prepass draws in place of the camera's (0, the default: everything the camera draws). Put the occluders on a layer of their own, and the scene's lights too (three.c finds the lights by the camera's layers, and the prepass must draw with the scene pass's programs). Slop New York's buildings alone cost 0.7 to 0.8 ms of prepass and save about 0.9 ms of its scene pass on an RX 7600M XT, where the whole scene's prepass costs 1.8 to 2.1 ms; the prepass is a render of its own on the CPU too (about 0.9 ms a frame there). Sample `prepass_layers`; gate prepass-layers (GL and WebGPU): layer 2's prepass and the whole scene's draw the picture of none; controls, the prepass's depth squeezed into half the range (`CW_TEST_PREPASS_SHIFT=1`): layer 2's must change the picture, the whole scene's must change more. Rendering guide, "A depth prepass for the big occluders alone".
- **A game's mask over the screen-space reflections**: PostProcess `ssr_max_roughness`, `ssr_rough_fade`, `ssr_fade_near` and `ssr_fade_far` (`cw_post_settings`, `CW_HAS_SSR_MASK`), as a three.js game multiplies SSRNode's output by its own mask: a surface as rough as `ssr_max_roughness` or rougher, or as far as `ssr_fade_far` or farther, reflects nothing and its ray is not marched; the reflection fades out from `ssr_rough_fade` and from `ssr_fade_near`. The defaults (1, 1, 0, 0) keep every reflection. A city whose masonry is rough (Slop New York's main.js mask: under 0.75, faded from 0.55 and from 180 to 360 m): SSR 1.22 to 1.12 ms on the street, 0.61 to 0.56 over the roofs (RX 7600M XT, 1080p). Gate ssr-mask (gi_room on GL and WebGPU: a mask keeping every surface draws the default byte for byte, a limit under every surface and a fade before the room draw SSR off's; control: the default must differ from SSR off). Rendering guide, docs/nodes.json.
- **The depth prepass for the big occluders inside the scene pass** (WebGPU, with three.c's `t3_renderer_set_prepass_layers`, `T3_PREPASS_LAYERS`): with `depth_prepass` and `depth_prepass_layers` set, the meshes on those layers are drawn depth-only at the start of the scene pass from the scene render's own sorted list, instead of by a render of their own, which walked, culled and sorted the scene a second time (about 0.9 ms of CPU a frame for a city of 21,600 meshes) and recorded a pass of its own. Slop New York's buildings: 0.84, 0.97 and 0.33 ms less GPU at its route frames 900, 1500 and 3400 against no prepass, 0.1 ms less than the separate prepass. `CW_TEST_PREPASS_SEPARATE=1` keeps the separate pass. Built against a three.c without it, nothing changes.

### Changed

- **The engine's shading parts set their values by slot**: each extension uniform and texture name (fog, velocity, the sun's cascades, clustered lights, gi probes and grid, foliage, terrain, water, waterline, rim, skin shading, a game's surface parameters) is resolved once to three.c's slot number (`t3_extension_slot`), and every draw after sets it by that number, with no name lookup on the draw. A city of 21,600 meshes on WebGPU: 10.47 to 10.10 ms of CPU a frame (three paired rounds on an RX 7600 class GPU). `CW_TEST_EXT_BY_NAME=1` sets them by name as before. Gate ext-slots (eleven samples natively: by slot draws the pixels by name draws; control: values set one slot over must change each picture).
- **The sun's cascades key their casters by three.c's count of each world matrix's recomputations** (and each bone's) instead of sixteen floats each, and walk the casters only when a cascade's matrix held still (a cascade that moved is redrawn whatever its casters did, so with the view moving the walk of the scene's casters is skipped). The same city: 10.31 to 10.16 ms of CPU a frame. Debug field `cw.csm.caster_walks`; `CW_TEST_CSM_KEY_FLOATS=1` keys the floats as before. Gate csm-key (gi_room with three cascades and the gold ball sliding, `GI_MOVE_GOLD=1`: the float-keyed picture byte for byte; control `CW_TEST_CSM_KEY_STALE=1` freezes the ball's shadow and must differ).
- **The ambient occlusion and the reflections' march read view depth straight from the linear depth** (WebGPU): GTAO's samples take their view position from the R32F linear depth and the projection's two scale and two offset terms (a perspective projection with no skew), in place of the window depth and the inverse projection (two divisions and a matrix a sample), and the SSR march compares the ray against the linear depth without the round trip through the window depth; the results agree to the last bits (at most 1/255 on 0.3% of a city's pixels). GTAO 0.68 to 0.66 ms and 0.50 to 0.46 ms, the SSR march 0.03 ms less, on the same city. `CW_TEST_AO_INV_PROJ=1` keeps the inverse projection.
- three.c v0.187.31 (d75fe0a: v0.187.30, and the fix below).

### Fixed

- **WebGPU: a texture changed to another colour space after its load kept the old one** when the change came with a new version (the needsUpdate that three.js code sets after changing colorSpace): since v0.96.0 the resource textures go up at the load and keep no texels, and three.c left a texture with nothing to upload in its old format. It now follows the change on the GPU, as GL does (three.c v0.187.31). Gate gltf-scene's WebGPU control (the colour maps read as data) fails again, as it must.
- **A program table's capture cache follows the helper modules under its extensions' directories**: `tools/programs.mjs` keyed the cache by the `.mjs` files beside each extension only, so a surface graph a game keeps in `shaders/lib/*.mjs` was served from the capture made before an edit to it and the regenerated table kept the old programs. The key now takes in the directories under them too (the first regeneration after this recaptures every table once). Gate programs-cache-helpers (no GPU; control `CW_TEST_PROGRAMS_HASH_FLAT=1`).
- **GL: the reflections' composite reads the colour at its own texel** (the screen-space reflections add to the colour fetched at the fragment, not a filtered read at its centre, which a software rasteriser does not return exactly: with the mask over every surface the picture is SSR off's to the bit there too).

## v0.96.0 (2026-12-02)

### Added

- **SSGI below Ultra when the game asks**: `cw_post_settings.ssgi_presets` (PostProcess `ssgi_presets`: `ULTRA_ONLY`, the default, `FROM_HIGH`, `FROM_MEDIUM`, `FROM_LOW`, `EVERY_PRESET`). Below Ultra the game's values are kept but capped: High as authored, Medium 1 slice and at most 8 steps, Low 6, Very Low 4, always at half resolution. Gate ssgi-lambert (controls `CW_TEST_SSGI_IGNORE_PRESETS=1`, `CW_TEST_SSGI_NO_LAMBERT=1`).
- **SSGI on Lambert materials with baked light**: with `ssgi` on, opaque MeshLambertMaterials (vertex colours, light maps, emissive used as baked light, a surface of the game's own) join the G-buffer with their view normal and diffuse colour, so the composite (lit colour times AO plus bounce light times albedo) works on a baked Lambert world. Reflection probes and the probe grid still leave Lambert alone, and SSR never reflects in it. A scene with such materials draws its G-buffer on a pass of its own while SSGI is on (the scene pass's MRT G-buffer holds only the gi materials). `samples/ssgi_lambert`.
- **3D textures for surfaces**: a `CW_SURFACE_TEXTURE3D` parameter (`{ texture3d: true, wrap, filter }` in the module) is a volume the module samples with TSL `texture3D(p.noise, uvw)`, set with `cw_surface_set_texture` or `cw_surface_set_global_texture` from three.c's `t3_data3d_texture_new` (8-bit, half or 32-bit float): noise volumes and 3D colour grades with no atlas. The wrong kind of texture is refused and logged. `samples/volume_surface`, gate volume-surface (control `VS_SHIFT=1`).
- **The first WebGPU error of a run is kept**: `cw_gpu_first_error()`, `cw_gpu_first_error_frame()`, debug fields `cw.gpu.first_error` and `cw.gpu.first_error_frame` beside the count `cw.gpu.errors`, and the debug command `gpu_errors`; the log repeats the first at 10, 100, 1000... errors, and `tools/run-cart.mjs` names it when it refuses a run (`--allow-gpu-errors` keeps one). Gate gpu-first-error (control `CW_TEST_GPU_FIRST_ERROR_LAST=1`).
- **Surfaces read a geometry attribute of the game's own and cameraPosition on every material kind, Lambert included** (three.c 0.187.27 and 0.187.28): a baked Lambert world carries its data in attributes of their own names instead of `uv`, `uv1` and a black light map. `samples/surface_inputs`, gate surface-inputs (controls: the camera moved to -x, the attribute renamed).

### Changed

- **Light3D `energy` runs to 1000000** (was 100000): a real clear-sky sun (100000 to 130000 lux) and stadium or search lights in candela. The rendering guide says where the RGBA16F HDR image tops out (about 205000 lux on a white Lambert surface facing the sun).
- **WebGPU asks for `float32-filterable`** natively whenever the adapter has it (`CW_WGPU_F32_FILTER=0` leaves it off); where a device lacks it (romdev's and browsers' hosts may), 32-bit float textures are read nearest with no error (three.c 0.187.28).
- **three.c v0.187.28** (in the v0.187.29 pin): 3D textures, `texture.onUpdate` and `renderer.initTexture`, 32-bit float textures on devices without float32-filterable, named-attribute draws reported on WebGPU, and the WebGPU and CPU work since 0.187.27 (arenas, instance records, interleaved vertex sets, culling sphere refresh): its CHANGELOG.

### Fixed

- **WebGPU kept a copy of every asset texture's pixels in the heap**: the texture loader now uploads on WebGPU at load, as on GL, and drops the pixels once the GPU holds them (`t3_texture.on_update`). Ember Throne at frame 30: 974.7 MB of wasm heap on WebGPU, 392.8 MB now (GL 385.4 MB); the same pictures. Gate tex-pixels-drop (control `CW_TEST_TEX_KEEP_PIXELS=1`).
- **WebGPU's native device reported timestamp queries whenever any feature was requested**.

## v0.95.0 (2026-12-02)

### Added

- **An Upscaler graphics setting with AMD FidelityFX Super Resolution 1** (`cartwheel/quality.h`, `CW_GFX_UPSCALER`: Bicubic or FSR 1): how a Resolution under 100% is scaled up to the output. FSR 1 is two passes at the output's size on GL and WebGPU, ported from three.js r187's FSR1Node (MIT; FSR 1 is AMD's, MIT, notice in `src/render/pipeline_fsr1.c` and NOTICE): EASU, an edge-adaptive upsampling from 12 texels that follows the edges it finds, then RCAS, a contrast-adaptive sharpening limited per pixel (`cw_quality_fsr_sharpness`, in stops, 0.2 by default). They run on the finished scene after its post, before every overlay, so the HUD stays at full resolution. Like Resolution the setting is the player's alone: no preset sets it, a preset keeps its name, Auto never touches it, and the save word keeps it (bit 30; older words read Bicubic). Default Bicubic at 100%: nothing changes until a player picks it, and at 100% neither filter runs. The shell's settings page and the graphics menu show it as an engine row. A game's own `cw_quality_scene_scale` look keeps Bicubic. Debug commands `quality set upscaler bicubic|fsr1`, `quality fsr <sharpness> [denoise]`, `quality fsr_stage full|easu|input`. On the reference GPU at 1920 x 1080, Slop New York's bench route took 32.3 ms of GPU time a frame at 100% and 24.2 ms at 75% with FSR 1 on WebGPU (22.3 with Bicubic), 35.2 and 26.1 ms on GL (24.2 with Bicubic). Sample `fsr1_check`; gate `fsr1` (native and romdev, GL and WebGPU, at 50% and 67%): EASU and RCAS within 2/255 of a CPU version of the same math (`tests/lib/fsr1-ref.mjs`) on 99.9% of the pixels, the HUD panel identical to the 100% frame; plain bilinear, the Bicubic frame, EASU without RCAS and a HUD drawn before the upscale must each fail. Unit case `upscaler` in `unit_quality`.
- **A jitter hook for a later temporal upscaler**: the camera's subpixel jitter (TAA's Halton sequence) is applied when TAA or such an upscaler asks for it (`src/render/fsr1_internal.h`, `cw__upscaler_jitter`, false for every filter now); the pipeline already renders depth and velocity at the scaled size.
- **Occlusion culling from the last frames' depth** (`PostProcess.occlusion_cull`, WebGPU, off by default): after the scene draws, two small passes reduce its depth to a 160 x 90 grid of the farthest depth over each 12 x 12 pixels (at 1080p, about 0.1 ms on an RX 7600M XT), read back a frame or two later and handed to three.c (`t3_renderer_set_occlusion`); the view's camera then leaves out an object whose bounding sphere lies wholly behind that grid, allowing for the eye's travel since (past 4 m of travel, or with a grid more than 6 frames old, nothing is culled). Shadows, probes and every other camera draw as before. GL draws as before (its read back would stall the frame). Debug command `occlusion [-1|0|1|2]`, fields `cw.occlusion.tested`, `cw.occlusion.culled`, `cw.occlusion.applied`; `CW_TEST_OCCLUSION`. Gate `occlusion-cull` (vis_city's walk without its VisibilityManager, every frame against the run without culling, about 1,200 of 1,380 tested meshes left out on the last frame; the control culls too much and must differ). The rendering guide, "Occlusion from the last frames' depth".
- `pipeline_test prepass -1|0|1`: the depth prepass forced off or on in a running cart, for timing it against a game's own settings.

### Changed

- **Each shadow cascade draws only the casters whose shadow can fall where it is read**: the light-space box of its slice of the view (widened by the fade margin, the normal bias and the filter's reach), not its whole square (three.c's `t3_external_target.cull_projection`; on the RX 7600M XT a city street's two cascades went from 0.300 to 0.227 ms, a coastal road's three from 2.72 to 2.48 ms). On WebGPU, when every cascade in use is redrawn, one clear of the whole shadow atlas replaces a depth-writing draw over each cascade's quarter (0.38 ms a frame for a two-cascade sun). Debug fields `cw.csm.box_culled`, `cw.csm.caster_draws`; debug command `csm_test` (rect_clear, cull_square, clear_near, cull_shift). Gates `csm-cull` (toon_shading, GL and WebGPU) and `csm-clear` (street_sun, WebGPU), each with a control that must differ.
- **The screen-space passes' G-buffer is written by the scene pass**, as an MRT output beside the colour (the gi materials carry the new "gimrt" part while it is on; three.c's MRT, as three.js r187's SSR example sets `mrt()` on its scene pass), instead of a second draw of the whole scene at half size: with SSR on and SSGI off (SSGI's diffuse colour stays a draw of its own, and its normals with it), where three.c can (GLES 3, a core WebGPU device; WebGPU and GL resolve it with MSAA) and the frame is not a split screen drawn in one pass, elsewhere drawn on its own as before. The screen-space passes read a half-size copy of it. A mesh without the part now hides the surface behind it in the G-buffer as it does in the picture. Debug fields `gi.mrt_passes`, `gi.gbuf_draws`; `CW_TEST_GI_MRT=0` draws it on its own. Gate gi-mrt (gi_room on GL and WebGPU: no G-buffer draw, the picture within 1% of the old way's; controls: the old way counts draws, the room without SSR passes the bound). Program tables: a game with SSR or SSGI needs the `_gimrt` states of its gi materials (`tools/programs.mjs` surveys them); the samples' tables regenerated (gi_room, custom_surface and cw_samples with those states, the rest for the new extension's stamp).
- **SSGI's diffuse colour is written by the scene pass too**, as a second MRT output beside the G-buffer (the gi materials carry the new "gimrta" part in place of "gimrt" while SSGI is on), so with SSR or SSGI on no game draws its scene again for them where three.c can take the attachments. A split screen drawn in one pass now writes them as well: the attachments are the scene target's size, each view writes its rectangle (a later view drawn view by view keeps the views before it) and each view's half-size copies are read from its rectangle. On WebGPU they are cleared first where the scene pass loads its colour (a backdrop blended in before it). `gi.gbuf_draws` counts the diffuse colour's draws of their own too. Gate gi-mrt now runs gi_room on Ultra (SSR and SSGI) and with SSR alone (`GI_SSGI=0`, new), and checks SSGI ran by the old way's draw count. Program tables: a game with SSGI needs the `_gimrta` states of its gi materials (`tools/programs.mjs` surveys them); gi_room's and cw_samples' tables gain them, the others are regenerated for the gi extensions' stamp.
- Gate hud-determinism: samples/arena_game (a moving player, physics, text on screen) run four times on romdev and four times natively gives the same picture and debug fields byte for byte; controls: a run a frame shorter differs, a one-level change of one pixel is seen.
- three.c v0.187.29 (was 0.187.27 in v0.94.4: occlusion culling from an earlier frame's depth, MRT outputs, caster culling by a depth render's box, extension values by slot, 3D textures, and its per-draw work done once: render-item caches, extension uniforms set when changed).

## v0.94.4 (2026-12-02)

### Changed

- **A view's run brings the scene's world matrices up to date once**, then every render of the scene in it (the sun's cascades, the shadow atlas's tiles, the G-buffer, the scene) draws them as they stand instead of walking the whole scene to update them again: one walk a view instead of five to seven. A city of 21,600 meshes on WebGPU: 28.7 to 25.0 ms of CPU a frame (three paired rounds on an RX 7600 class GPU), the same picture. A pass that moves something of the scene updates what it moved, as the later views of a split screen already did; `CW_TEST_WORLD_EACH_RENDER=1` lets each render update it, as before.

## v0.94.3 (2026-12-02)

### Added

- **`ed64s <base64>,<base64>,...`**: an editor debug command that runs several base64-encoded command lines in order in one request and replies `{results:[...]}`, one reply per line, as `CW_DEBUG_CMDS` runs a native script. A host that posts one request a frame (romdev's mailbox holds 4096 bytes a request) builds a level in tens of requests instead of one per line.

### Changed

- **tools/run-cart.mjs on romdev sends pointer, touch and wheel input as one input sequence**: each mouse or finger slot change and the wheel are steps of no frames before the entry's pad, in calls of at most 150 frames, as pad-only scripts already went. Only scripts with `@N` start requests still take a call per entry. Ten pointer gates on romdev (action2d, action2d-keys, ui-mouse, editor-mouse, input-pointer, shell-touch, shell-touch-pause, shell-mouse, shell-cpu-seats-touch, board-kit-pointer) pass with their controls differing in 273 requests for all 20 runs; action2d alone took about 1,290 a run.
- **Every script that talks to romdev counts its requests**: `tools/lib/romdev-watch.mjs` (loaded by `tools/lib/romdev-url.mjs`, which `tools/run-cart.mjs` now takes its server from, `ROMDEV_PORT` included) prints `romdev calls: N` at the end of a run and passes romdev's first `floodWarning` (a session that loops) on to stderr as `romdev: ...`. `tests/gate.mjs` adds up its run-cart and tool-gate children's counts and prints the total and the first warning at the end.
- **tests/editor-level.mjs** sends the level's 620 editor lines to the editor cart on romdev with `ed64s` in 13 requests (19 a run, was about 640); the exported level is the same bytes. Control: `CW_TEST_EDLEVEL_ROMDEV_DROP=1` (the script without one coin) exports a different level.

## v0.94.2 (2026-12-02)

### Changed

- **Less CPU each frame in big scenes** (a city of 21,600 meshes, 19,000 of them small instanced meshes, went from 34.2 to 27.0 ms of CPU a frame on WebGPU in a wasmcart host on an RX 7600 class GPU; the picture is the same to the bit at fixed frames):
  - **The gi part's tagging** (reflection probes, the probe grid, SSR and SSGI): every frame it walked the whole scene and split every material's extension name several times, with a `getenv` per material. A material's verdict is now kept by extension id, and the gi pass lists the scene's meshes once, again only when the scene's structure moves (`t3_graph_version`), looking at a mesh again only when its materials or their extensions change (a swapped-in material and an extension change are still tagged on the next frame). The G-buffer draw no longer tags the scene a second time, hides what it leaves out from that list instead of walking the scene again (`CW_TEST_GBUF_WALK=1` walks, as before), and switches each material to its G-buffer program and back by extension id instead of composing and looking up the name. Gates shading-cache, shading-cache-gi and shading-cache-index (controls `CW_TEST_SHADING_NO_SPLIT_CACHE=1`, `CW_TEST_GI_TAG_NO_MEMO=1`, `CW_TEST_GI_TAG_WALK=1`).
  - **The lights pass brings the scene's world matrices up to date once a view**, then draws the sun's cascades and the shadow atlas's tiles without each render walking the whole scene to update them again (five walks a view in a scene with four cascades; `CW_TEST_LIGHTS_SCENE_UPDATES=1` lets each render update it, as before).
  - **`cw_shading_has`** splits an extension name once per extension id, not on every call.
  - **The clustered lighting pass's scene index** (every light and mesh) is built again only when the scene's structure moves, not every frame; material swaps and extension changes are still followed by its per-mesh check. The `lighting` debug command reports `index_builds`. Gate lighting-index (control `CW_TEST_LIGHTS_REINDEX=1`).

## v0.94.1 (2026-12-02)

### Fixed

- **`tests/gate.mjs` died on a gate with no host left to run it**: a gate whose `hosts` is romdev alone, in a tree whose app has no dual cart (`build/cart-wgpu/carts/<app>.wasc`; only `build/native` current, or a cart build that failed or was skipped for one game), ran nothing, and the run threw "Cannot read properties of undefined (reading 'shot')", losing every gate after it. Such a gate now fails, named: `FAIL <gate>: no host can run it (its hosts [...]; romdev needs build/cart-wgpu/carts/<app>.wasc)`, and the gates after it run; a gate left with no run to judge fails with "no run to compare against" instead of throwing. The note for a dropped romdev leg names the missing cart. Gate `gate-romdev-only` gains a romdev-only gate with no cart; its new control, `CW_TEST_GATE_NO_HOST_CHECK=1` (no check, as before), must fail.
- **`tools/run-cart.mjs` never stopped a native run stuck inside one frame**: at `CW_RUN_TIMEOUT_MS` the app got SIGTERM alone, which the engine catches to set the quit flag its frame loop reads, so an app spinning inside a frame never exited and the run (and a gate run or pool job around it) waited forever. The app now gets SIGTERM at the timeout and SIGKILL `CW_RUN_KILL_GRACE_MS` later (default 5 s), and the run fails as "timed out", saying when it had to be killed. A run-cart stopped from outside also ends its native app while it runs now (the run no longer blocks the signal handler). Gate `run-cart-timeout` (no GPU: a stand-in app that catches SIGTERM as the engine does and spins); its control, `CW_TEST_RUNCART_TERM_ONLY=1` (SIGTERM alone, as before), must hang.

## v0.94.0 (2026-12-01)

### Added

- **three.c v0.187.27**: three.js r187's geometry builders: `Path`, `Shape` and `ShapeUtils`, `Earcut` triangulation, `ShapeGeometry` (`t3_shape_geometry_new`), `ExtrudeGeometry` with depth, steps, bevels, holes, world uvs and cap / side groups (`t3_extrude_geometry_new`, `t3_extrude_options`; `extrudePath` not yet) and `CapsuleGeometry` (`t3_capsule_geometry_new`), computed in doubles as three.js computes them (21 cases held to three.js r187 within 1e-5 in three.c's tests).
- **Geometry attributes read by name, per vertex and per instance** (three.c v0.187.27): shading code of a game's own (a surface or an extension) that reads TSL `attribute( name, type )` on a name outside three.c's own slots binds the geometry's attribute of that name (`t3_geometry_set_named_attribute` on the mesh's geometry); one made with `t3_instanced_buffer_attribute_new` on an `InstancedMesh`'s geometry is stepped per instance. Give `attribute()` its type (float, vec2, vec3 or vec4) for the program table's capture. A draw whose geometry lacks one is skipped and reported. The rendering guide, "Program tables".

### Fixed

- **TSL `cameraPosition` in a surface or extension** (three.c v0.187.27): the program table's capture stopped on it unless the state had transmission; it is now there in every program.
- **A cone (a cylinder with a zero radius) has no zero-area tip triangles** (three.c v0.187.27, as r187's ConeGeometry: a 12-segment cone is 24 triangles, was 36). An unbaked CSGCylinder3D with `cone` set previews with the smaller mesh; bakes (cwcsg) are unchanged, and the engine's other cylinders have two radii.

### Changed

- three.c v0.187.27. No program table changes: the engine's table and the samples' shared table (319 states) regenerate byte for byte.

## v0.93.1 (2026-11-30)

### Fixed

- **`tests/gate.mjs` died on a gate whose `hosts` is romdev alone** when run without `--hosts romdev` (a games repository's gate file run whole, with its romdev-only tooltip gates): the reference was the native run alone, so such a gate threw "Cannot read properties of undefined (reading 'shot')" and every gate after it was never run. With no native run the first host that ran is the reference: its frame and state are checked and its `expect` judged, the control runs on that host (the gate's `env` and `controlEnv` sent as the cart's env request), and only the comparisons against the native run are left out. Gate `gate-romdev-only` (no GPU: a stand-in for `tools/run-cart.mjs`, `CW_TEST_RUN_CART`) runs four romdev-only gates in one file: a pass, a failed expectation, a control nothing can tell apart and a gate after them; its control, `CW_TEST_GATE_NATIVE_REF=1` (the native run alone as the reference, as before), must fail.

## v0.93.0 (2026-11-29)

### Fixed

- **Water3D's planar reflection strobed on a swell** (the water guide, "Reflections that meet what stands in the water"). Each pixel reads the reflection moved by its own height over the mirror height (v0.89), and on a steep storm swell a trough metres under that height read over the reflection's horizon, into the clipped part of the target under the mirror plane (the clear colour, dark), or onto the horizon row, smearing a distant island's thin reflection over the trough. The mirror height also jumped from frame to frame as the view's axis met a crest and then the trough behind it, and with it every read: big dark patches on the far water came and went from one frame to the next (7 flashes a second over a sixth of the picture in a storm race), and on a calm day the reflections of far boards and buildings flickered as streaks (4 a second). Now a read moves toward the horizon at the full rate for a quarter of the pixel's distance under it, then eases, and never comes closer than half that distance (what lies near the reflection's horizon is far, and far things do not move with the water's height); water drawn over the horizon reads the row under it; and the mirror height, per camera, follows the water where the view looks but takes in any change faster than 4 m/s over 0.2 s (snapped on a camera's first frame and on a cut), so what stands at the line still meets its reflection. The reflection keeps its sharpness and its move by height near the line. At High on the reference GPU, paired rounds against v0.92.0 in `fx_boom_water`: +0.07 ms on WebGPU and on GL (0.7 %). `CW_TEST_WATER_REFL_HORIZON=0` draws the reflection as before (the gates' control).
- **GL: a texture resource whose `color_space` the game changed after the load drew in the old one** (`cartwheel/resource.h`, `cw_res_texture`). On GL the texels went up at the load in an sRGB or a linear format, and a PNG loaded as data and then set to sRGB on the loaded texture drew washed out, lighter than on WebGPU, where three.c uploads at the first draw in the colour space the texture has then. GL now reads such a texture back and uploads it again in its new format at the next frame (uncompressed textures; a KTX2 keeps its file's colour space). `samples/texture_color` quads 5 and 6 (data to sRGB, sRGB to none) draw 128 and 188 on both backends; gate `texture-color` holds them on GL and WebGPU, and gate `texture-color-late` its GL control (`CW_TEST_TEX_LATE_COLOR=0`, the texels left as they went up, must fail). `cw_res_texture_set_srgb` before the load stays the way to say it.
- **A Water3D with `ripple_cells` 0 drew black.** With no ripple grid built its size reached the surface's program as 0, which divided by it before masking the grid out: NaN, which no mask removes. The size is 1 m when there is no grid (`CW_TEST_WATER_RIPPLE_ZERO=1`, the old size, is the gates' control).

### Added

- Sample `water_storm`: a chase camera 2.6 m over four steep Gerstner waves summing to 5.1 m under an overcast sky dome (the ProceduralSky lights it and draws no background); `WATER_STORM_SCENE=calm` is a calm day with bright yellow boards standing on the water.
- Gate `water-storm-flash` (GL and WebGPU through romdev, High): ten seconds of the storm sea pass the photosensitive flash rules and twenty of the calm one pass them held to 2 flashes a second with the planar reflection drawn and the water lit with no ripple grid. Controls: the reflection as before fails the flash rules in both scenes on both backends, and the grid size 0 draws the water black.
- `tools/flash-check.mjs --cart <path>`: another build of the cart on romdev.

### Changed

- Every water sample's program tables (cw_samples, hidden_vis, runtime_nodes, water_contact, waterline) drawn again: the surface's program reads the view's projection for the reflection's horizon. A game's tables with Water3D need regenerating.

## v0.92.0 (2026-11-29)

### Added

- **Where nodes are on the picture: the `screen` debug command** (the debug channel guide, "Where nodes are on the picture"). `screen <node> [<node>...] [view=<i>]` gives each node's box `{x, y, w, h, cx, cy, visible}` in the window's drawable pixels (the picture a host captures) and in canvas pixels: a Node3D's visible meshes (each instance of an instanced mesh) as a world box projected through its view's camera as it last drew, a Control's global rectangle, a Node2D's point. Nodes are named as `get` names them or by a bare name. The reply describes the frame drawn before the request (`drawn_frame`). In split screen a node is boxed in view 0 or `view=<i>`, and lists its box in every view.
- `screen watch <node>[@<view>] ...` boxes up to 16 nodes at the end of every frame into the debug field `screen.box` (8 floats a node: x, y, w, h, cx, cy, visible, view), with `screen.n` and `screen.frame`: a host reading fields after a frame gets that frame's boxes with no request a frame (romdev's `frame({op:'video'})` sidecar for a tutorial's arrows and highlights). `screen watch off` stops.
- Sample `screen_track` (a piece circling a board, a sliding card, a still decoy; `ST_MODE=split`) and gate `screen-track` (GL and WebGPU through romdev): the boxes hold the moving piece's and card's pixels on the captured frames, one view and split; the wrong node, an offset box and a stale box must fail.

## v0.91.0 (2026-11-28)

### Added

- **Sharp crossing meshes at High** (Water3D `refraction_sharp`, `cartwheel/water.h`, the water guide, "A sharp outline under the line at High"): the meshes that cross the surface (a craft, a rider's legs, a buoy, a post: a mesh or skinned mesh whose bounding sphere reaches from the swell's lowest point to the refraction's clip, with a bounding radius up to `refraction_sharp` metres, 8 by default, its children with it) are left out of the half-view planar refraction and drawn into a colour and depth target of their own at the view's size, from the same camera and lit as that render lit the scene (three.c's `t3_renderer_render_objects_lit`). The surface reads the nearer of the two at each point, the second only inside the rectangle those meshes cover. A hull's stern and a rider's legs no longer step or stripe under the line at High, while the floor and the rest under the water stay at half the view. Against v0.90.0 at High on the reference GPU, paired rounds: +0.49 ms (WebGPU) and +0.58 ms (GL) in a night harbour race, +0.63 ms and +0.61 ms in `fx_boom_water`; SCREEN costs about 4.4 ms more in the same race. Gate `water-contact-edge` holds it at four swell phases on GL and WebGPU.
- `cw_water_stats.refraction_sharp` (the meshes the last surface drew so).
- Gate `gate-webgpu-axis` (below); its control, tool gates left out of the WebGPU axis as before (`CW_TEST_GATE_SCRIPT_SKIP=1`), must fail.

### Fixed

- **`tests/gate.mjs` ran no tool gate on WebGPU, in silence**: with `--gpu webgpu` every gate with a `script` was left out (a run of one passed having run nothing), and a native `--gpu both` ran the GL axis alone. A tool gate asked to run on WebGPU now runs with the backend argument it takes (`--gpus webgpu` or `--gpu webgpu`, from its source or its entry's `gpuArg`); one that takes neither fails, named, unless its entry says `"webgpu": false` (said as skipped, not counted). A native `--gpu both` runs the WebGPU axis after the GL one.

### Changed

- At High (PLANAR, `refraction_scale` under 1) `refraction_sharp` is on by default; 0 turns it off. Off in split screen drawn in one pass and at Ultra (the refraction is the whole view there).
- Gate `water-contact`: P2 (the fade under the line) is read across the shin's middle half, not its three middle columns, where a cylinder's light turns: clear water's fade read 76 cm through the planar refraction and 44 cm through SCREEN with the same profile, and now reads 63.0 and 61.8 cm; a new check holds the two within 5 cm, its control the old three-column read (76.0 against 44.4 cm), which must fail. On the middle half coastal water's `see_through` 0.2 fades over 24 cm in a trough, short of the 25 to 60 cm range, so the guide's coastal pick is 0.24.
- Gate `water-contact-edge` holds High as it ships; its control is the shin left in the half-view planar refraction (`CW_TEST_WATER_SHARP=0`), which must fail.
- Every water sample's program tables (cw_samples, hidden_vis, runtime_nodes, water_contact, waterline) drawn again: the surface's program reads the second target. A game's tables with Water3D need regenerating.

## v0.90.0 (2026-11-28)

### Added

- **`refraction_mode` SCREEN** (Water3D, `cartwheel/water.h`, the water guide, "A sharp outline under the line"): what shows through the surface can come from a copy of the scene pass's colour and depth at the view's own size instead of a render of its own. The surface is left out of the scene pass and drawn after it by the new `water_screen` pass (OPAQUE, between the scene and the viewmodel) with three.c's `t3_renderer_render_objects_lit`, lit as the scene's render lights it; the transparent queue follows the surface. An object's outline under the line then follows the object instead of the half-view target's texels (a hull's stern no longer steps or stripes at High). It shades everything under the water at the view's size: against the half-view planar refraction at High it costs 1.18 ms (GL) and 0.69 ms (WebGPU) more of the reference GPU in `fx_boom_water`, and about 4.4 ms more in a night harbour race with a seabed under most of the picture (as much as the planar refraction at the whole view), so PLANAR stays the default. SCREEN takes PLANAR for a camera under the water, with `cw_water_refraction_hide`, in split screen drawn in one pass and for a multisampled scene on a compatibility-mode WebGPU device.
- `cw_water_stats.refraction_screen`.
- Gate `water-contact-edge` holds SCREEN at High (the submerged outline's jitter within 0.1 px of the dry outline's at four swell phases, GL and WebGPU) and Ultra as it ships; its control is High's half-view planar refraction, which must fail.

### Changed

- three.c v0.187.26 (`t3_renderer_render_objects_lit`, with its WebGPU test).
- Water3D's refraction does not change at any preset unless `refraction_mode` is set: no program table changes.

## v0.89.0 (2026-11-27)

### Added

- **Collars where things stand in the water** (`cartwheel/water.h`, the water guide, "Collars where things stand in the water"): `cw_water_collar` writes the ring of bubbles real water makes round a leg, a hull or a post where it stands through the surface (about 7 cm round a leg, 13 to 20 cm round a hull, wider with speed; faint round a still object, a meniscus, thick round a moving one and thickest ahead), once a fixed tick while it does. It goes into a layer of its own near the player, the collar layer (`collar_cells` 256 over `collar_size` 10 m: 4 cm cells; off at effects Low), kept round the ripple grid's follow point or `cw_water_collar_follow`'s. The ring is drawn on the water beside the object only: over what shows through the surface in front of it the foam stands back, so the line stays the water's own transparency. Its piled-up water is lit through as a crest's top is (`collar_glow`). Read where the drawn, displaced surface is, so a collar sits where the object pierces a steep crest.
- `refraction_scale` (Water3D): the refraction target's share of the view at High (0.5), twice that at Ultra (at most the whole view), never under the reflection's `resolution_scale` share.
- `cw_water_stats.collar_cells`, `collar_awake`, `collar_foam`.
- Gates `water-contact-edge` (the submerged outline of a slanted shin against its dry outline, row by row at native resolution; control: Ultra's refraction as before) and `water-contact-surface` (P8: an object's reflection meets its base at the line on a swell; P4: the collar brightens the water beside a shin and not the shin; controls: the reflection about the rest level, moved the wrong way, the collar layer not drawn). Sample `water_contact`: `CW_TEST_WC_TILT` (the shin leaning sideways), collars on the shin and the hull (`CW_TEST_WATER_COLLAR=0`: none), debug `wc.collar`, `wc.collar_foam`. `CW_TEST_WC_DECK` (the hull sunk with its deck 0.2 m under a wake). Test switches `CW_TEST_WATER_FOAM_BACK=old`, `CW_TEST_WATER_REFR_SCALE=old`, `CW_TEST_WATER_REFL_SHIFT=0|-1`, `CW_TEST_WATER_COLLAR_DRAW=0`.

### Changed

- **At Ultra the refraction is the whole view** (was 1.5 x `resolution_scale`, 0.75 by default): the outline of what shows under the surface no longer steps with the target's texels (measured: a slanted shin's submerged edge jitters no more than its dry edge, at four swell phases, GL and WebGPU). It costs 0.85 ms more of the reference GPU on GL in `fx_boom_water` at Ultra (95 % 0.79 to 0.91, paired rounds). High keeps half the view: 0.75 of it cost 0.66 ms there and still stepped.
- **The reflection meets what stands in the water on a swell**: the planar reflection is mirrored about the drawn surface where the view looks (where its axis meets the water, within 60 m) instead of the rest level, and each pixel reads it moved by its own height over that. An object riding a crest had its reflection twice the crest's height under it. Calm water is mirrored about the rest level as before. A camera below the rest level in a trough now sees the reflection (it was black there). On a rising flank the gap stays about 1.4 cm.
- **No dark slab where foam meets a submerged hull**: foam stands back over an object only where it meets the surface (none over its first 10 cm, then back with the depth, half by 14 cm and nearly all by 27 cm, with no edge), and the object's mask fades over at least a texel of the refraction at its outline. Before, a wake's foam stood back over anything visible under the surface down to 35 cm, which cut a dark, hard-edged slab out of it over a stern riding low (measured: P9, a dark deck 0.2 m down under a wake keeps 0.95 of the open water's foam brightness with 3.5 % of its pixels cut out; the v0.87 rule, `CW_TEST_WATER_FOAM_BACK=old`, cut out 13.3 %). At High the deck's submerged outline still steps with the half-view refraction's texels.
- GL High costs 0.09 ms more of the reference GPU in `fx_boom_water` than v0.88.0 (95 % 0.03 to 0.14, paired rounds).
- Gate `water-contact`: clear tropical water's fade (P2) is read with the planar reflection off (the shin's own reflection now meets it at the line and lies down its column, a few per cent of grey that crosses the faint tail of a long fade); `water-default-look`'s reference drawn again (the reflection about the local height, the foam rule and the collar layer move 2.1 % of its pixels over 16 levels; with those three as before, 0.001 %).
- Every water sample's program tables (cw_samples, hidden_vis, runtime_nodes, water_contact, waterline) drawn again.

## v0.88.0 (2026-11-27)

### Fixed

- **GL: a scene with many skinned figures no longer costs about a millisecond of main-thread CPU a frame** (a regression of v0.86.0's three.c v0.187.23): each skinned draw wrote its bone matrices to the uniform ring by itself, a map, an unmap and a fence poll a draw, and with Mesa's glthread each of those waits for the driver thread (a CPU profile: the driver's work moved from its own thread onto the game's, 19 % of the main thread's samples against 11 %). **three.c v0.187.24** packs them after the per-draw blocks of each render call and caster pass, one write each. A third-person scene with 34 animated figures at 1080p (Radeon RX 7600, radeonsi): the frame's CPU time 1.2 ms lower than v0.87.0's in every one of 8 paired rounds (0.9 ms in a second, noisier run), with the old per-draw writes back (`T3_TEST_RING_SLICE_EACH=1`) 0.2 ms. Carts had no such wait (no map, no fences) but made one `glBufferSubData` host call a skinned draw; they now make one a render call (a 19-bone figure: 1200 such calls in 120 frames, now 964).

### Changed

- **three.c v0.187.24: GL's uniform ring is a `GL_DYNAMIC_DRAW` buffer** (radeonsi keeps a `GL_STREAM_DRAW` one in system memory, read over the bus on a discrete card): with the packing above the scene's GL frame takes 0.26 ms less GPU time than v0.87.0's (10 of 10 paired rounds; the scene pass 0.26 ms less), 0.15 ms of it from the buffer's placement (`T3_TEST_RING_STREAM=1`).
- **The GL velocity pass draws the moved meshes as a pass of their own** (three.c's new `t3_renderer_render_objects`) instead of rendering the whole scene with everything else hidden: no scene walk, lights or shadow step for a few draws; about 0.25 ms less CPU a frame in the scene above, the same velocity buffer bit for bit (`CW_TEST_VELOCITY_SCENE_RENDER=1` draws the old way).
- **Terrain scatter cells count as standing still for the velocity pass** (`src/render/velocity.c`, `src/terrain/scatter.c`): the DITHER fade and LOD crossfade rewrite a cell's instance matrices every frame the camera moves, but only rescale each instance where it stands, so the cells take the camera's motion, as the wind's sway does; whole grass and stone cells no longer go through the velocity draw. The GL velocity pass in the scene above: 0.40 ms (v0.87.0) to 0.31 ms with all of this, 0.36 ms with scatter writes counted as motion (`CW_TEST_VELOCITY_SCALE_ONLY=0`). WebGPU unchanged (0.10 ms).

- **GL particles simulate without transform feedback** (`src/fx/particles3d.c`, `cartwheel/particles.h`): each step is one triangle over the system's state, a fragment a particle, from one pair of RGBA32F state textures into the other, and the draws, the sort, trails and `gpu_stats` read the state from those textures (no scatter pass any more). A transform feedback session a system and step cost the GPU a flush each on some drivers, and putting several systems' steps into one session is not reliable on every driver (on radeonsi each system's state landed at the start of the buffer). Same alive counts as before and as the CPU's emission function on every system of samples/fx_particles and samples/fx_sub_emitters, position sums and the picture as near to the WebGPU simulation's as the transform feedback ones were; 100 000 particles (samples/fx_perf) take the same GPU time. `CW_TEST_PSYS_TF=1` simulates by transform feedback (a control); a GL without float colour targets keeps transform feedback.

### Added

- `cw_particles_stats.sim_feedback` (GL transform feedback sessions last frame) and debug field `fx.feedback` in samples/fx_particles; test `tests/particle-fs-sim.mjs` (gate `particle-fs-sim`): the fragment-pass simulation against the transform feedback one and the WebGPU one, its control a frame early.
- Gate `velocity-objects` also holds the whole-scene velocity render to the moved meshes' own pass, and samples/foliage_field (DITHER fades, a dollying camera) to the meshes drawn with no grass at all (no scatter cell drawn); control `CW_TEST_VELOCITY_SCALE_ONLY=0`.

## v0.87.0 (2026-11-27)

### Changed

- **Where things go into the water, the line is the water's, not a cut** (`cartwheel/water.h`, the water guide, "Seeing what is just under the surface" and "Hulls in the refraction"): the refraction is clipped at the highest the surface reaches (the rest level plus the live swell's summed amplitude and 5 cm) instead of the rest level, so the part of a hull or a leg under a crest is in it and shows through the surface in front of it, where it was cut off at the surface in a pixel; a point the higher clip lets in above the real surface is read as nothing seen. The refraction's offset grows with the water over what it shows (nothing at the line, whole 1 m down), and a bent read that lands on another surface than the straight one, or above the surface, uses the straight one: the picture under the surface joins the object above it without a sideways jump and with no halo. An object seen through the water fades over the light's two-way path, down to it and back up the refracted view ray (`exp(-(z + z / cos t) / (2 see_through))`, as before straight down), its colours absorbed by the water's `clarity` as the floor's are, its tint, blur and the night's dimming (`see_night`, below the first 10 cm) growing from nothing at the line; the crest's light and glow come in with the water over it, and foam (crest foam and lace, soft foam, a wake's) stands back over what shows through (none over the first 10 cm of an object under the surface, back by 35 cm), so foam never hides the contact. Measured in `water_contact` (gate `water-contact`, GL and WebGPU): a shin 1 cm under the line keeps 1.00 to 1.04 of its luminance 1 cm above at the crest, trough, rising and falling (the water before: 2.01 at the crest, the shin cut off); its contrast fades 90 to 10 % over 20.6 cm with `clarity` 2 and `see_through` 0.07, 32 to 36 cm with 5 and 0.2, 70.5 cm with 9 and 0.5; its middle moves under 0.5 cm across the line, with `distortion` 0.1 too (the offset whatever the depth: 1.3 to 3.2 cm). Water with no option set draws differently only at waterlines: `water-default-look`'s reference is drawn again (its pixels moved only at the boat's and crates' waterlines and the submerged crate).

### Added

- **Waterline: where objects meet the water** (`cartwheel/waterline.h`, the `waterline` shading part): one `cw_waterline` per object (a rider, a hull, a wading figure), updated each fixed tick against the water at the object (`cw_waterline_update`: the height at its origin and four points around it, so a hull takes the swell's tilt; `cw_waterline_update_plane` for a game's own water), on the object's materials with what each is made of (`cw_waterline_look`: porosity, shine). Under a high-water mark that rises with the water and falls back at 2 cm a second (kept relative to the object, so a band stays on a craft in the air), and up to `wick x porosity` over it, the surface is wet: Lagarde's albedo factor `mix(1, 0.2, porosity)`, and for a surface that shines a lower roughness and beaded drops with a point of sky light; cloth (shine 0) only darkens. `cw_waterline_soak` wets the whole surface (spray, a fall), drying over 9 s; `cw_waterline_splash` throws the mark up. A meniscus line of sky light at least 1.5 pixels tall sits on the contact, and the part under the surface carries the water floor's caustics (its tile and recipe, faded by clarity, on the faces toward the sun, `cw_waterline_set_sun`), which the water's refraction shows. `cw_waterline_state_of` reports the level, mark, band and soak. Sample `waterline`; gate `waterline` (GL and WebGPU through romdev, a strip down a fabric shin at native scale at four phases of a swell, and the submerged shin from under the water; controls: no part, the mark held at the line).
- `cw_water_caustics` (`cartwheel/water.h`): the caustic tile, its size, clock, strength and sun the surface draws on the floor with, and the floor's recipe, for a part that lights what is under the water the same way.
- Sample `water_contact` (a shin and a hull riding a 2.16 m swell through the surface; `CW_TEST_WC_PHASE`, `CW_TEST_WC_VIEW`, `CW_TEST_WC_NONE`) and gate `water-contact`. Test switches `CW_TEST_WATER_REST_CLIP=1`, `CW_TEST_WATER_CONTACT=old|offset|path` (the look before, for the controls).

## v0.86.0 (2026-11-27)

### Changed

- **The GL velocity pass costs half what it did with many moving meshes** (`src/render/velocity.c`): the moved meshes' previous poses (bone matrices, previous instance matrices) are uploaded in one run before the first draw, each into a texture the engine owns and three.c binds as it is, instead of three.c uploading each mesh's data texture just before that mesh's draw (a texture written while earlier draws may still read it makes some drivers wait for them, every time); the framebuffer of each velocity target with the scene's depth is made once and kept, not attached, checked and detached every frame. The velocity buffer is the same bits. `samples/motion_vectors` with `MV_CROWD=1` (63 meshes in the velocity target: 33 skinned walkers, 13 instanced swarms written every frame, 17 turning meshes) on a Navi 33: GL velocity pass 0.56 to 0.29 ms, frame 1.64 to 1.36 ms; WebGPU unchanged at 0.14 ms.
- **three.c v0.187.23**: on GL the per-draw uniform blocks of every render call and shadow caster pass are slices of a fenced ring buffer instead of an orphaned buffer per call (a split-screen race made 3742 of those stores in 600 frames, now 150 in all, most at load), and each draw's bone matrices and morph influences are slices of a second ring, bound by range, instead of being written into the program's one buffer the draw before may still read.

### Added

- `samples/motion_vectors`: `MV_CROWD=1` (the crowd above) and debug fields `gpu.scene`, `gpu.velocity`, `gpu.frame` (the pipeline's GPU timers).
- Gate `velocity-objects`: natively on GL the crowd's velocity target, read back as floats after the pass (`CW_TEST_VELOCITY_HASH=1`: `cw.velocity.hash`), and the picture equal bit for bit to the way before (`CW_TEST_VELOCITY_LEGACY=1`) at frames 75 and 200; control: camera motion only must change the hash.

## v0.85.0 (2026-11-27)

### Added

- **One GPU-idle wait after loading** (native WebGPU, `src/platform/gpu.c`): the first frame after the start's warm-up, and the first after each loading phase (`cw_loading_begin`), waits for the GPU once at its end, with a limit of 300 s, before the next frame begins. That frame is the first to draw the whole scene; a driver that compiles a shader when its program first draws (lavapipe, on its queue thread) could spend more than a frame's 10 s wait there on a cold shader cache, and the run then ended as a GPU failure a few frames later. The frames after it keep their overlap and their 10 s limit; carts never wait. Debug field `host.gpu.settle_waits` counts the waits. Gate `gpu-settle` (`samples/loading_phase` natively, the warm-up in one frame and spread over frames, a phase loaded in play) expects two; its control `CW_TEST_WGPU_NO_SETTLE=1` sees none and must fail.
- Sample `anim_tree_cost`: what one AnimationTree evaluation costs on a game-sized character with no art (60 bones, 120 tracks a clip, a shooter's graph of synced 2D blend spaces, leans, an arms layer and eleven masked one-shots); `ATC_CROWD`, `ATC_DIVISOR`; debug fields `atc.tree_us`, `atc.tree_us_min`, `atc.param_us`.

### Fixed

- **`cw_animtree_advance` honours the update divisor** (`cartwheel/anim.h`): a tree stepped from the game's own code ran its graph on every call whatever `cw_animtree_set_update_divisor` said, so only the FIXED phase had the level of detail and a game advancing its crowd itself kept it by hand. Now every Nth call runs, with the time of all of them, staggered by slot as in the FIXED phase; the UPDATE phase does the same. `unit_anim`: 24 calls at divisor 4 run 6 times and land where full rate does; control: the old advance (a test seam) runs all 24.
- **A TerrainScatter3D mesh swapped on a live layer is drawn** (`cartwheel/terrain.h`): setting `mesh` re-added the layer with the parts loaded for the first mesh, so the swap did nothing (curved grass blades set at run time stayed flat cards). The parts are released when the mesh changes; the new mesh is drawn in the same places. `unit_terrain` `scatter_mesh_swap` (two glTF blades made in the test, the swap applied the same tick and by the next fixed tick); control: the old cache (a test seam) still draws the first mesh.
- `cw_input_set_actions` releases what a seat's devices hold too; a bot sharing a seat with a pad sets its own actions with `cw_input_set_action` (`cartwheel/input.h`, the input guide).

### Docs

- **Animation guide, cost of a tree**: measured on a game-sized character (`anim_tree_cost`, and a real game's soldiers of that shape on the same machine): 30 to 40 us an evaluation natively on a Ryzen 7 8745HS, 58 to 86 us as a release cart, against the 9 us of the 22-bone two-clip lifter; the cost follows bone tracks times clips with weight, and a MANUAL tree stepped from `fixed_update` makes its model's IK modifiers solve twice a tick. The divisor section says it now applies to `cw_animtree_advance`.
- The terrain guide and the `mesh` property say a mesh set on a live layer swaps at once; the app-platform guide describes the settle wait after loading.

## v0.84.1 (2026-11-26)

### Fixed

- **`tools/programs.mjs --carts` ran no survey**: building its run list threw "Cannot access 'runs' before initialization" (the preset switches, gate runs and player runs were pushed to the per-scene list before it existed; they go on the base list, which each `--scene` then repeats).
- **`--carts` from a game checkout finds the game**: with no `--build` and no `CW_PROJECT_ROOT`, the project is the nearest directory at or above the working directory with a build (`build/cart-wgpu/carts`, `build/cart-wgpu/apps` or `build/native/apps`), looking no higher than the checkout's root. Every `run-cart` it starts is told that project, so the SDK's copy of the tools (`deps/cartwheel-sdk/<target>/tools/`) loads the game's carts, not the SDK's, and `--dry` writes the game's `out/programs-survey.json`. `CW_PROJECT_ROOT` is only an override now. Gate `programs-checkout` (no GPU), whose controls include v0.84.0's `programs.mjs`.
- **Docs**: `cw_shell_desc.menu_update` (`cartwheel/shell.h`) and the game-shell guide say that a test switch read there is read on every title tick, so a cart's `env` request has to come with the load (`tools/run-cart.mjs --env`); romdev refuses one sent after the title has ticked, naming the variable.

## v0.84.0 (2026-11-25)

### Added

- **Card faces from 2D render targets** (`cartwheel/render3d.h`): `cw_target_texture3d(target)` makes a 2D render target (`cw_target_create`) a three.c texture for any material's map, so a deck of card faces, signs or a score board drawn with the 2D renderer needs no SubViewport per face. It is a linear-light copy (alpha kept and divided out, the sRGB curve decoded, rows the way three.c reads a texture's v, upright whichever renderer drew the target), refreshed at the end of every 2D pass into the target and by `cw_target_texture3d_refresh`; it follows `cw_target_resize` and goes with `cw_texture_destroy`. A copy at the target's size and a fullscreen pass per refresh; no program state of its own. Debug fields `render.target_texture3d.refreshes`, `render.target_texture3d.targets`.
- **MeshInstance3D `opacity`** (1 opaque): below 1 the material turns transparent at that opacity, for ghost previews of a move. A primitive's opacity is part of its look (ghosts that look the same share a material); a mesh resource or a procedural mesh gets clones of its materials for the node at their own opacity times the node's, its own back at 1, so games no longer clone three.c materials by hand. The cost is one program state per material state drawn see-through (`+trans`), shared by every ghost of that look. A see-through mesh leaves static batches.
- **The recorded pointer channel** (`cartwheel/input.h`): `cw_input_pointer()` is the pointer per tick in `fixed_update` (present, down, pressed, released, touch, secondary, position in 1/16 pixel steps), and with `cw_input_pointer_channel(true)` it is recorded, replayed and hashed with the actions (recording format version 2), and the shell's menus answer taps from it, so a match won with clicks replays exactly. Off (the default) the hashes and recordings are byte for byte as before (version 1); every recording, version 1 or 2, replays. Gate control `CW_TEST_POINTER_UNRECORDED=1`.
- **Title items in the game shell** (`cartwheel/shell.h`): `cw_shell_desc.title_items` (up to two, between Play and Settings: Credits, How to play), `title_item` and `draw_page`, mirroring `pause_items`. Choosing one opens a page of the game's (screen `CW_SHELL_PAGE`, `cw_shell_page`, debug field `shell.page`); Back, accept or a tap returns to the title on the item. `cw_shell_set_title_items` changes them.
- **`cw_shell_desc.menu_update`**: runs on every tick the menus own (loading, title, join, a title page, pause, settings, "Starting..."), in a scene app too, where the paused tree calls no app `fixed_update` outside play. A test's or an autopilot's start goes here; the shell header now states the pause rule. `samples/hex_board` takes `HEX_BOARD_SEATS` there.
- `tools/programs.mjs`: `--scenes` splits a list at semicolons when it has one, so values keep their commas (`'HEX_BOARD_SEATS=-1,0,1,2;-2,-2'`), and `--scene NAME=value` (repeatable) is one run with the whole value; both apply to `--carts` surveys. `--carts` run from inside a game's checkout finds the project and its app list (`build/native`, else `build/cart-wgpu`, which a cart build now writes) with no `--build`.
- Sample `board_kit` (a scene app: cards with 2D faces turned by clicks, ghost pieces, title pages, a test start in `menu_update`, a `replay` request). Gates `board-kit-test-start`, `shell-title-items`, `board-kit-card`, `board-kit-ghost`, `board-kit-pointer` (GL and WebGPU), `unit-input-pointer` and `programs-args`, each with a control that fails: the start made from `fixed_update`, no title items, cards with a plain material, ghosts left opaque, the pointer left out of the recording, and the v0.83 argument parsing and project lookup.
- **Colour or data for a texture resource** (`cartwheel/resource.h`): `cw_res_texture_set_srgb(path, srgb)`, called before an image file's first load, makes its texture resource colour (sRGB, decoded to linear light when sampled: albedo, emissive, sprite, card and UI art) or data, over what the file says, for the path's life and its hot reloads. Before, only a glTF could (its material slot decides, unchanged), so a game's own PNG or JPEG colour art loaded as data and drew washed out on GL and WebGPU. It returns false and changes nothing when the texture is already loaded, or claimed, the other way. The default is unchanged (as three.js r187: PNG and JPEG data, KTX2 what its DFD says, which `cwpack` sets from `texture.color`, sRGB by default), so no game's look moves until it calls this; a game that brightened or darkened colour art by hand to make up for it drops that when it does. Guide [Resources](docs/guides/resources.md#what-the-formats-buy).
- **MCTS margin reward** (`cartwheel/search.h`): `cw_search_options.reward` = `CW_SEARCH_REWARD_MARGIN`, the new default, scores a playout for each player as a logistic of its lead over the best other player, `1 / (1 + e^(-lead / reward_scale))`, `reward_scale` in `evaluate`'s units (default 4). `CW_SEARCH_REWARD_PLACE` keeps the old reward, each player's place between the lowest and highest score, under which the last of three or four players and the one behind of two scores 0 whatever it does, so a CPU that fell behind played at random. The default comes from measurement on the test dice game (a race to 20, 4000 nodes a move): head to head the margin is even with the place at two players and stronger at three (one margin seat 300 wins of a fair 240, one place seat 202) and four (287 against 192); against random seats both win the same; a seat 30 points behind with no way to win picks the move that closes the gap most in 17 to 18 of 20 searches on the margin and 0 on the place. Scales 8, 16 and 32 were each worse somewhere (scale 8 lost 2-player games to random seats). Searches that did not set `reward` now play differently. Guide [Game-tree search](docs/guides/game-search.md#the-mcts-reward).
- Sample `texture_color` and gate `texture-color` (GL and WebGPU): five quads of the same flat grey read back on screen, a plain PNG (data), the same PNG after `cw_res_texture_set_srgb` (colour), and `cwpack` KTX2 with `texture.color = srgb`, `linear` and unset (colour, data, colour), each texture's colour space and its drawn value checked; control: the PNG loaded without the call, which must fail. A KTX2 from `cwpack` with `texture.color = srgb` already loaded as sRGB on both backends (drawn 128 on GL and WebGPU in a cart, unchanged by this release); the gate now holds it. Gate `unit-resource` checks the colour spaces and the call's refusals; `unit-search` checks the default reward, the seat behind closing the gap on the margin and not on the place, and logs the head-to-head numbers; its control (`CW_TEST_SEARCH_WEAK=1`) runs the seat behind on the place reward, which must fail.

### Fixed

- Grass no longer fights for the depth test at its LOD crossfade. Since v0.76.2, TerrainScatter3D's `fade_mode = DITHER`
  crossfaded each instance by growing the next LOD in inside it and then shrinking the old one away, so through the
  middle of its share of the band both LODs drew it at full size in one place. Two LODs of the built-in GRASS tuft
  share blades a few millimetres apart: they had no depth order, and a meadow's coplanar check found 150 such pairs.
  Each instance is now drawn by one LOD in any frame: at its own point of the band, over its own 0.15 of it, it lowers
  to a fifth of its height (keeping 0.8 of its width), swaps to the next LOD at its lowest and grows back. Keeping the
  width matters: a uniform dip to a fifth drew a tuft's own blades a fifth as far apart, closer than the depth buffer
  tells apart. The swap draws what SHRINK draws: in the crossfade band of samples/foliage_field's meadow the same
  instances a frame as SHRINK (791; the overlap drew 27% more, 267 of them twice), the same instanced draws, the grass
  covering 0.937 of SHRINK's in the band. v0.76.2's grain fix holds: under TAA in a run and a pan the swap adds no
  measurable grain over SHRINK. Test switch `CW_TEST_SCATTER_XFADE=overlap` draws the v0.76.2 crossfade (a control);
  `swap:<dip>[:<share>[:<width share>]]` sets the swap's numbers. The per-instance posing also stops reposing cells
  within an instance's reach of a band every frame (that reach is the screen-door's, CW_TEST_FOLIAGE_PIXEL_DITHER).
- The built-in GRASS tuft is matte (roughness 1, was 0.8): at a glancing angle toward the light its up-bent blades
  took the sky's sheen and a meadow's far grass read pale, almost white.
- A cart's `TITLE`, `DESCRIPTION` or `AUTHOR` (cw_add_app) may hold brackets, an apostrophe or a double quote:
  the cart pack command is VERBATIM, so each argument reaches wasmcart-pack as written. Before, the shell read a quote
  as the start of a string and a bracket as a subshell, and the build failed. samples/hello's title holds brackets and
  its description brackets, an apostrophe and quotes; tests/cart-art.mjs checks they come through byte for byte, that
  the pack command is VERBATIM, and builds a scratch Ninja project whose title, description and author each hold
  ( ) ' and " (control: the same project without VERBATIM fails to build).
- Gate `foliage-xfade` (native and romdev, GL and WebGPU, CI on software rendering): samples/foliage_field reads back
  every drawn instanced mesh each frame (`FOL_XF=1`, debug fields `xfade.double`, `xfade.inst`, `xfade.draws`,
  `xfade.band`, `xfade.area`, `xfade.min_wide`) while the camera runs through the meadow: no instance root in two LODs
  in any frame (control: the overlap); the instances in the band within 1% of SHRINK's (control: the overlap, over 5%
  more); every instance and the instanced draws within 1% and 10% of SHRINK's; the grass covering over 0.9 of SHRINK's
  in the band (control: shrinking to nothing across it); no instance narrower than 0.79 of `scale_min` (control: the
  same dip made uniform); on a real GPU the field scene's GPU time with DITHER within 5% and 0.1 ms of SHRINK's.
- The cinematic director (`cartwheel/director.h`) no longer counts its ease back to the game's camera as shake: `dir.reversals` (`CW_DIR_M_REVERSALS`) counted a turn in the camera's path during `cw_director_release`, where the ease blends in the game camera's own motion (one count at the end of a scene in Ember Throne's welcome). The count is of the director's shots now (the header says so); the shake gates' controls (handheld noise during a shot) still fail.

## v0.83.1 (2026-11-25)

### Fixed

- **Main CI green again.** Gate native-pads expects eight seats in `players.jump_jp` and `players.axis` (`CW_INPUT_MAX_PLAYERS` is 8 since v0.79.0). The engine is v0.83.0's.

## v0.83.0 (2026-11-25)

### Added

- **Story** (`cartwheel/story.h`, new guide [Story, voice and cinematics](docs/guides/story-voice-director.md)): scenes of spoken lines, choices on a pad, flags and stats that change what comes next, barks and banter over gameplay, subtitles, skip and save points. A story is a text script (`cast`, `stat`, `flag`, `scene` with `say`, `aside`, `choice` / `option`, `if` / `elif` / `else` on flags, stats and scenes seen joined by `and` and `or`, `set`, `add`, `wait`, `shot`, `emit`, `goto`, `call`, `save`; `pool` of `line`s with `cooldown`, `once`, `priority` and conditions) compiled ahead of time by `tools/story-compile.mjs` into a `.cwstory` asset or a C array (`--c`), with `--lines` for the voices and `--check` for CI; errors name the line. The runtime (`cw_story_new`, `cw_story_play`, `cw_story_tick`, `cw_story_draw`) runs on the fixed tick from the input snapshot: lines end with their voice (the pack's length, never the mixer) or a reading time, advance ends one early, holding skip 0.8 s skips the scene (every flag, stat, emit and shot beat still runs and each choice takes its default, so the state is the defaults played through), choices wait or take their default on a timeout. `cw_story_bark(st, pool)` plays a pool's line as an aside over play: never the line it said last, the one said longest ago first, cooldowns, once-lines saved, priorities, never over a scene's line. Saves are named entries (`cw_story_save` / `cw_story_load`, `cw_story_resume_scene`): adding or reordering flags keeps a save. Subtitles at the readable floor with the speaker's colour, the choice menu, a skip prompt that names no button. Debug fields `story.*`.
- **Speech** (`cartwheel/speech.h`): voiced lines generated ahead of time, faces that speak them. `tools/speech-bake.mjs` voices a story's lines with Kokoro-82M run from node by kokoro-js on the CPU (no Python), cached by voice, speed and text, `--asr` transcribing each take back with Whisper to list any line not heard as written, `--tone` a synthetic stand-in; it packs one `.cwspeech` per game: IMA ADPCM audio and each line's mouth (how open and what shape, 100 times a second) under the key the story computes (FNV-1a of "cast|text"). `cw_speech_play` on its own `speech` bus, `cw_speech_mouth(sp, key, t, &open, &shape)` by time (the same on every host, with or without sound), `cw_speech_duck` for the music, `cw_speech_settings` for Voices and Subtitles rows in the shell's Settings. `cw_face` drives a glTF character's morph targets by name (ARKit, VRM and plain names found by default, `cw_face_map` for others): the jaw with the sound, round or wide by its shape, six emotions eased in (a channel the model lacks lends its weight to a near one), blinks on a seed; `cw_speech_drive_faces` gives the speaking cast member the line's mouth and emotion each tick. Debug fields `speech.*`, `face.*`.
- **Cinematic director** (`cartwheel/director.h`): shots by type and subjects (wide, establish, two, over the shoulder, medium close-up, close-up, push, react, insert, hero, whip, top, release) solved against the game's subjects (eyes, chest, feet, facing, hands) and its world (a ray callback) every frame, ported from keyholder's director (MIT, see NOTICE). Candidates are scored for a clear view of the face, the face toward the lens, nobody's head, hair or body across the line to it, the subject's own hands off it, nothing solid in front of the lens, the face in frame and near the middle, the 180-degree line and cut variety; while a shot runs it is scored again every frame, a placement someone is about to walk into (everyone moved on by their speed) is changed by a cut before they cross, and a close-up with no clean placement steps back to a medium close-up or a wide. The camera never shakes: no handheld noise or roll, every move eased; `cw_director_release` eases back to the game's camera. `cw_director_cut_story` takes a story's shot beats. Measures for gates (`cw_director_measure`, debug fields `dir.*`): frames something blocked the face, close-up frames on the back of a head, frames the face left the picture, and shake (motion turning back on itself faster than 5 Hz).
- Samples `story_scene` (a voiced scene on the pad with faces, subtitles, choices and the director's shots), `speech_face` (a close-up speaking every line with each emotion) and `director_shots` (every shot type, a passer-by walking through a close-up, the walls).
- Gates `unit-story` (every path of the sample's scene, the timeout default, a skip ending in the defaults' state, pools, saves, malformed data refused, a speech pack's lengths and mouth; control: pools that may repeat), `unit-director` and `unit-director-shake` (each shot type framed, a passer-by, a turn away, a raised hand's insert, the 180-degree line, a release; controls: no solving, and 1 cm of handheld noise), `story-scene` (control: another option), `story-skip` (control: a half-second hold), `story-barks` (control: repeats allowed), `speech-face` (the jaw follows the voice, joy smiles, surprise lifts the brows; control: the face never driven), `director-shots` (control: no solving, where the passer-by crosses the close-up), `director-shake` (control: handheld noise), all on GL and WebGPU; `story-tools` (no GPU: the committed outputs current, errors refused at their line, pack keys, ADPCM within 3%; control: a changed script fails `--check`).

### Fixed

- **Gate unit-input passes in a cart** (GL and WebGPU on romdev; it failed 21 touch-control checks in every cart since v0.50.0, unseen because CI runs it natively only). In a cart the host draws the on-screen pad and the engine's touch controls are off unless the gate switch `CW_TEST_TOUCH_CONTROLS=1` is set, and the suite ran its touch-control cases in init, where `cw_test_env` answers nothing yet (frame 0), with the gate not setting the switch at all. The touch-control cases now run late (`cw_test_late`), the gate sets the switch, and a new case (touch_host) checks in init what each host does with a touch on a control: native claims it, a cart leaves it to the game as a pointer and draws nothing. unit-input-set-actions runs on the carts too. New gate unit-input-cart-touch runs the suite natively under a cart's touch rule (the gate switch `CW_TEST_CART_TOUCH=1`, native only), so CI, which has no cart host, catches this; its control, the switch off, fails the same 21 checks

## v0.81.0 (2026-11-25)

### Added

- **Game-tree search** (`cartwheel/search.h`, guide: game-search): a computer player for turn-based games over game callbacks (legal moves in a fixed order, apply in place on the search's copy, optional undo, whose turn, terminal, every player's value, an optional state hash, chance outcomes with integer weights or a seeded chance resolver, move priority, a playout policy). Minimax (`CW_SEARCH_MINIMAX`): alpha-beta with iterative deepening, a transposition table keyed by the state hash (the state's bytes by default), the table's move then the game's priority first; two players on `score[me] - score[other]`, three or four players max-n by default or paranoid (`paranoid`); expectimax at chance nodes. MCTS (`CW_SEARCH_MCTS`): open-loop UCT with chance sampled anew every iteration, playouts cut at `playout_depth` and rewarded by each player's place between the lowest and highest score. Greedy (`CW_SEARCH_GREEDY`): one move deep. Up to four players; max or min is chosen per node from `turn()`, so a player may move several times in a row; a chance node is never a decision (out of mistakes, ordering and the root ranking; a root at a pending roll is refused). `cw_search_start`, `cw_search_step(s, ms, nodes)` per tick, `cw_search_result`; `cw_search_run` all at once; `cw_search_start_background` on the job pool's background queue with `cw_search_done`. Work counts in nodes (an apply or an evaluate): the same state, options and seed give the same move however the work is split over ticks and on every host; `time_ms` and a slice's `ms` add wall-clock limits. Difficulty is seeded mistakes (`mistake`, `mistake_spread`: a move from the next best, weighted toward the better) over a real search, plus depth and node caps; `cw_search_level_options` maps the shell's CPU Easy, Normal and Hard. `cw_search_get_stats` (nodes, depth, best before a mistake, the move played) and `cw_search_root_moves` (the ranking). Gate unit-search with control

## v0.79.0 (2026-11-25)

### Added

- **3D picking and projection** (`cartwheel/pick3d.h`, guide: rendering-3d, Picking and projection): which node is under a mouse or finger, and where a 3D point is on the canvas, matching the picture. `cw_camera3d_world_to_screen`, `cw_camera3d_screen_to_world` and `cw_camera3d_screen_ray` for any Camera3D and the rectangle its picture fills; `cw_canvas_views3d` and `cw_canvas_view3d_at` give the canvas's views as the pipeline draws them (split screen included), `cw_subviewport_view3d` a SubViewport's camera and pixels. `cw_pick3d_ray`, `cw_pick3d_screen` and `cw_pick3d_canvas` return the hits nearest first (node, mesh, MultiMesh or InstancedMesh instance, triangle, distance, world point, the triangle's normal) through three.c's raycaster plus a per-instance test, filtered by render layers, a group (a piece of several meshes is one hit), all hits or the nearest, a distance, hidden nodes and an excluded subtree. Picks read the nodes as they stand, so a piece moved this tick is hit where it now is.
- **Orthographic Camera3D**: `projection` PERSPECTIVE (default) or ORTHOGONAL, with `size` the view's height in metres. No program state is added. A VisibleOnScreenNotifier3D tests an orthographic camera's box.
- **Cursors between targets** (`cartwheel/cursor.h`, guide: input, Cursors between targets): a cursor per player (up to 8, all at once) hopping between any set of 2D or 3D spots, or nodes, by stick direction: the nearest target the way held on that player's own picture (a 60 degree cone, ahead plus 2.2 times sideways), a hop on the press and repeats after 18 ticks every 9, an allow rule per player and target, and `cw_cursors_point` for a pointer (a 3D hit on a target node, else the nearest target within a radius). `cw_cursor_hop_select` is the hop alone for a game's own state.
- **Coplanar faces in the engine** (`cartwheel/coplanar.h`, guide: rendering-3d, Coplanar faces): the scan and separation of faces that fight for the depth test, moved in from the example games' shared copy with the same results, as `cw_coplanar_*`; `cw_coplanar_moved_total`, `cw_coplanar_add_moved` and `cw_coplanar_last_ms` replace the copy's globals. New: `cw_coplanar_separate_ex` with `CW_COPLANAR_UNSHARE` gives each mesh drawing a shared geometry its own copy first, so MeshInstance3D primitives laid on each other (squares on a board, cards on a card) are laid apart too.
- `samples/board_pick`: a board with pieces, a card stack and two players' cursors, under a perspective camera, an orthographic camera and in split screen.
- Gates `unit-pick3d`, `board-pick`, `board-pick-ortho`, `board-pick-split`, `board-cursor` and `board-coplanar` (GL and WebGPU), each with a control that fails: a ray moved 60 pixels aside misses the pieces, mirrored sticks land on other squares, an unseparated board fights in 95 of 144 pixels of the top card.
- **Hex grids** (`cartwheel/hex.h`, new guide [Hex grids](docs/guides/hex-grids.md)): a hex is a `cw_axial` (axial q, r; cube s = -q - r). Neighbours and diagonals, distance, the direction toward a hex, rotation about a centre by 60 degree steps, reflection across the q, r or s line, cube rounding and lerp; lines, rings, spirals and `cw_hex_reachable` (every hex within a number of moves through hexes a callback allows: a piece's moves, a connected group); the four offset conventions (odd and even rows or columns) both ways; layouts for pointy and flat hexes of any size (x and y apart) and origin, hex to point and back, corners, and the same on the ground in 3D (`cw_hex_to_world`, `cw_hex_from_world`, `cw_hex_world_corner`: layout x is world X, layout y is world Z). `cw_hex_map` keeps a value per hex for a board of any shape, with keys listed and hashed in one order on every host. Integer math, and the point conversions use only + - * / and rounding. Separate from nav2d's hex tile maps. Gate `unit-hex`: every call against an independent answer (breadth-first distance and reach, the nearest centre by brute force, adjacency, a filter of a box); control: rounding q and r on their own and distance as max(|dq|, |dr|), which must fail.
- **Actions set by the game** (`cartwheel/input.h`): `cw_input_set_actions(player, values, n)` sets a whole seat's actions for the current tick (`cw_input_set_action` one, `cw_input_set_vector` a stick), called in `fixed_update`, so a CPU decides per tick and presses its seat's actions as a pad would. The same queries read them (`just_pressed` against the tick before), and they go into the tick snapshot that is recorded, replayed and hashed: a game with four CPU seats plays through the path people use, and a recorded run with CPUs replays exactly. Outside a tick a set does nothing (false, logged once); during a replay the recording decides (false). Debug field `input.set_calls`. Gate `unit-input-set-actions`: the rules, and three CPU seats beside a pad person recorded and replayed with and without the CPU code running; control: `CW_TEST_SET_UNRECORDED` (the game's sets left out of the recording) loses the CPUs' moves.
- **CPU seats in the game shell** (`cartwheel/shell.h`): `cw_shell_desc.cpu_seats` makes the join screen offer each seat to a CPU at Easy, Normal or Hard: left and right move a frame between seats, up and down step the framed seat (empty, Easy, Normal, Hard), a tap or click on a seat no person holds steps it, a tap elsewhere plays; a person who joins takes an empty seat, else a CPU's. The CPUs set are saved with the settings and come back on their seats. A CPU seat counts in `cw_shell_players` and `cw_shell_seat_taken` and has no device; `cw_shell_seat_cpu(seat, &level)` reports it, `cw_shell_cpu_level_label` names the level, `cw_shell_start_seats(seats, cpu)` starts a match with CPU seats (autopilots, tests); `cw_shell_join_press` gives a CPU's seat to a person when every seat is taken. Debug fields `shell.seat_cpu`, `shell.join_cpu`, `shell.join_cursor`. Gates `shell-cpu-seats` (the pad alone sets two CPUs, plays, quits and finds them saved; control: no up presses) and `shell-cpu-seats-touch` (taps alone; control: no tap on a seat), `unit-shell` (seats, pads and devices of `cw_shell_start_seats`).
- **Hot seats and up to eight seats**: `CW_INPUT_MAX_PLAYERS` is 8 (the wasmcart pad interface stays four pads), and `cw_input_assign_pads(player, pads, devices)` gives a player several pads (`cw_input_player_pads`); a player whose devices change does not see a held button as a new press. The game shell takes `max_players` up to `CW_SHELL_MAX_SEATS` (8) and, with `cw_shell_desc.hot_seats`, offers hot seats: people taking turns on the pads no seat holds. `cw_shell_set_turn(seat)` hands those pads (and the keyboard, mouse and touch when no seat holds them) to the hot seat whose turn it is and to no other; `cw_shell_seat_hot`, `cw_shell_turn`, `CW_SHELL_SEAT_HOT` / `CW_SHELL_SEAT_PAD` for `cw_shell_start_seats`; `seat_names` and `seat_colors` name and colour the seats on the join screen, which draws more than four seats in two rows; a free pad's Start pauses on any turn; a match of more than four seats is one shared view. Debug fields `shell.seat_hot`, `shell.turn`, `shell.join_kind` (was `shell.join_cpu` before this release). Gates `hex-board-hotseat` (eight hot seats on one pad: every seat places in turn, no seat hears a press out of turn, the match replays exactly; control: `CW_TEST_TURN_WRONG_SEAT` routes the pad to the next seat) and `shell-hot-seats` (eight seats set up from one pad; control: no up presses); `unit-input` (pads shared and passed with a button held) and `unit-shell` (turn routing).
- Sample `hex_board`: an eight-seat board game on a hex board (largest connected group wins) for people and CPUs together, using all three: the join screen's CPU seats, CPUs that press the pad's actions with seeded mistakes by level, and a `replay` debug request that replays the match from its own recording. Gate `hex-board-replay` (GL and WebGPU, native and romdev): a pad person against three CPUs, recorded and replayed to the same board, CPU state and input hash; control: `CW_TEST_SET_UNRECORDED`.

### Changed

- **Every app's `input.hash` changes; a game moving its pin to v0.79 updates its stored golden input hashes.** `CW_INPUT_MAX_PLAYERS` goes from 4 to 8 and the input hash covers all eight players' actions, so `input.hash` (and `cw_input_stream_hash`) differs from v0.78 for the same input in every app, with or without more than four players. It still agrees across hosts and between a recording and its replay, and a recording made with four players replays. Arrays a game sizes by `CW_INPUT_MAX_PLAYERS` double.
- A tick's input snapshot is hashed and recorded when the tick ends (the next tick, or the end of the frame's ticks) instead of when it begins, so what the game sets during `fixed_update` is in `cw_input_stream_hash` and the recording. Runs that set nothing record the same ticks as before; `cw_input_stream_hash` read inside `fixed_update` no longer includes the tick in progress.

## v0.78.2 (2026-11-24)

### Fixed

- Regenerating a table no longer fails on its variant closure. A game's skinned character with its own shading part and the engine's `skinshade`, surveyed under the cascaded sun, was paired by the closure with a scene that has no sun (hemisphere light only: `physical+vcol+skin+eon+l0001+xfeather_skinshade`); its capture failed because skinshade's two values live in the lighting model's direct(), which a program without a direct light never runs, so the program had neither. That state is one the runtime draws (a lit composable material in a scene with no sun keeps its skin and game parts), so it now captures: skinshade adds nothing to a program with no directional, omni or spot light and no cluster or csm part, and the pipeline's report of values a program lacks leaves skinshade's out of such programs (`cw__state_has_direct_light`).
- A capture that fails says why. three.c's capture child reports missing values on its stdout and exits 1, so the error was `capture <state> wgpu failed:` with nothing after it; `tools/programs.mjs` now runs the failed capture again alone and reports its own error (the values not found, or the part's exception).
- A closure state whose capture fails never fails the table: it is left out, reported `SKIPPED` with that error in the regeneration's output, in a summary at the end and in a `# closure skipped` line of the manifest, and tried again by the next regeneration. A surveyed state's failure still fails the regeneration. The states a regeneration merges from runs go under a `# surveyed` line, so a closure block ends where they start.
- The engine's program tables restamped for `src/render/extensions` (their programs are unchanged: every skinshade state they list has a direct light; a regenerated table, gi_shadow, came out identical but for that line). A game's tables need regenerating on this pin move, as the stamp check says. Gate `programs-closure-skip` (Node, mock GPU): a game part with skinshade under the sun and in a sunless scene regenerates with its closure and no state skipped, the sunless program without skinshade's values; a closure state whose part assumes the sun is skipped and reported with its error; control: the same state surveyed fails the regeneration. With v0.78.1's skinshade the first leg fails (the sunless state skipped, its values missing).

## v0.78.1 (2026-11-24)

### Fixed

- docs/api.json regenerated for the shading part name guard v0.78.0 added (cw_shading_part_engine_owned and the engine's own registration path); v0.78.0's CI stopped at the API check. The engine is v0.78.0's.

## v0.78.0 (2026-11-24)

### Added
- A program table's **variant closure**: regenerating a table (`tools/programs.mjs`, every way it regenerates) adds
  each surveyed material in every environment surveyed for its class: fog, received shadows, the scene's environment
  map, the lighting parts a preset puts on lit materials (cluster, clusteries, csm, plain, hfog, gi), at the most
  lights seen with that environment and at the most its class reached anywhere, and each near terrain material at every
  terrain quality (`tools/lib/program-closure.mjs`). Most states a survey missed were a surveyed material in such an
  environment: of the 2,614 states the example games' and the engine's tables gained after their first survey, 56 %
  differed from a state the table had only in those flags, 6 % only in light counts, 3 % only in the terrain's or
  water's quality part, and 34 % were materials no table had (1 % renamed by an engine change). The states go into
  the manifest under a `# closure` line; the closure is idempotent, and a table with one is not minimized, so a draw
  keeps the smallest program that covers its lights. `# closure: off` leaves it out (the shared samples table and
  the unit tests' tables say so), `# closure-max: N` bounds it (default 3000; more fails naming the counts). On the
  example games' current tables it adds 0 (towers, already closed) to 1,805 (racer: 277 states). Measured on release
  carts: derby 208 to 612 states (the generated C 2.5 + 1.7 MB to 7.4 + 5.3 MB, GL + WebGPU), its cart 10.0 to 11.0 MB;
  arenafps 52 to 130 states, its cart 11.8 to 12.0 MB. Through their gameplay gate on romdev (GL and WebGPU, every preset
  from the start and every switch to and from High), derby went from 16 states no table had (the old table, as v0.77
  regenerates it) to 0, one of them a switch's state no run from a start asked for, which the closure supplied, and
  arenafps from 1 to 0. Gate `programs-closure`: a High to Very Low switch no survey
  ran draws from the closure alone, natively and as the dual cart through romdev on GL and WebGPU; control: the same
  surveyed states without it miss `standard+instbig+shadow+l1200+s100+xplain`.
- A draw whose state is in none of the app's tables is **drawn with the nearest program that covers it**, never
  skipped (three.c 0.187.22's `t3_renderer_set_cover`, with the engine's rules for its shading parts): the same
  picture for more lights, for fog the draw has none of (made inert) and for a lighting part dropped from a shadow
  caster; without it for fog, received shadows or the scene environment the program lacks and for a lighting part
  dropped from a colour program (plain, rim, skinshade, cluster, clusteries, csm, gi, hfog); never for anything else
  (maps, deformations, alpha test, side, blending, a surface part). It is reported as loudly as a skipped one: an
  error naming the node, the mesh, the material, the program taken and whether the picture is the same, the state in
  `cw.three.missing_states` (every gate and survey fails on it and adds it to the table), and the new debug fields
  `cw.three.covered`, `cw.three.covered_states` and the `pipeline` reply's `covered_states`. The red banner and
  the new `cw.three.undrawn` count only states no program covered, whose draws are still skipped. `CW_TEST_NO_COVER=1`
  turns it off. Gate `programs-cover` (unit_programs_cover, a table incomplete on purpose): High's state drawn by its
  fog twin is byte-identical to the frame of a complete table, and High then Very Low draws everything with 0 skipped
  draws, natively and through romdev on GL and WebGPU; control: no cover skips those draws.

### Fixed
- A game's shading part named like one of the engine's own (cluster, csm, plain, foliage, gi, terrain, water and the
  rest: `cw_shading_part_engine_owned`) replaced the engine's shading, or the engine's replaced the game's, without a
  word (two games' tree parts were named "foliage" when the engine gained its own). `cw_shading_part`,
  `cw_shading_part_everywhere`, `cw_shading_part_traits`, `cw_shading_part_batching` and `cw_surface_register`
  now refuse such a name from a game with an error naming the part and its engine module; the engine's own sources
  register through internal names (`CW_ENGINE_SOURCE`). Gate `shading-names` (unit_shading_names: "foliage" refused
  every way, "forest" registers; control: registering "forest" and expecting a refusal fails) and
  `shading-names-list` (the refused names are exactly the engine's extension modules; control: the list less one).
- The v0.77.0 section of this changelog carried v0.76.2's text after its Fixed list.

### Changed
- three.c 0.187.22 (`t3_renderer_set_cover`). A game repository's CI should regenerate its tables and survey its
  release carts when its engine pin moves (rendering-3d.md, "A game repository's CI when its engine pin moves").
## v0.77.3 (2026-11-24)

### Fixed
- A terrain whose control map gives neighbouring texels different uv rotations or scales (a random rotation painted
  into every texel to break a layer's repeat) drew from v0.71.0 on with the near-ground options' larger program and
  blended the rotations across every texel, though it set none of the new options: a race course 896 quads across,
  painted that way, took 4.5 ms of GPU a frame at v0.57.2 and 7.1 ms at v0.77.0 (GL; WebGPU 4.5 and 6.9) on a
  Radeon RX 7600-class GPU. Blending rotations across texels is now the option `uv_blend` (`cw_terrain_def`,
  `cw_terrain_set_shading` and the Terrain3D node's `uv_blend`), off by default: without it each point takes its
  nearest texel's rotation and scale, as before v0.71.0, with the program it always had. The same course now takes
  4.49 / 4.75 ms on GL (choppy / storm weather; v0.57.2 4.48 / 4.72) and 4.49 / 4.69 on WebGPU (4.46 / 4.62),
  three interleaved rounds of 300 frames each. A terrain that draws the larger program for another option takes
  the nearest texel's rotation there too unless `uv_blend` is on. Debug field `cw.terrain.fx` counts the terrains
  drawing with the larger program; `CW_TEST_TERRAIN_FX=1` forces it (a control). Sample terrain_detail gains
  `TD_PAINT=jumble` (a random rotation on every texel), `TD_UV_BLEND` (on by default there), `TD_DETILE` and the
  field `td.fx`. Gate `terrain-fx-cost` (native and romdev, GL and WebGPU, CI on software rendering): the jumbled
  map with no options has no terrainfx part (control `CW_TEST_TERRAIN_FX=1` has one; `uv_blend` over a rotation
  per block has one); on a real GPU its time is within the noise of the same field with one rotation (GL +0.02 ms,
  WebGPU +0.01) and the forced program costs 0.43 to 0.46 ms more.

## v0.77.2 (2026-11-24)

### Fixed
- `docs/api.json` carries the HeightFog header comment v0.77.1 changed (a material with `fog = false` takes no fog):
  v0.77.1 shipped it stale and its CI stopped at the API check before any gate ran. The engine is v0.77.1's.

## v0.77.1 (2026-11-24)

### Fixed
- A transparent material with `fog = false` was fogged anyway while a HeightFog drew (from v0.70.1 on): the engine put
  the `hfog` shading part on every transparent material of a scene with fog, whatever its `fog` said. A sky ring of
  far mountains or a cloud deck (unlit, transparent, writing no depth, `fog = false`) in dense fog (`max_opacity`
  0.9) turned flat grey, where before v0.70.1 it showed through a sky that `sky_distance = 0` leaves alone. Now a
  material with `fog = false` takes no fog of its own: it still draws after the fog, as it is, and a material whose
  `fog` changes gains or loses the part on the next frame. GPU particles and trails have no such switch and take the
  fog at their own distance as before. A game whose only transparent materials in fog are `fog = false` asks for no
  `x...hfog` state for them any more.
- The test switches `CW_TEST_FOG_NO_HFOG` and the new `CW_TEST_FOG_IGNORE_OPTOUT` are read each frame, and a
  material takes the `hfog` part off when one says so; they were read once, so a first read on frame 0 (where
  `cw_test_env` answers nothing) kept them off for good.
- The control switch `CW_TEST_FOLIAGE_PIXEL_DITHER=1` never reached a TerrainScatter3D a scene file holds: the layer
  read it once when it was made, on frame 0, where `cw_test_env` answers nothing, so a cart drew the same picture with
  and without it. The layer now reads it each update, sets its materials' fades again and poses its cells again when
  it changes.

### Tests
- Sample `fog_transparents` takes `FT_OPTOUT=1`: four unlit transparent panels writing no depth, `fog = false` and
  `fog = true` side by side, 38 m away and 900 m away over the sky, in its height fog with `max_opacity` 0.9. Gate
  `fog-transparents-optout` (`tests/fog-optout.mjs`; natively and as the dual cart on romdev, GL and WebGPU, analytic
  fog on High and Very Low and volumetric on High; in CI on software rendering): a `fog = false` panel keeps its
  colour (0.00/255 from the run without fog) while the `fog = true` one beside it is fogged at its own distance
  (within 0.8/255 of the analytic blend; volumetric 52 and 79/255 from its colour). Control
  `CW_TEST_FOG_IGNORE_OPTOUT=1` (every transparent material fogged, as v0.70.1 to v0.77.0): the `fog = false`
  panels 49 to 52/255 off.
- Sample `foliage_field` takes `FOL_FILE=1` (its GRASS layer as main.cwscene makes it on frame 0, now with DITHER
  fades, no option set on it later), and gate `foliage-grain` checks that `CW_TEST_FOLIAGE_PIXEL_DITHER=1` changes
  that picture (0.6% of the pixels, GL and WebGPU; v0.77.0: 0.000%).
- `samples/programs/cw_samples` gained `basic+trans+xhfog`.

## v0.77.0 (2026-11-24)

### Added
- SpringBone3D `skirt_hang` (0 to 1, default 1) for skirt mode on real game figures: it turns the
  animated garment about its waist to hang plumb, so a figure that pitches its hips into a lunge no longer stands its
  robe out in front of its legs.
- Sample `anim_robe` with `ROBE_FIGURES=1` runs two figures copied from even-more-cartwheel-examples' emberthrone
  (`samples/anim_robe/take-figures.mjs`; the sample is now a packed project): a robed caster built at 1.5 times a
  person's size through a scaled Hips bone, and a coated spearman at 1.08, their weapon stance, walk and run
  retargeted onto them when packed. Gates `anim-robe-figures` and `robe-figures` with three controls.

### Fixed
- Skirt mode tangled, rode up and shook on figures whose stance or stride does not fit the garment's rest shape:
  on the two game figures with the setup the guide gave, tips swung 0.7 to 1.4 m, no stop settled, rest jitter
  reached 36 mm and legs went 5 to 9 cm through. Now a segment inside a leg moves straight out from the garment's
  axis past the leg's far side (it was pushed along the leg's own normal, which slid a ring too small for a stance
  off to one side of the legs and lifted a hem up a shin a tick at a time); the axis runs through the bone the chains
  hang from (an open coat's roots go round the back only, and their mean turned its front edges' pushes sideways);
  an open garment's free edges move out of a leg the nearest way (a leg may pass through the opening); a contact at
  a chain's root, which no joint can undo, is left alone (pushed, the next joint swung out and back each tick); and
  each panel's line down its middle is tested again (a knee went through a panel's quarter). On the figures, with
  the seam moved clear of the thighs and `skirt_stretch` 1: legs at most 4.4 cm through (the coat, a few ticks; the robe 1.8), every swing gone 31 to
  58 ticks after a stop, rest jitter at most 1.2 mm, no tip above its root; control `CW_TEST_SKIRT_074=1` (the old
  solve, same setup) fails the legs, the settling and the rest.

## v0.76.2 (2026-11-24)

### Fixed
- Grass fading under TAA no longer shows a stippled dot pattern when the camera moves. TerrainScatter3D's
  `fade_mode = DITHER` dropped pixels by a screen-door (interleaved gradient noise moved every frame) over the LOD
  crossfade and the last `fade` metres. TAA resolves a screen-door only while the picture holds still: a pixel that
  moves a pixel a frame or more keeps a quarter of its history, so in a run or a pan the dots stayed on the grass,
  worst where lit blades cross a dark shadow (the rim of a character's shadow in a meadow). `shadow_at_root` and
  `smooth_alpha` were not the cause (the built-in GRASS has no alpha test, so `smooth_alpha` does nothing on it):
  the dots went with `fade_mode = SHRINK` and stayed with either shadow mode. DITHER now works on whole instances
  on the CPU, like SHRINK, each over its own 0.3 of a band (by its own number): over the LOD crossfade the next LOD
  grows in inside it and then it shrinks away, and over the fade it shrinks away. The LOD dolly's largest
  single-frame block change stays 8/255 (SHRINK 22/255). An InstancedMesh's own foliage fades (`fade_in_*`, `fade_out_*` in cartwheel/foliage.h) keep or drop each
  instance whole too, by a hash of its root against the band at its root's distance (a large instance changes at
  once where it crosses); a lone mesh keeps the screen-door. Gate `foliage-grain` (samples/foliage_field's new `grain` scene: a meadow's grass, lod_distance 7,
  lod_blend 3, fade 6, under TAA, a wall's shadow edge running out from the camera, the camera running forward
  4 m/s while turning 10 degrees a second, or turning alone; every host, GL and WebGPU, CI on software rendering):
  the spatial high frequency and its change from frame to frame on the shadow's edge, in the shadow and in the
  light, 5.5 to 8.5 m and 10 to 15 m away, against the same run with SHRINK; on the Radeon 890M the screen-door
  added 0.0012 to 0.0035 (brightness 0..1) to every measure and the per-instance fades add -0.0002 to 0.0003.
  Control `CW_TEST_FOLIAGE_PIXEL_DITHER=1` (the screen-door of 0.76.1 and before; `=instance` draws the scatter's bands with
  the material's per-instance fade).
- A TerrainScatter3D density map the game writes in its init now reaches the layer. The scene is ready before the
  app's init, so a `density_map` naming a file not written yet failed for good ("cannot read density map"); and a
  `density_map` set from code was applied only at the terrain's next fixed tick, since `cw_terrain_of` synced a
  Terrain3D only when the node itself had changed, so `cw_terrain_scatter_cell` the same tick read the layer without
  its map. `cw_terrain_of` now applies any changed TerrainScatter3D child first, and a `density_map` path that
  does not exist yet leaves its layer empty (its index kept) until the file system changes and the file is there.
  Unit check `terrain.density_map_late` (a map written after the scene is ready, one set from code, both read the
  same tick: no instance on the map's black half), with the old lazy sync as its control.

## v0.76.1 (2026-11-24)

### Fixed
- FootPlacement3D no longer turns a leg round its knee in one tick at a run. A swinging foot already 0.35 m up over
  ground near the hip's height (a 0.45 m stone beside a run turning at 5.4 m/s) was lifted by the full height of
  that ground, its target pulled up past the hip: the leg folded over it, the thigh turning 162 degrees in a tick and
  the shin and foot 146 four ticks later as the target passed by the hip. A planted foot whose ray crossed a stone's
  edge, or a swinging foot whose eased ground snapped as it touched down, moved its target 0.3 m in a tick (30 to 40
  degrees of leg). Three guards, at every pace, turn and stop:
  - a raised ankle keeps at least half the height the animation gives it below the hip (along up), or a quarter of
    the leg's length when that is less; a foot the animation holds at or above the hip moves with the pelvis alone
    (control `CW_TEST_FOOT_NO_REACH=1`);
  - what the solve does to each thigh, shin and foot (its turn off the incoming rotation) changes by at most 8
    degrees a tick, from the hip down, so a jumping target is followed over a few ticks and a smooth one is met
    exactly (control `CW_TEST_FOOT_NO_RATE=1`, which also lifts the next);
  - the pelvis moves at most three leg lengths a second as it drops for a low foot or comes back.
  None of them applies with `blend_speed` 0 (at once), or on a tick the model moved over a metre (a respawn takes
  its new ground at once). A planted foot crossing a step's edge now reaches its new ground a few ticks later
  instead of in one. In a third-person game's scripted run (feet at full influence at every pace, run turning right
  at 5.4 m/s, stops, rolls, fights) the worst leg jump in one tick past its neighbours went from 159 degrees to 39,
  the largest left being a one-tick pose change of the game's own at a scene load, the same with foot placement off.

### Added
- Sample `anim_feet`: a person runs at 5.4 m/s over stones 5 to 50 cm high with its feet placed at full influence,
  turns at speed, turns sharply, stops, turns on the spot, crosses a platform and stops; a twin whose rays hit
  nothing gives the animation's legs. Gates `anim-feet` (every host, GL and WebGPU) and `foot-run-turn` (native
  and romdev, GL and WebGPU, CI on software rendering): no leg bone turns more than 12 degrees in a tick past the
  animation (8.0; control `CW_TEST_FOOT_NO_RATE=1`, 67), ankles keep the height under the hip the reach must leave
  (control `CW_TEST_FOOT_NO_REACH=1`, 0.71 of it), planted feet on raised steady ground sit within 2 cm (all 216
  foot-ticks; control `FP_OFF=1`, none).

### Changed
- Gate `anim-ik` holds planted ankles to their ground within 1 cm where the ground under them has not changed for 8
  ticks (a foot crossing a step's edge is followed over a few ticks); `foot-high-sweep`'s control adds
  `CW_TEST_FOOT_NO_RATE=1` so the old bend side's flip shows in one tick.

## v0.76.0 (2026-11-24)

### Fixed
- The end of a cross-fade into a world that lights the scene no longer costs two environment filters in a row. A
  game that turns a Backdrop's `environment` off while it fades in and on again the frame the other world is out
  (its share then just under 1) left the scene's own environment a share near 0.0002: it was brought into the
  blend on that frame and taken out the next, a filter each (the last fade frame and the first held frame spiked
  together). The scene's own environment now joins the blend only at a share of 1/256 or more, under a step of an
  8-bit reflection. Control `CW_TEST_ENV_OWN_TINY=1` (any share above 1e-4, as before).
- A dither look with tone options draws with no program or pipeline built in play when it is shown at another size
  than the warm-up's prewarm saw (a Resolution change, an Auto preset raised after the warm-up): the tone is worked
  out in small targets, or in every screen pixel when a dither pixel is one screen pixel, and the prewarm now makes
  both (a one-bit dither shown alone after a fade built its WebGPU pipeline that frame, about 4 to 5 ms of CPU on the
  890M). Control `CW_TEST_LOOK_WARM_ONE_TONE=1`.
- A Backdrop cut in at opacity 1 (no fade) builds nothing in play: the backdrop pass writes the first picture as it is
  when it covers everything, a pipeline of its own on WebGPU that the prewarm (which blends its picture at opacity
  0) never made; the prewarm now also draws it that way, before the frame's background covers it. Control
  `CW_TEST_BACKDROP_WARM_BLEND_ONLY=1`.

### Added
- A Backdrop keeps the environment filter of its capture alone at its whole share (a target of its own, about 4 MB
  at the filter's 256 cube; its prewarm makes the first): when its world lights the scene alone again with no
  capture of it finished since (environment turned on at a cross-fade's end), the scene takes that back and filters
  nothing that frame; the next capture to finish refreshes it. Read-only properties `env_filters` (filters run while
  it lit the scene) and `env_kept_uses`; the `backdrop` debug request reports both and whether a filter is kept.
  Control `CW_TEST_ENV_NO_KEEP=1`.
- `cw_pipeline_pass_builds` (cartwheel/pipeline.h) and debug field `cw.pass_builds`: the engine's pass programs
  compiled and, on WebGPU, their pipelines made so far, so a test can hold what play builds after the warm-up to 0.
- Sample `look_env_end`: the note highway over the fire (half blocks on a palette, SCENE) fading into the stage (a
  one-bit dither with tone options, DISPLAY), whose environment (64 texels, a capture over 12 frames, over the
  scene's own sky) is off during the fade and on the frame the fire is out; twice. `LE_RES=50` sets Resolution to 50%
  after the warm-up.
- Gates `look-env-end` (no environment filter on the return frame or the next, both rounds; before: 2 each),
  `look-env-end-keep` (the kept filter taken back in both rounds; control: 1 filter each) and `look-env-end-tone`
  (no pass program or pipeline made after the warm-up at 50% Resolution; control: 1, and a native WebGPU control
  for the backdrop pass's unblended pipeline), on every host, GL and WebGPU,
  at 50% Resolution so CI's software renderer draws them in minutes; and `look-env-end-timing` (romdev, the test
  GPU): the return frame and the next at most 1 ms of CPU and of GPU over the frames round them. On the 890M: GL CPU
  +0.1 to +0.2 ms and GPU below them, WebGPU CPU +0.5 ms at most and GPU below them; the engine before (the three
  controls together) GL +1.7 ms CPU and +2.6 to +3.6 GPU, WebGPU +7.2 to +11.3 CPU and +2.5 GPU.

## v0.75.0 (2026-11-24)

### Added
- Grass that bends around movers (cartwheel/foliage.h): `cw_foliage_mover_add`, `cw_foliage_mover_update`,
  `cw_foliage_mover_set`, `cw_foliage_mover_get`, `cw_foliage_mover_remove`, `cw_foliage_movers_clear`, with
  `cw_foliage_mover` (x, z, radius 0.5 m, strength 1, recover 1.5 s), and `cw_foliage_desc.bend`, the radians a
  plant's top turns over at a full push (TerrainScatter3D `bend`, `cw_scatter_def.bend`). A plant whose root (its
  instance's origin) is within a mover's radius is pushed away from its centre, fully inside half the radius and
  easing to nothing at the radius, and curves over by up to `bend` at its top. Each mover leaves a trail point every
  three quarters of its radius that eases to nothing over its `recover` seconds, so the grass behind it stands up
  again; a removed mover's last place recovers too. Each frame the movers where they stand and the trail points that
  weigh most are packed into 16 discs the shaders read (`CW_FOLIAGE_MOVER_SLOTS`); a trail disc enters and leaves the
  set at weight 0, so no plant jumps. The bend is on the vertices, so shadows bend too and wind, DITHER fades,
  `smooth_alpha` and TAA work with it; `bend` 0 skips the work and draws byte for byte as before.
  `cw_foliage_mover_slots` and `cw_foliage_push_at` are the CPU side, for gameplay and tests.
- One shadow sample per instance (`cw_foliage_desc.shadow_at_root`, `shadow_soften`; TerrainScatter3D
  `shadow_at_root`, `shadow_soften`): the sun's shadow (one map or cascades) and the clustered lights' shadows are
  taken at the instance's root, lifted a quarter of its height, instead of at each fragment, so a tuft is wholly lit
  or wholly shadowed. Under TAA each sub-pixel blade sampling at its own height flipped between lit and shadowed with
  the jitter: a stippled, speckled shadow edge through grass. `shadow_soften` moves each fragment's sample toward its
  own point with its height. The csm and cluster parts take the shadow position from r187's
  `material.receivedShadowPositionNode` when a part sets it (no change to any program that does not).
- Sample `foliage_field` scenes `bend` (stems tracked from the picture as a mover walks past) and `shadow` (a wall's
  shadow edge through the GRASS field under TAA, two cascades), switches `FOL_BEND`, `FOL_RECOVER`, `FOL_RADIUS`,
  `FOL_MOVER`, `FOL_SHROOT`, `FOL_SOFTEN`, `FOL_CSM`; `tests/foliage-perf.mjs` reports both options' cost.
- Gates `foliage-bend` and `foliage-shadow-root` (native and romdev, GL and WebGPU, each check with a control that
  must fail), and `foliage-field` runs with a mover, `bend` and `shadow_at_root` on. Measured: 1 m stems a mover
  passes at 4 m/s leave their tip windows (presence 0; control `bend` 0: 1.0), stems 1 m past its radius never move,
  the passed ones are still fully down 0.25 s later and stand again 1.17 s after it passed with `recover` 1 s (2.10 s
  with 2 s); the same with wind 0.08, TAA and DITHER; `bend` 0 with a mover draws byte for byte as with none. The
  flicker a shadow edge adds to grass under TAA (the edge band's temporal noise less the lit and shadowed grass's)
  falls from 0.0056 to none with wind 0.08 and from 0.00077 to 0.00006 without wind (control: off). Cost over the
  foliage part on a dense windy field at 1920 x 1080 (Radeon 890M, GL): `bend` 0.02 ms with no mover near and 0.01 ms
  with one in view, `shadow_at_root` -0.04 ms (within the noise; WebGPU within its round-to-round spread). Every other
  program table is regenerated with only its stamp changed: no program without these options differs.

## v0.74.0 (2026-11-24)

### Added
- SpringBone3D skirt mode (cartwheel/ik.h) for robes, skirts and long coats on bone chains: `skirt = RING` links the
  chains, in child order, side to side at every joint and the last to the first; `skirt = OPEN` leaves a coat's
  front open. The chains are solved together, `skirt_iterations` passes a tick (4): each bone's length, each link
  between `(1 - skirt_squeeze)` and `(1 + skirt_stretch)` times its animated length (0.5 and 0.05), and every bone,
  link and the line across the middle of every panel kept out of every shape, capsule against capsule. The shapes are
  inside the garment: a segment on a shape's inner side is pushed out through its outer side. Each tail is pulled
  toward where the animation puts it in the model, and a pushed tail keeps none of its velocity away from the shape.
  On chains alone a running figure's legs passed between two chains and threw them: a robe of eight four-bone chains
  and a coat of five three-bone chains running at 5.4 m/s had legs 8.3 cm through them, tips thrown 1.04 m, no
  settling after a stop and up to 7.6 mm of rest jitter. In skirt mode every thigh, shin and foot stays outside
  (6.5 mm clear at the closest), the tips stray at most 0.39 m, every tip settles 28 to 34 ticks after a stop and
  rest jitter is 0.018 mm at most. Cost on the 890M laptop, release cart through romdev, the modifier phase per
  character with the 62-bone pose's capture and write-back: 23 us with two people, 18.5 us with eight (chains alone
  13.7 and 11.1). An XPBD cloth on the same joints (cartwheel/cloth.h) against kinematic capsules was measured as the
  alternative: legs 8.5 cm through it, the robe never settled, and the cloth alone cost more.
- Sample `anim_robe` (samples/anim_robe/make-figures.mjs generates the robed and coated figures and their run and
  idle clips): a robe and a long coat running, turning at speed, stopping and turning on the spot, with a probe of
  the legs against each garment's surface, settling, rest jitter and tip swing. `ROBE_CLOTH=1` runs the cloth
  alternative.
- Gates `anim-robe` (both garments within bounds on every host, GL and WebGPU; control: skirt `OFF`) and
  `robe-skirt` (each check with its control natively and on romdev, GL and WebGPU, the same pose hashes everywhere,
  the cost with eight people). unit-ik `skirt`: a leg kicked through a ring of chains stays 2 cm clear of every joint
  and link in `RING` and `OPEN` (control `OFF`: 7.5 cm inside).

## v0.73.0 (2026-11-24)

### Added
- SpringBoneChain3D `max_angle` (radians, default 2, 115 degrees; 0 no limit): the most a joint swings off the way
  the animation points it, so a chain never flips over its bone. A short stiff chain (stiffness 120 to 500) on a
  character running at 5.4 m/s flipped over when the run's bob came near its own sway rate; in `unit_ik` a chain of
  stiffness 300 driven at its own rate swings 3.14 rad with no limit and at most 2 with the default.

### Changed
- SpringBone3D `teleport_distance` defaults to 0.25 m (was 1 m): a character controller stepping up a 0.41 m ledge in
  one tick flung every chain over the head. 0.25 m is 15 m/s; raise it for a character riding something faster. The
  guide names step-ups as the reason.

### Fixed
- SpringBone3D collisions could leave a joint inside a shape: each joint held its bone's length, pushed out of the
  shapes, twice, then held the length once more, and that last length pass could pull it back in (a hair chain with
  6 mm joints sat up to 35 mm inside a neck capsule through a run's head bob). Each joint now turns out of the shapes
  along the sphere of its bone's length, so length and shapes hold together. Gate `spring-collide` (`unit_ik`: a hair
  chain against a neck capsule with the head bobbing at a run stays 6 mm clear, bound 1 mm in; the resonance and
  step-up cases above; control `CW_TEST_SPRING_OLD_COLLIDE=1`, the old order: 5.3 mm inside).
- The animation guide said a steady walk leaves SpringBone3D no lag; what the solver leaves no lag for is motion at a
  steady velocity. A walk's bob does: `anim_spring`'s tips trail 9 to 12 cm at the walk's pace (new debug field
  `sb.lag_steady`) and 12 to 20 cm as it starts, as `tests/spring-bone.mjs` checks. The guide also says to give a short
  stiff chain damping near critical, about `2 * sqrt(stiffness)` (0.69 rad of swing at 35 against 3.14 at the default 8
  for stiffness 300).

## v0.72.0 (2026-11-24)

### Added
- `cw_skeleton_modifiers_refresh(tree)` (cartwheel/ik.h): solve again, the same tick, every model whose bones were
  written after the tick's modifier phase. The scene runner calls it after the app's `fixed_update`, so a `MANUAL`
  AnimationTree or AnimationPlayer advanced there (`cw_animtree_advance`, `cw_anim_player_advance`) gets its
  look-at, reaches and planted feet in the frame it is drawn. Before, the advance overwrote the modifiers' result: a
  look-at at 70 degrees drew the head straight ahead, and a game had to advance its tree in a tree hook of its own
  before the modifier phase, a tick behind its simulation. The refresh starts from the bones the app left and the
  targets where it moved them; foot placement's easing and SpringBone3D's tails still advance once a tick. A model
  whose bones the app leaves alone is not solved again. Gates `ik-manual-refresh` (unit_ik: the head drawn 1.2217 rad
  off the animated head every tick, worst error 0.0005 rad; foot placement refreshed every tick ends bit for bit as
  without; control `CW_TEST_IK_NO_REFRESH=1`: 0 rad) and `ik-manual-advance` (anim_ik with `IK_MANUAL=1`, the front
  robot's player advanced in `fixed_update` with a firefly 70 degrees to its side: the least head turn drawn over
  the run 1.16 rad on GL and WebGPU; control: 0).
- `cw_water_stats.flat_normal`: Water3D surfaces drawn with a flat normal map because their `normal_map` did not
  load (or is still loading).
- Backdrop `env_whole` (read-only): environment captures made whole (six faces in one frame) while shown.
- Gate option `controlAllowSkipped` (tests/gate.mjs): a control that skips draws on purpose is judged by its state
  instead of refused.

### Fixed
- FootPlacement3D flipped a leg round its knee in one tick (an upper leg turning about 120 degrees between two ticks
  at a run's stop). The two-bone solve took the side the knee bends to from the upper bone's direction off the new
  hip-to-target line; when the leg was near straight (a high kick, the leg coming back down from it) and the target
  moved off the animated ankle (ground higher or lower than the model's origin, the pelvis lowered), that side was
  noise and switched from one tick to the next. `cw_ik_two_bone` without a pole now takes the side from the middle
  joint's offset off the incoming root-to-end line (the same result when the target is the animated end), and
  FootPlacement3D bends a leg the animation holds straight to the side it last bent to, kept in the thigh's frame.
  Gate `foot-high-sweep` (unit_ik: a foot kicked forward and up, the heel drawn to the hip, over ground 0.2 m off the
  model's origin): the upper leg turns at most 3.5 degrees a tick past the animation, bound 12; control
  `CW_TEST_IK2_OLD_BEND=1`, the old side: 69 degrees in a tick.
- A write to the project's memory layer (`cw_vfs_write` of any path, `gen/...` and `world/...` among them) made every
  generated resource read as missing: `res://gen:/noise?...: not found (pack ...)`, so a Water3D with its default
  normal map drew nothing. The loader asked the project layers for the generated path, which no layer has; a
  generated path is now never looked up in a layer. Gate `vfs-gen-resources` (water_shore: two writes through the
  `vfs` debug request, then a new gen://noise normal map: drawn with it on GL and WebGPU; control
  `CW_TEST_VFS_GEN_HIDDEN=1`, the old lookup: not found).
- A Backdrop drawn for even one frame with `environment` off freed its environment capture, so turning environment
  on again (the end of a cross-fade) made a whole six-face capture that frame on top of the filter. The capture is
  kept while environment is off (freed with the node, remade when `env_resolution` changes); turning it on draws only
  its share of the next capture, as any frame does. Measured on the 890M through romdev (samples/backdrop, the stage's
  environment off for 30 frames and on again): the frame it comes back costs GL 4.7 ms CPU and 11.5 ms GPU (before:
  7.6 and 11.5; a capture frame around it 1.2 and 10.7 to 11.6), WebGPU 3.8 to 5.4 ms CPU and 8.0 to 10.1 GPU
  (before: 7.8 and 9.9 to 11.9; a capture frame 6.4 and 9.3). Gate `backdrop-env-return` (no whole capture when it
  comes back, GL and WebGPU; control `CW_TEST_BACKDROP_ENV_FREE=1`, freed as before: a whole capture each time).
- A Water3D whose normal map did not load was not drawn at all: its fill hook bound the missing texture as the normal
  map and as the stand-in for every map a feature that is off does not read (waterFloorMap among them), and three.c
  skips a draw with a texture unset. It binds a flat normal map in its place now, and says once which map did not
  load. Gate `water-normal-missing` (water_shore with `normal_map` naming no file: the water drawn, render.skipped 0,
  on GL and WebGPU; control `CW_TEST_WATER_NO_FLAT_NORMAL=1`: 71 draws skipped).

## v0.71.2 (2026-11-24)

### Fixed
- CI: the GL share that holds gate `foliage` (new in v0.71.0) ran past its 90-minute limit and was cancelled, so v0.71.0
  and v0.71.1 published no SDKs. The gate's alpha and LOD checks draw a dense field of alpha-tested cards at 1080p,
  2,600 frames a backend on GL and WebGPU, which on CI's software GPU took well over 50 minutes (not a hang: every
  check passes, measured locally on llvmpipe and lavapipe in 840 s on 24 threads). On a software GPU
  (`CW_TEST_GPU=software`) the pan of the alpha check now runs 110 frames instead of 200, with the same checks and
  controls (smooth_alpha 46% less shimmer under MSAA 4x and 31 to 35% under TAA, as at 200 frames), and the LOD
  dolly runs on a real GPU only; wind, two-sided lighting and the tuft run in full. The gate takes 755 s on 4 software
  threads, about 20 minutes on a CI runner. Every check still runs on a real GPU.
- CI: `tests/ci-times.json` measured again from the latest runs (gates added since v0.66.0 counted as 30 s, some of
  them over 10 minutes, so one share ran 71 minutes), and the GL gates are split over ten jobs instead of nine: each
  share holds about 47 minutes of gates under its 90-minute limit.
- SDK release: the wait for a green CI run on main is 6 hours instead of 3 (5 h 50 min of looks inside the job's
  6-hour limit). A CI run can sit over an hour in the runner queue before its shares start, which took v0.71.1 past
  the old wait even before its share timed out.

## v0.71.1 (2026-11-24)

### Fixed
- Half blocks on a palette (and on levels) under TAA drew a flat colour that lies between two palette colours as a
  checkerboard of both: the hold against TAA's jitter (v0.68.1) kept each square's colour from last frame while it
  stayed within 0.03 display steps of the nearest, so a square kept whichever colour it had when the colour reached it
  (a lit note in a game's arcade maze style: orange and near-black squares in turns instead of gold, its contrast
  against the lane from 7.9:1 to 3.6:1). The colour is now picked from a held mean: each square's mean eases toward
  the new one by a quarter a frame while it moves less than 0.03 display steps (a bigger change is taken at once), and
  a square keeps last frame's colour only within 0.002 of the nearest. A flat colour is the same mean in every square
  of it, so one palette colour or level; a still picture still holds still under TAA. The cells keep the mean and the
  colour's index (levels: one bit a channel), the draw looks the colour up. Gate `looks` checks `flat`: a flat card
  between the palette's grey and silver sliding under TAA (sample `looks`, `LOOK_FLAT`) is grey in every square inside
  it over 8 frames, GL and WebGPU: 0 of 9455 squares off (control `CW_TEST_HALFBLOCK_OLD_HOLD=1`, the old hold: 2266
  off); the still palette check under TAA at DISPLAY holds (0 of 17 frames change; control 4). That game's maze reads
  7.88:1 again on GL and WebGPU.

### Added
- Gate `look-fade-end`: the start and the end of every look blend in `samples/style_switch` (both rounds; a blend
  across the stages and a blend to no look included), the blend's first two frames and its end frame and the next held
  to the frames round them through romdev on GL and WebGPU, at most 3 ms of CPU and 1.5 ms of GPU over (measured on the
  890M: GL +1.09 ms CPU and +0.11 GPU at worst, WebGPU +0.56 and +0.19). Control `CW_TEST_LOOK_END_REBUILD=1` with
  `CW_TEST_NO_PREWARM=1` (programs made again at a blend's end, no prewarm): GL +11.7 ms, WebGPU +24.3 ms of CPU. A blend's own cost over its two looks is one target of the frame's size and a mix a stage: half
  blocks to the one-bit dither across the stages, GL 3.2 ms against 2.7 for either look alone and 2.5 for the plain
  scene on the 890M.

## v0.71.0 (2026-11-23)

### Added
- Foliage (`cartwheel/foliage.h`): wind, smooth cut-out edges, two-sided lighting and dithered fades for grass, leaf
  cards and bushes, as shading parts on a material (`foliage`, and `folalpha` for smooth edges), each switched by its
  values. `cw_foliage_apply`, `cw_foliage_apply_mesh`, `cw_foliage_apply_tree`, `cw_foliage_remove`,
  `cw_foliage_get`, `cw_foliage_count`, `cw_foliage_default`, `cw_wind_default`, `cw_wind_lean` (the wind on the
  CPU, for gameplay), `cw_foliage_time`.
  - Wind (`cw_wind`: `strength`, `frequency`, `direction`, `gust`, `gust_scale`): each vertex leans downwind by the
    square of its height on the mesh, with a phase from its world position (a smooth noise about a metre across) so
    neighbouring plants never sway together, and gusts travelling over the field. The engine's frame clock drives
    it: the same leaves on every host and in every view of a split screen; the shadows move with them.
  - Smooth cut-out edges (`smooth_alpha`, alpha-tested materials such as a glTF MASK): alpha to coverage under MSAA
    (three.js r187's alphaToCoverage program; on WebGPU through three.c v0.187.21), hashed alpha on noise moved every
    frame under TAA without it. The engine picks the mode each frame from the scene pass's sample count.
  - Two-sided lighting (`two_sided_lighting`): a double-sided material's back faces lit with the front face's normal
    and normal map instead of the flipped one, so leaves with up-bent normals no longer go dark on the back.
  - Dithered fades (`fade_in_*`, `fade_out_*`): a screen-door that TAA resolves; two LODs given the same band
    crossfade.
  - Root colour (`root_color`, `root_height`, `tip_jitter`): the lower part of an instanced mesh takes its instance
    colour.
- TerrainScatter3D and `cw_scatter_def`: `wind_strength`, `wind_frequency`, `wind_direction`, `wind_gust`,
  `wind_gust_scale` (`wind`), `smooth_alpha`, `two_sided_lighting`, `fade_mode` (SHRINK, the default, or DITHER:
  instances dissolve over the fade and each LOD crossfades with the next over `lod_blend` metres round its switch,
  an instance in the band drawn by both), `tint_jitter` (a per-instance colour: brightness and a dry yellow or deep
  green), `root_from_terrain` and `root_height` (each instance's root in the terrain's colour under it). Any of them
  on gives the layer its own copies of its materials with the foliage parts; all off, a layer draws as before.
- `cw_terrain_albedo_at`: the terrain's colour at a point (its layers' mean albedo weighted by the control map, times
  the terrain's colour); `cw_terrain_scatter_cell_colors`: a cell's instance colours.
- Sample `foliage_field`: the GRASS tuft over two terrain layers from a play camera, and the scenes the gate
  measures from the picture. Gates `foliage` (native and romdev, GL and WebGPU, each check with a control that must
  fail) and `foliage-field`; `tests/foliage-perf.mjs` reports what each option costs. Measured from the picture, the same on every host and backend: wind 0.1 moves 1 m stems' tips 0.07 m (0.2: 0.14 m), neighbours uncorrelated (-0.12; control in one phase 0.99); `smooth_alpha` cuts card shimmer under a pan by 46% (MSAA 4x) and 31% (TAA); a card's back lit within 0.001 of its front (control: 0.38 darker); DITHER cuts the largest single-frame change at a LOD switch from 22/255 to 8/255; strength 0 with the part on draws the no-wind picture byte for byte, and scenes with none of it (terrain_demo's rocks and trees) byte for byte as v0.70.0. GPU on the 890M at 1920 x 1080 over a dense field: wind about 0.5 ms, `smooth_alpha` 0.4 to 0.7 ms, DITHER 0.5 to 0.9 ms.

- Terrain3D near-ground options (cartwheel/terrain.h, [Terrain](docs/guides/terrain.md#the-near-ground)). A terrain
  that uses none of them draws exactly as before, pixel for pixel, with the program it always had (`terrain_demo` and
  `open_world` at every preset, GL and WebGPU, byte for byte against v0.70.0; GPU time the same within the noise):
  - `blend_sharpness` on `cw_terrain_def` and the Terrain3D node (0.15 by default, the value the height blend always
    used): smaller is a crisper edge along the higher layer's shapes, larger a softer one; per layer with
    `cw_terrain_set_layer_blend_sharpness` and `layer<i>_blend_sharpness` (a pair uses the mean of its two).
  - Macro variation against a single layer reading as wallpaper from a play camera, both off by default:
    `macro_tint` (brightness and a little hue varied by world-space noise over `macro_tint_scale` metres, 40 by
    default) and `macro_layer` (a second read of each layer with a tile `macro_layer_scale` times larger, 4 by
    default, blended in by height from `macro_layer_near` to `macro_layer_far` metres, 0 and 60 by default).
  - Parallax occlusion on a layer's top-down projection: `cw_terrain_set_layer_parallax` and `layer<i>_parallax` (the
    depth in metres from the top of the layer's height to the bottom), within `parallax_distance` metres (30 by
    default). Steps per pixel follow the quality: none at Very Low and Low, 4 at Medium, 8 at High, 16 at Ultra.
  - `cw_terrain_set_shading`: the def's shading fields, live; the node applies a change of any of these properties at
    once.

  Costs on a Radeon 890M at 1920 x 1080 (`samples/terrain_detail` from its play camera, flagstones over two thirds of
  the frame, release build, the least of 3 interleaved rounds, the frame without the option 1.7 to 1.9 ms): rotation
  blend 0.62 ms GL / 0.80 WebGPU (against the same field drawn with the nearest texel's rotation), macro tint 0.63 /
  0.72, macro layer 1.00 / 0.89, parallax 1.03 / 0.90 at Medium, 1.20 / 1.13 at High, 1.77 / 1.66 at Ultra. About 0.6
  ms of any of them is the larger program that carries the options (the `terrainfx`, `terrainfxlow` and
  `terrainfxmin` surface parts), which a terrain draws with only while it uses one.
- Sample `terrain_detail` (a flat field of flagstones and sand, test switches `TD_*`). Gate `terrain-detail` (native
  and romdev, GL and WebGPU: each option measured from the picture, with controls, among them
  `CW_TEST_TERRAIN_NEAREST_UV=1`, each point's rotation from its nearest texel). Timing report
  `terrain-detail-perf`.
- `cw_post_prewarm(pipeline, &settings)` and `cw_pipeline_post_prewarms` (`cartwheel/pipeline.h`): the post passes a
  game turns on later (SSR, `ssr_backdrop`, SSGI, ...) prewarmed. Turning SSR on puts the gi part on every lit
  material of the scene, so the frame a style first turned it on built every material's programs and WebGPU pipelines
  for the scene and the SSR G-buffer, and the SSR passes' own: a night sea world fading in with SSR cost 213 to 304 ms
  of CPU on WebGPU and 138 to 172 ms on GL on the 890M (80 ms on the Steam Machine in a rhythm game). Given in
  `init`, the settings are kept; at the scene app's prewarm (the end of its warm-up, and of each loading phase) each
  pass they turn on and the current settings do not runs once with them in the shadow and post phases, its picture
  drawn into a pooled target of its own (kept while the settings are, so the chain has it when the pass comes on), and
  the scene is drawn once more with the gi part on, every object shown, into small targets of the scene target's
  format and samples; the part then comes off before the frame's own scene pass. Nothing of it reaches the frame.
- The scene prewarm, for an app that gives `cw_post_prewarm` settings: the same prewarm draws the scene once more with
  every object shown (hidden ones, instanced meshes of no instances), so what a style shows later builds nothing then
  (an app that does not keeps its warm-up as it was: an object hidden for good would be drawn in a state its program
  table was never surveyed with). The `pipeline` debug command reports
  `post_prewarms` and `scene_prewarms`.
- A Backdrop with `environment` on is captured whole by its prewarm, its faces blended and filtered as the tree's
  environment (into the tree's own targets, the scene's environment untouched), and the scene drawn lit by it (every object
  shown, the gi part and the SSR G-buffers too, when the post prewarm turns SSR or SSGI on). Its first shown frame then draws
  only its share of the next capture and filters nothing, lighting the scene from the prewarm's capture at a share of
  0.001 until the next one finishes (`env_every` frames). The `backdrop` debug command reports `env_prewarms`.
- samples/style_switch: a third world, a night sea (Water3D, environment on) that fades in with the highway's SSR and
  `ssr_backdrop` turned on (given to `cw_post_prewarm` in init); debug field `sw.sea_renders`.

### Changed
- The built-in GRASS tuft (TerrainScatter3D `shape = GRASS`, `cw_scatter_def_builtin`) reads as grass from a play
  camera: 12 curved blades of three segments tapering from 3 cm to a point (6 wider straight ones in the far LOD)
  instead of five flat 10 cm triangles, a dark root to a lighter tip, a few dry blades, normals bent up, every
  triangle drawn both ways round with one normal so a blade is lit the same from either side, and a per-instance
  colour (`tint_jitter` 0.25 for GRASS, also set by `cw_scatter_def_builtin`). A GRASS layer draws new program
  states (`+icol`, and no `+ds`): a game with GRASS scatter regenerates its program table (`./programs.sh`).
- three.c v0.187.21: `alpha_to_coverage` reaches WebGPU pipelines (it was GL only).
- The tree's environment targets of its backdrops (cube, blend faces, filter and filtered target) are kept when no
  backdrop lights the scene any more, so the next one's first frame makes none (`CW_TEST_ENV_FREE_ON_RESTORE=1` frees
  them as before).

### Fixed
- A control map whose uv rotation or scale changes from one texel to the next drew a straight seam on the line where
  the nearest texel changes: a point took its rotation and scale from its nearest texel alone. Where the texels round
  a point disagree, each layer is now read once for each rotation and scale among them and the reads are blended by
  the bilinear weights, by height (the stones of one rotation stand over the joints of the other), across one texel,
  with the gradients rotated and scaled per read (no mip seam). Measured on a quarter turn every other 4 m block: the
  brightness step across a block's edge went from 3.5 times the step inside the blocks (2.4 from a play camera) to
  0.74 (0.77), and at most 1.06 anywhere across the blend.
- A style change that first shows a world lighting the scene and turns SSR on no longer hitches: gate
  `backdrop-look-prewarm` holds the sea's first showing with SSR to 3 ms of CPU over the usual frame (890M through
  romdev: GL +1.3 ms, WebGPU +1.6 ms; control `CW_TEST_NO_PREWARM=1`: +138 to +172 ms GL, +213 to +304 ms WebGPU) and its
  first two frames' GPU time to its second showing's plus 0.25 ms (GL 4.61 vs 6.88 ms, WebGPU 4.55 vs 6.18; control
  `CW_TEST_NO_ENV_PREWARM=1`, the first capture on the first shown frame: +0.91 ms GL, +1.57 ms WebGPU over it). A
  test's first frame, where every prewarm runs, is still the same picture pixel for pixel as without them. Test
  switches `CW_TEST_NO_ENV_PREWARM`, `CW_TEST_NO_ENV_SCENE_WARM`, `CW_TEST_NO_SCENE_PREWARM`.

## v0.70.1 (2026-11-23)

### Added
- SpringBone3D, a skeleton modifier for secondary motion (`cartwheel/ik.h`): hair, braids, ponytails, beards,
  tails, coat tails and robe panels on bone chains lag behind the body, sway and settle back to the animated pose.
  A child of the model like the other modifiers, run in child order after the animation. Under it,
  SpringBoneChain3D nodes (`root_bone`, `end_bone`, `stiffness`, `damping`, `gravity`, `gravity_strength`,
  `radius`; read-only `tip_offset` and `tip_distance`) and SpringBoneCollision3D spheres and capsules on bones
  (`bone`, `shape`, `radius`, `offset`, `tail`) that keep every chain out of the body. Each joint's tail is a
  Verlet point kept in world space from tick to tick; drag acts only on the motion apart from the animation, so a
  steady walk leaves no lag. `active`, `influence`, `collisions`; `teleport_distance` and `teleport_angle`: a
  model that jumps further in one tick carries its chains along as they hang, with no whip; `reset` and
  `cw_spring_bone3d_reset` start them again from the animated pose; read-only `resets`.
  `cw_spring_chain3d_joint_world` and `cw_spring_collision3d_world` for drawing and tests; the `ik` debug
  request lists each chain's tip offset. Arithmetic, sqrt and the `cartwheel/math.h` functions only, so the
  pose hash is the same bits on every host. About 3 us a chain in a release cart on the 890M laptop.
  Guide: Animation, "Hair, tails and coats: SpringBone3D".
- Sample `anim_spring`: a generated person in a coat with a ponytail and two coat tails
  (`samples/anim_spring/make-character.mjs`), body, shoulder, thigh and head shapes, walking, stopping, spinning
  three turns, teleporting and walking back. Gates `anim-spring` (every host and both backends) and
  `spring-bone`, natively and on romdev, GL and WebGPU, each check with a control that must fail: the tips lag
  12 to 20 cm while walking and settle within 1 cm 18 to 62 ticks after the stop (control: the modifier off, no
  lag); no joint enters a shape during the spin (control: collisions off, 8.5 cm inside); after a 6 m teleport
  every tip matches an identical twin's to the bit (control: the jump check off, 55 cm of whip); pose hashes per
  60-tick window equal across hosts and backends. `unit-ik` covers the node's settle, sag, teleport, reset and
  collision. Scenes without SpringBone3D (anim_ik, skeleton_attach, ragdoll) draw and hash byte for byte as before.
- Prewarm of backdrops and looks: a style change (a Backdrop world fading in from opacity 0, a look pair set) no
  longer builds what it draws on the frame it first appears. A scene app (`cw_scene_app`) prewarms every Backdrop of
  its tree and every look made so far at the end of its warm-up, in its last render under the loading screen (a run
  with no warm-up render, a test, in its first frame), and again at the end of each loading phase
  (`cw_loading_begin`): each world drawn once with its hidden root shown for that render and its picture blended at
  opacity 0, each look drawn alone and in a blend into the pass's own target at its own stage (with the dither tone
  options' small targets and programs, the half blocks' history). Nothing of it reaches the screen,
  and nothing costs anything a frame after it: opacity 0 and an unset look are still free. Measured on the 890M with
  a release cart through romdev, the worst frame of each first showing over the usual frame (4.3 ms), GL / WebGPU:
  a fire canyon fading in +40 / +61 ms of CPU before, +1.0 / +0.5 ms now; ASCII +9 / +35 before, +0.6 / +0.7 now;
  half blocks with a palette +3 / +7 before, +0.9 / +1.1 now; a one-bit Bayer dither at the DISPLAY stage +46 / +134
  before, +1.5 / +0.3 now; a stage in volumetric haze +16 / +44 before, +0.7 / +1.0 now.
- `cw_backdrop_prewarm(node)` and `cw_backdrop_prewarms` (Backdrop `prewarms`, read-only; the `backdrop` debug
  command reports it): a backdrop added, or a world built in code, after the warm-up is drawn once at the next frame
  whatever its opacity. An `environment` capture is still made on its first shown frame.
- `cw_look_prewarm(pipeline, look)`, `cw_look_prewarm_all(pipeline)` and `cw_pipeline_look_prewarms`
  (`cartwheel/look.h`): a look made later, or drawn by another pipeline (a SubViewport's), is drawn once at the next
  frame without being set.
- samples/style_switch: a note highway over two backdrop worlds (a fire canyon with flames, embers and haze; the
  backdrop sample's stage of volumetric spots) hidden at opacity 0, and three looks (ASCII, half blocks with a
  palette, a one-bit Bayer dither with the tone options at the DISPLAY stage), each shown on a schedule the first time
  and again; debug fields `sw.tick`, `sw.event`, `sw.fire_renders`, `sw.stage_renders`.
- Profiler zones for first-use work (`cartwheel/profile.h`): `pass.program_gl` (a pass program compiled and
  linked), `pass.pipeline_wgpu` (a pass's WebGPU pipeline made for a new target, blend or sample count),
  `look.program`, `look.ascii_prepare`, `look.ascii_atlas`, `look.prewarm`, `backdrop.world` and
  `backdrop.prewarm`.
- Gates `backdrop-look-prewarm` (style_switch's cart through romdev on GL and WebGPU, every frame timed: each change's
  frames at most 3 ms of CPU over the usual frame, a first showing's first two frames (on a quiet GPU) at most 1.5x
  the usual frame, or its second showing's worst or the three frames before it + 1.5 ms, of wall time; control
  `CW_TEST_NO_PREWARM=1`, the warm-up without the prewarm, must cost a first showing at least 8 ms of CPU; nothing of
  a prewarm is seen: a test's first frame, where it runs, is the same picture without it (control
  `CW_TEST_PREWARM_SHOW=1`: the worlds at opacity 1, the looks drawn after the pass's real run), and unseeded the
  frame whose render ran it shows the loading screen alone (control: a frame of play)) and `unit-looks` (the
  blue noise table, below).

- `CW_TEST_WARM_SLICES=N` (test switch, `src/scene/runner.c`): the warm-up's shader phase renders at least N slices a
  frame whatever the clock says; gate `warm-states` runs with 4, so a loaded machine (one slice spending the frame's
  12 ms budget) no longer leaves it with no later slice to check.
- Sample `fog_transparents` (a lit alpha-blended panel, an additive panel, additive flames and alpha-blended smoke on
  a plain in height fog, crossing the horizon) and gates `fog-transparents`, `fog-transparents-vfog`,
  `fog-transparents-split`, `fog-transparents-backdrop`, `fog-transparents-nofog` and `fog-transparents-checks`: every
  preset, volumetric fog, a split screen and a Backdrop, natively and as the dual cart on romdev, GL and WebGPU; an
  additive surface's light is its unfogged light times the fog's transmittance at its own distance, above and below
  the horizon alike, and an alpha-blended one is the background blended with its colour fogged at its distance.
  Controls: `CW_TEST_FOG_OVER_TRANSPARENTS=1` (the fog over everything by the depth behind it, as before) and
  `CW_TEST_FOG_NO_HFOG=1` (three.c materials without their own fog). The `hidden_vis` and `runtime_nodes` tables
  gained their transparent materials' fog states.
- Debug field `look.tone_small` (1 when the tone options ran in small targets). Sample `looks_onebit` takes
  `ONEBIT_KIND=diffuse` and `ONEBIT_XFADE=N` (a fade from the one-bit look into half blocks at SCENE and back with
  `ONEBIT_XREV=1`, `ONEBIT_XT=t` to hold it). Gate `looks-display` checks the tone once a dither pixel against the
  tone in every screen pixel (`CW_TEST_LOOK_TONE_EACH_PIXEL=1`; control `CW_TEST_LOOK_TONE_NO_MARGIN=1`), a fade
  across stages both ways with no step at either end (within 2/255 in every 32x32 tile; control
  `CW_TEST_LOOK_ONE_STAGE=1`, the old rule, steps by 5/255) and through the flash check, and the pair rule. Gate `looks` checks half blocks on a palette at DISPLAY under TAA over 17 frames (control
  `CW_TEST_HALFBLOCK_NO_HOLD=1`); sample `looks` takes `LOOK_STAGE=display`. Timing
  report `looks-tone-perf` (GPU ms before and after, GL and WebGPU, with the load and the GPU clock).- A start angle for particles: `angle` (radians) and `angle_random` (0..1, a share of a full turn centred on
  `angle`) on GPUParticles3D and GPUParticles2D. Billboards used to start at a random turn every time, so an upright
  flipbook (flame tongues, a rising wisp) came out tilted every way; with `angle_random 0` every particle starts at
  `angle`, and a camera-facing billboard at angle 0 stays upright on screen however the camera circles or tilts.
  GPUParticles3D turns counter-clockwise as the camera sees it (MESH: about each particle's own random axis;
  STRETCHED ignores it, its velocity sets the turn); GPUParticles2D turns clockwise with y down, as Node2D rotation.
  `spin` still adds on top. The defaults (`angle 0`, `angle_random 1`) draw exactly what they drew before, pixel
  for pixel (fx_particles, fx_particles2d, fx_explosion and fx_bursts, natively and on romdev, GL and WebGPU).
  Guide: Explosions and distortion, "Upright flames: the start angle".
- Sample `fx_particle_angle` (upright arrows from both node types while the camera circles) with gates
  `fx-particle-angle` (every host and both backends) and `particle-angle`: each arrow's turn measured from the
  picture, natively and on romdev, GL and WebGPU: `angle_random 0` keeps every arrow upright at three points of the
  camera's circle (control: `angle_random 1` fails it, 3D and 2D), `angle 0.7` turns every arrow by 0.7, `spin`
  turns every arrow by the same amount from its start angle (control: no spin turns none), and STRETCHED sparks at
  a set angle draw the default picture (control: a billboard system at that angle changes it).
### Fixed
- The skeleton modifiers' rest pose (LookAtModifier3D's `forward_axis` and `offset`, SpringBoneCollision3D's
  offsets) is the skin's bind pose, read from its inverse bind matrices, and no longer whatever the bones held when
  the modifiers first ran. A game that built a model, its AnimationTree and its modifiers and advanced the tree before
  the first modifier phase got its first animated frame as rest, and a look-at aimed 13 degrees of yaw and 15 of
  pitch off. Gate `ik-bind-rest`: a skinned head turned and pitched before the modifiers bind still aims at its
  target (0.000 rad; control `CW_TEST_IK_REST_CURRENT=1`, the old rest: 0.345 rad).
- runtime-nodes' SubViewport leg waits for each frame on Mesa's lavapipe alone (`CW_TEST_WGPU_SYNC_LAVAPIPE`, matched
  by the adapter's name): lavapipe faults in its own rasterizer there with frames in flight (from v0.67.0 on, never
  on SwiftShader or a GPU, never with the wait), and failed CI. An unsynced lavapipe run is still reported, not
  gated, so a Mesa that fixes it shows.
- The first frame any dither look drew (the Bayer pattern too) cost 46 ms of CPU in a cart: the looks' 64 x 64 blue
  noise tile was computed there (void and cluster). It is now a table the engine ships
  (`src/render/look_blue_noise.h`, made by `tools/gen-look-blue-noise.c`): the same bytes, so every dither and
  `cw_look_blue_noise()` draws what it drew; `unit_looks` runs the void and cluster again on every host (native, the
  cart on GL and WebGPU) and holds the table to it.
- Height fog fogged transparent and additive surfaces by the depth of the opaque scene behind them, not their own
  distance: the fog is a pass over the finished scene that reads the depth buffer, and a transparent surface writes no
  depth, so each of its pixels took the fog of whatever lay behind it. Flames standing on a plain 38 m away were crisp
  over the sky and washed into blurred blobs below the horizon, with a hard line along it, because each pixel there
  took the fog of ground 80 m and more away; lowering the density, moving the ground or turning soft particles off
  only moved the line. Now, while a fog draws (height fog or volumetric, in the main scene, a split screen's views or
  a Backdrop's world), the scene pass draws the opaque queue, the fog draws over the opaque picture, and the
  transparent queue (every transparent and transmissive three.c material, as the new EFFECTS pass `transparents`),
  the GPU particles and the trails draw after it, each fogged in its own shader at its own distance: an
  alpha-blended surface turns into the fog's light, an additive one fades toward nothing (light added through thick
  fog adds nothing), a multiplied one toward white. three.c materials take it through the new `hfog` shading part,
  which the engine puts on every transparent material of a scene with fog: new program states (`x...hfog`), so run
  `tools/programs.mjs` on a game with transparent materials in fog (a missing state is reported as always). In
  volumetric fog the particles and trails look the froxel grid up at their own distance; three.c's transparent
  materials take the fog's analytic medium lit by the grid's ambient light and its sun. A scene with fog and nothing
  transparent draws as before, byte for byte (fog_valley, fog_shafts and open_world at every preset, GL and WebGPU),
  and so does a scene with transparent surfaces and no fog. On Very Low and Low the fog runs as a pass of its own,
  rather than inside the tone mapping pass, while anything draws after it. Transparent surfaces drawn after the fog
  go into the resolved scene, so with MSAA their edges are smoothed by the antialiasing pass. GPU time on the
  Radeon 890M at 1280 x 720 (`samples/fog_transparents`, every pass, against the old order): GL +0.01 to +0.03 ms a
  frame, WebGPU within its noise.
- `tools/run-cart.mjs --host romdev` stepped a whole run in one call, so a cart loaded unseeded (`--warmup-spread`, as
  the cart survey's player runs load it) never got past its loading screen on GL: the shader phase waits on the
  driver's parallel shader compile, which finishes in real time, and one fast call never let those completions land
  (destructo and detexto sat at "Compiling shaders", `cw.loading` 21 of 200, for good). It now steps in calls of at
  most 150 frames (frame steps and pad-only input sequences alike, a held pad carried across calls), as a player's host
  and 150-frame steps reach the title; a seeded run's frames are byte for byte the same. Control
  `CW_TEST_RUNCART_ONE_STEP=1` (the one call, as before) stays at the loading screen.
- A dither look's tone options cost many times what they should when a dither pixel is larger than a screen pixel:
  each screen pixel worked its dither pixel's tone out again, so a dither pixel of n x n screen pixels took its mean
  colour n^2 times and the unsharp mask (`sharpen`) nine times that. The tone is now worked out once a dither pixel,
  in small targets (the brightness of every dither pixel the mask reaches, then the mask, gamma, contrast and the
  depth outlines, then the threshold in each screen pixel), for the ordered and the diffused dither; one dither pixel
  a screen pixel keeps the single pass (nothing to share there). GPU ms of the one-bit look at DISPLAY with every
  tone option at 1920 x 1080 on a Radeon 890M (`tests/looks-tone-perf.mjs`, release build, the median of 5
  interleaved rounds; clock 1650 MHz mean, never at the floor; load 3.5 to 4.3):

  | dither pixel (1080 line) | GL before | GL after | WebGPU before | WebGPU after | the mask's own cost, GL / WebGPU before -> after |
  |---|---|---|---|---|---|
  | 1 (output pixels) | 0.31 | 0.32 | 0.55 | 0.53 | unchanged (the same program) |
  | 2, Bayer | 0.48 | 0.19 | 1.22 | 0.25 | 0.22 / 0.93 -> under 0.01 |
  | 6 | 2.99 | 0.13 | 7.45 | 0.47 | 2.25 / 6.42 -> under 0.01 |

  The picture is the one the tone in every screen pixel drew: 0 to 0.007% of the pixels differ (a tone on its
  threshold the compiler rounds differently), and the look still matches the reference pass within 0.051% (bound
  0.2%). The look as a cart on romdev (GL, 890M) went from 0.62 to 0.27 ms over the plain frame.
- A blend between looks of two stages (`cw_pipeline_set_looks`: a dither at DISPLAY and half blocks at SCENE, say)
  was drawn at DISPLAY the whole way, so when it was over the SCENE look alone was drawn at SCENE (bloom and the tone
  curve after it) and the picture stepped in one frame (by up to 5/255 in a 32x32 tile in `looks_onebit`). Each look of a pair is now drawn at its own stage: a blend across stages runs at
  both, each stage blending its own look with the picture it gets by the pair's weight and mask, so it starts on the
  first look's own picture and ends on the second's, and setting the end look alone changes nothing on screen. The
  rule "a pair is drawn at DISPLAY when either look asks for it, whatever the weight" is gone; a pair of looks of one
  stage, and a look with the plain scene, draw as before. Debug field `look.stage` is 2 when both stages ran.
- Half blocks quantised to a palette or to levels flickered at the DISPLAY stage under TAA: the finished picture moves
  a little with the jitter, and a square whose mean sat on a palette boundary flipped colour (in `samples/looks`:
  up to 144 pixels in 4 frames of 17 at 1080p; at SCENE, TAA after the look smoothed it). A pixel now keeps last
  frame's palette colour while it stays within 0.03 display steps of the nearest, and a level while within 0.15 of a
  step past its middle, at either stage (history per view, as the ASCII glyph hold): a still camera holds still.

### Changed
- three.c v0.187.20 (`t3_renderer_render_transparent`: the transparent queue alone, over what the target holds).

## v0.67.0 (2026-11-23)

### Added
- One-bit edges for a game's own 2D drawing (cartwheel/render2d.h), the edges the game shell's two-colour menus use:
  - `cw_r2d_set_one_bit(on)`: later text, sprites and shapes of the pass draw each pixel half covered or more in its
    colour at full alpha and leave the rest untouched (no blended glyph rim, circle edge or scaled sprite edge; a
    colour's own alpha is dropped too; tilemaps unchanged). `cw_r2d_one_bit()` reads it. Off by default, off at
    `cw_r2d_begin`.
  - `cw_r2d_set_one_bit_paper(paper)`: while one-bit is on, every text outline and shadow (the style's own, and the
    player's Text background outline or panel) draws in the paper, opaque. {0,0,0,0} (the default, and at
    `cw_r2d_begin`) leaves their colours.
- `cw_prompt_set_two_colour(on, ink, paper)` (cartwheel/prompt.h): button prompts in two colours, every glyph's fill,
  legend and words in ink, its backing and the words' outline in paper, opaque, with one-bit edges on the prompt's
  own draws; stays until changed. `cw_prompt_two_colour()` reads it. The shell's two-colour menus use their own ink
  and paper and give the game's setting back when they close.
- Sample `r2d_onebit` (a HUD in two colours over paper and a one-bit picture: text with an outline and a shadow, plain
  text, text with prompts, prompt glyphs, shapes and a rotated sprite) and gates `r2d-one-bit` (natively and on romdev,
  GL and WebGPU, at 100% and 200% text: every pixel ink or paper with the Text background off, Outline and Panel;
  each line's ink within 8% of the blended picture's coverage; controls: the setters not called, a cut at 0.95
  coverage; the setters called off is the frame drawn without them byte for byte) and `r2d-onebit` (every host).
  Without the new calls every frame is byte for byte as before (`r2d_text`, `prompts` and the shell's two-colour
  screens checked against v0.65.1 on GL and WebGPU).

## v0.66.1 (2026-11-23)

### Fixed
- Saving a scene whose root is itself an instance of another scene (`[node name="World" instance=1]` at the top, as
  samples/runtime_nodes' world_decl.cwscene) wrote the instanced scene's own children again as plain nodes, so the
  saved file loaded with them twice (the editor's lossless check: "6 children became 11"). They are now compared
  against a fresh instance and written only where they differ, as below any other instance; the editor-scenes gate
  passes again.

## v0.66.0 (2026-11-23)

### Added
- Backdrop reflections (`cartwheel/backdrop.h`): a Backdrop's `environment` (off by default) makes its world the
  scene's image-based light, so glossy and rough surfaces reflect it. The world is captured as a cube from its
  camera's position by its own renderer after its picture (`env_resolution`, 128 texels a face, linear HDR;
  `env_every`, 4: the six faces over the first frames of the cycle, the filter in the last; the lower effects presets
  spread it wider), and the captures of every lighting backdrop are blended by the share of the picture each has (its
  opacity, what the backdrops in front of it leave, its exposure over the scene's) over the scene's own environment by
  the share of the background left, then prefiltered (three.js r187's PMREMGenerator) into the scene's environment when
  a capture finishes. A cross-fade fades the reflections with the pictures; with no backdrop lighting it the scene's
  own environment is back. Read-only `env_captures`; the `backdrop` debug command reports the captures and the tree's
  environment.
- `cw_post_settings.ssr_backdrop` (PostProcess `ssr_backdrop`, off by default): a screen-space reflection ray that
  finds nothing of the scene on screen goes on toward where its direction lands on screen and, when nothing of the
  scene stands in the way, takes the backdrops' pictures there (blended at half size, linear HDR), so a near mirror
  shows a backdrop's lasers and spots sharp. Weighted as a hit is, faded at the screen's edges; a hit takes the scene,
  else the backdrop, else only the environment's reflection in the lit image remains. Its own trace program: with it
  off the trace is the one it was.
- Water3D's planar reflection shows the backdrops where its mirrored view finds nothing of the scene (the backdrops'
  environment at its sharpest level as the reflection's background), so a sea in front of a stage backdrop mirrors the
  stage's lights.
- samples/backdrop: the lane a glossy dark road reflecting the stage's lamps (new emissive lamp heads) and laser and, as
  the sea fades in, the sunset; modes mirror, mirrorsea, mirrormix, mirrorsplit and water; switches BD_ENV, BD_SSR,
  BD_EVERY, BD_ARRAY, BD_HIDELANE.
- Gates backdrop-env, backdrop-env-split (one pass), backdrop-env-water and backdrop-env-checks
  (`tests/backdrop-env.mjs`, GL and WebGPU: the reflection, the cross-fade's 50/50 blend, the screen-space fallback,
  the water, split screen per view and in one pass, each with a control; with `--baseline` the frames with both off
  byte for byte the build before them); backdrop-checks also holds opacity 0 byte-identical to no backdrops with
  environment and ssr_backdrop on.

### Fixed
- GL: a backdrop whose world drew spot shadow tiles (volumetric fog's lights) left the viewport and scissor of the last
  tile behind, and the scene's first render of the frame, the G-buffer of its screen-space reflections, drew into that
  rectangle: the scene showed no screen-space reflections at all. The frame's viewport and scissor are put back after
  the worlds draw.

### Changed
- With environment and ssr_backdrop off (the defaults) frames are byte for byte as before (neither new pass runs), but
  for the GL fix above.

## v0.65.1 (2026-11-23)

### Fixed
- A Backdrop's or a SubViewport's world whose draws had no program in the app's tables went unreported as soon as
  another tree's list changed: the debug fields `cw.three.missing_states` and `cw.three.missing`, and the red banner,
  held only the last tree to change, so the gates and the cart survey (`tools/programs.mjs --carts`) never saw a
  world's skipped draws (water, particles or a mesh added to a world from code while the game runs, say) and the cart
  shipped drawing nothing there. They now hold every tree's states for the run; `cw_pipeline_missing_states` is still
  one tree's. A table that lacked such states gets them on the next survey.

### Added
- Sample `runtime_nodes` and gate `runtime-nodes`: a node of every type that owns render passes or per-frame GPU work
  (GPU particles with an attractor, a trail, screen and mesh decals, omni, spot and cascaded sun lights, height fog with
  a fog volume, a shockwave, an explosion, water, a reflection probe, a light probe grid, cloth) made with
  `cw_node_new` and added while the game runs draws the declared nodes' picture in the main tree, a Backdrop's world
  and a SubViewport's world (natively and as the dual cart on romdev, GL and WebGPU: no pixel more than 16/255 apart,
  every type's counter equal; control: nothing added); a world's skipped states are reported with the main tree's
  (control: `CW_TEST_MISSING_LAST_TREE=1`, the old last-tree list, loses them).

## v0.65.0 (2026-11-22)

### Added
- Two-colour menus for a game whose picture has two colours (a one-bit dither): `cw_shell_desc.two_colour` with `ink`
  and `paper` (cartwheel/shell.h). Every pixel the shell draws on the loading, title, pause, Settings, Graphics and
  join screens, their hint rows' button prompts and "Starting..." is then the ink or the paper, opaque:
  - no see-through dimming layer: the screens are a sheet of paper, or over a picture (`draw_background`, or the pause
    menu over play) the picture stays as it is and each line of text sits on a paper plate;
  - text has one-bit edges (a pixel is ink when the glyph covers half of it or more, which keeps every stroke at 100%
    and 200% text) and a thin paper outline in place of the dark one; marks, frames and button prompts are one-bit too,
    and a prompt's in-between tones (the dimmer second stick, a touch button's tint) go;
  - the selection shows by shape in ink: COLOUR draws as INVERSE (an ink plate, its text in paper), MARKER and
    UNDERLINE draw their mark in ink; the join screen's seats are paper in an ink frame, a taken seat's frame heavier.
- `cw_shell_set_colours(accent, selection_text, ink, paper)` and `cw_shell_set_two_colour(on)` change the menus from the
  next frame they draw (a game whose player picks another look in Settings); `cw_shell_two_colour()` reads the mode.
  Debug fields `shell.two_colour`, `shell.ink` and `shell.paper` (0xRRGGBB).
- `cw_quality_menu_style.two_colour`, `ink` and `paper` (cartwheel/quality_menu.h): the Graphics page in two colours
  for a game that draws it itself.
- Samples `shell_settings` and `shell_join` take `SHELL_TWO_COLOUR=1` (with `SHELL_INK`, `SHELL_PAPER`, `SHELL_TWO_BG=1`
  and `SHELL_SWITCH_AT`, `samples/common/shell_two_colour.h`); gates `shell-two-colour` (natively on GL and WebGPU at
  100% and 200% text: every pixel ink or paper on all five screens, on paper and over a one-bit picture; each line's
  ink within 8% of the blended text's coverage; a colour switch on the frame it is made; controls: the mode off, a cut
  at 0.95 coverage, the switch without the setter), `shell-two-colour-title` and `shell-two-colour-graphics` (every host).
  Without the mode the shell's frames are byte for byte as before.

## v0.64.1 (2026-11-22)

### Fixed
- A node hidden by an ancestor, or by its own `visible`, drew and ran anyway when its type draws outside the mesh path: a
  GPUParticles3D under a hidden Node3D, or with `visible` off itself, simulated and drew its flames. One rule now holds for every type, `cw_node_visible_in_tree`
  (cartwheel/scene.h): a node is shown when it and every Node3D, Node2D and CanvasLayer above it are visible. Hidden,
  it draws nothing and its per-frame work stops; shown again it goes on (the table in the scenes guide, "Visibility"):
  - GPUParticles3D: its clock stops (no step, GPU work or draw, `cw_particles_burst` ignored) and it resumes from the
    particles it had, spawning where the emitter is then; a hidden ParticleAttractor3D or ParticleCollider3D acts on
    nothing. GPUParticles2D: not stepped while hidden (the canvas already did not draw it), resumes as it was.
  - Trail3D keeps no samples while hidden and grows again from the node when shown.
  - Decal3D: a screen decal under a hidden parent drew (only its own `visible` was read); a mesh decal's pieces, which
    are children of the surfaces it was clipped onto, drew whatever the decal's parents said. Both hide now, and a
    hidden mesh decal is not clipped again until shown.
  - Lights: a hidden light already lit nothing (three.c and the clustered lights walk the hierarchy), but a light hidden
    by a parent still made its shadow map or cascades and lit the volumetric fog. It does neither now.
  - FogVolume3D, Shockwave3D (paused; `cw_shockwave_fire` ignored) and Explosion3D (paused; `cw_explosion_fire` and
    autostart wait) under a hidden parent no longer draw or run.
  - Water3D under a hidden parent made its reflection and refraction renders and its underwater pass, and stepped its
    ripples: none of it runs now (its waves still answer `cw_water_height_at`, Buoyancy3D still floats).
  - ReflectionProbe3D and LightProbeGrid3D under a hidden parent captured and shaded: they bind to no draw and capture
    nothing now, and go on where they were when shown.
  - Cloth3D and Rope3D meshes live in the scene's root, so a hidden parent never hid them: they hide now, are not
    stepped, and are rebuilt at rest in their frame when shown (a LINKS rope's bodies are physics and go on).
  - A SubViewport under a hidden parent rendered and ticked its own world: it does neither now, keeping its last picture.
  - A Backdrop under a hidden parent drew its world behind the scene and ticked it: it does neither now.
  - VisibleOnScreenNotifier3D / 2D under a hidden parent reported on screen: it is off screen now.
  - A MeshInstance3D under a hidden parent took part in the VisibilityManager's culling, queries and impostors (an
    impostor could draw it): it is left out now. Terrain3D already followed the rule; it uses the shared function now.
- The stats count what is hidden: `cw_particles_stats.hidden`, `cw_decal_stats.hidden`, `cw_water_stats.hidden`,
  `cw_gi_stats.hidden`. The `visible` property docs of Node3D and Node2D state the rule.
- Sample `hidden_vis` and gate `hidden-vis`: each type under a hidden Node3D (and a Node2D), natively and as the dual
  cart through romdev, GL and WebGPU: hidden draws the picture of the same scene without them, pixel for pixel, and
  moves none of their counters, and so does each node hidden by its own `visible` under shown parents; shown again
  they draw and run, the particles' and the shockwave's clocks resumed where they stopped. Its controls,
  `CW_TEST_HIDDEN_SELF_ONLY=1` (a node's own `visible` only) and `CW_TEST_HIDDEN_PARENTS_ONLY=1` (its ancestors
  only), each fail the picture and every type's counter. A visible tree draws as before, pixel for pixel.

## v0.64.0 (2026-11-22)

### Added
- Look stages (`cartwheel/look.h`): `cw_look_desc.stage`, `CW_LOOK_STAGE_SCENE` (the default, before bloom and the
  tone curve, as before) or `CW_LOOK_STAGE_DISPLAY`: the look drawn last, in the POST pass "looks_display" at order
  9900 (after the tone curve, the grade, anti-aliasing, the lens and a game's own POST passes; the HUD still after),
  on the finished picture in linear light, its colours shown as they are. A dither there puts exactly its two colours
  on screen. A pair is drawn at DISPLAY when either look of it asks for it, whatever the weight. In split screen it
  runs in each view, or once over the laid-out views after a shared post chain (without the views' depth there).
- Dither tone options (`cw_look_dither`), all off by default: `hue_value` (saturated colours by their value, keyed
  by a saturation smoothstep `hue_from`..`hue_to`), `grey_gain` (luminance times a gain, the highlights kept from
  `keep_from` to `keep_to`), `sharpen` and `sharpen_radius` (an unsharp mask), `outline`, `outline_from`,
  `outline_to` (depth outlines: the relative Laplacian of 1 / linear depth, taken as the brighter), `gamma` (before
  the contrast). A setting left at 0 is its default.
- `cw_look_dither.output_pixels`: `pixel` counts screen pixels instead of pixels of a 1080 line picture (1: one
  dither pixel per screen pixel at any resolution).
- CUSTOM looks get `cw_look_stage()`, `cw_look_depth(px)` (as the depth buffer holds it) and
  `cw_look_linear_depth(px)` (view-space distance), the same on GL and WebGPU, the engine's thresholds
  `cw_look_bayer(px)` and `cw_look_blue_noise(px)`, and `cw_look_to_display` / `cw_look_from_display`, in GLSL and WGSL.
- Shell selection styles (`cartwheel/shell.h`): `cw_shell_desc.selection`, `CW_SHELL_SELECT_COLOUR` (the default, as
  before), `_MARKER` (a caret before the row), `_UNDERLINE` (a bar under it), `_INVERSE` (a plate of the accent behind
  it, its text in `selection_text`), on the title, pause, Settings and Graphics lists and the join screen's taken
  seats; `cw_shell_set_selection` and `cw_shell_selection_style` at runtime; debug field `shell.selection`.
  `cw_quality_menu_style` gains `selection` and `selection_text` for the Graphics page drawn on its own.
- Sample `looks_onebit` (and `looks_onebit_720`): a one-bit look of the finished frame (DISPLAY, blue noise, every
  tone option, one dither pixel per screen pixel) beside the game pass it reproduces; on the same frame and
  thresholds the two differ in 0.05% of the pixels (the pass rounds its tone to a half float). It costs about 0.31 ms
  on GL and 0.50 ms on WebGPU at 1920x1080 on a Radeon 890M. `shell_settings` and `shell_join` take
  `SHELL_SELECTION`.
- Gates `looks-display` (the look against the reference pass within 0.2% of the pixels, two colours on screen, each
  tone option alone, output pixels, the stage rule, split screen, still frames, the flash check, each with a control
  that must fail), `shell-selection` (each style on every list, nothing else changed, COLOUR byte for byte the
  default), `look-onebit`, `shell-select-inverse`.

### Unchanged
- Without the new settings every frame is byte for byte the one before them: the `looks` sample (every kind, blends,
  split screen, the tour) and the shell samples on GL and WebGPU.

## v0.63.0 (2026-11-22)

### Added
- Water3D is lit by the scene's own light when the tree has no ProceduralSky: its new `sun` property (the path of a
  DirectionalLight3D), else the tree's first DirectionalLight3D. That light's colour times energy and its direction
  drive the glint, the light through the crests (`scatter`), the body's light, the caustics, the view from under the
  surface and how much shows through it (`see_light`, a scene light counting by its share of a ProceduralSky's full
  sun), so a night sea under a moon has its moon path and moonlit crests. A hidden light lights nothing.
  `cw_water_stats` gains `sun_light` (1: the last surface was lit this way). With a ProceduralSky the sky's sun lights
  the water as before, byte for byte.
- Sample `water_night` (a black background, no ambient light, a low moon, an additive backdrop of disc, halo, horizon
  glow and shore lights on a layer of its own) and gate `water-night`: native and romdev, GL and WebGPU, the moon path
  and the reflected backdrop at reflectivity 1, the background mirrored with reflection off, a split screen of two
  views in one pass, and a ProceduralSky scene byte-identical with the old paths forced. Its controls force each old
  path (`CW_TEST_WATER_SKY_ONLY=1`, `CW_TEST_WATER_REFL_LAYER0=1`, `CW_TEST_VIEWS_BG_CLEAR=1`) and must fail.

### Changed
- A Water3D in a scene with no ProceduralSky and a DirectionalLight3D now takes its look from that light (above):
  the body is lit by it instead of drawn at full light, and its glint and crest light show. Set the light's energy,
  or the water's `scatter` and `glint`, to tune it.

### Fixed
- Water3D's planar reflection and refraction draw what the view's camera draws: its `cull_layers`. They drew layer 0
  only, so a backdrop on a layer of its own (a moon disc, a sky gradient, horizon lights) was missing from the
  reflection and water at a high reflectivity drew black. Transparent and additive meshes were never skipped: they
  reflect, sorted as the main picture sorts them.
- Water3D with no planar reflection drawn (reflection off, or Low) and no environment to stand in for it (no
  ProceduralSky and no environment map) mirrors the scene's background colour (else the clear colour) instead of
  black.
- WebGPU split screen in one pass drawn view by view: a scene with a background colour (a WorldEnvironment, no sky
  texture) cleared the whole target for each view, so every view but the last was black. The first view clears to it
  and the later ones keep the views before them, as on GL.

## v0.62.0 (2026-11-22)

### Added
- Looks (`cartwheel/look.h`): post passes that restyle the 3D picture, two at a time, blended by weight.
  `cw_look_new(&desc)` (start from `cw_look_default(kind)`) makes a look of one of these kinds: `CW_LOOK_ASCII`
  (character cells matched to the shapes in them, glyph set, ramp and font of your own, neon push, a halo, a glyph
  hold), `CW_LOOK_HALFBLOCK` (upper half block cells: a top and a bottom colour per cell, each the scene's mean over its
  square, optionally quantised to levels or a palette), `CW_LOOK_DITHER_ORDERED` (one bit a pixel against 8x8 Bayer
  or blue noise) and `CW_LOOK_DITHER_DIFFUSE` (one bit a pixel by a few parallel direct binary search sweeps from a
  blue noise start: error diffusion's look without its scan-line shuffle), both in two colours of your choice, and
  `CW_LOOK_CUSTOM` (a GLSL and WGSL `look()` of your own with helpers and 16 parameters). `cw_look_set` changes one
  live, `cw_look_free` frees it.
- `cw_pipeline_set_looks(p, a, b, t, &how)`: the pair a pipeline draws and the weight from a to b, blended as a cross
  fade, a dissolve through a noise mask or a wipe along a direction with a soft edge (`cw_look_mix`); a null look is
  the plain scene. Both looks read the same scene colour (one "looks" POST pass at order 295, after automatic exposure,
  before bloom, so the looks glow); weight 0 and 1 draw one look alone. With no look set the pass does not run and the
  frame is byte for byte the one without looks.
- Grids are anchored to each view's pixels and every look is a function of the frame (plus the ASCII hold), so a
  still camera's frames do not change. Looks work per view in split screen and in the one-pass split screen.
- `cw_pipeline_set_look_boxes`: up to 16 HUD rectangles where the looks are dimmed or left out (the plain scene
  shows), so HUD text reads.
- `cw_pipeline_measure_looks` and `cw_pipeline_look_luminance`: each drawn look's mean luminance, reduced on the GPU and
  read back a frame later, to match brightness across a blend.
- Cost at 1920x1080 on a Radeon 890M, any preset: ASCII 0.24 to 0.41 ms on GL and 0.48 to 0.67 ms on WebGPU, half block
  0.12 to 0.21 / 0.40 to 0.52, the ordered dither 0.11 to 0.18 / 0.24 to 0.51, the diffused dither 0.61 to 0.77 / 0.82
  to 0.94, a custom look 0.09 to 0.18 / 0.17 to 0.23, a fade between two looks their sum and about 0.3 ms more.
- Sample `looks` (and `looks_perf` at 1920x1080); gates `looks` (each look against what it promises, both ends and the
  middle of every blend, still frames, split screen one pass against view by view, the flash check over a half-second
  blend, each with a control that must fail), `look-ascii`, `look-halfblock`, `look-dither`, `look-split`.

## v0.61.0 (2026-11-22)

### Added
- Backdrops (`cartwheel/backdrop.h`): a `Backdrop` node draws a whole 3D world of its own (`scene = "stage.cwscene"`:
  its own camera, lights and shadows, sky, height fog and volumetric fog, particles, water) behind the scene, in place
  of the scene's background, with an `opacity` (0 to 1) and an `order` (lower is further back), so two backdrops
  cross-fade while the scene stays on top. `cw_backdrop_set_opacity`, `cw_backdrop_opacity`, `cw_backdrop_set_order`,
  `cw_backdrop_tree`, `cw_backdrop_root`, `cw_backdrop_renders`, `cw_backdrop_last_cpu_ms`; the debug command
  `backdrop`.
- Each backdrop renders its world at the scene's full size into a linear HDR picture through its own pipeline (its
  shadows, sky, scene, effects, fog and its depth-reading post passes). The new "backdrop" pass (OPAQUE, before the
  scene pass) blends the pictures into the scene target over the scene's own background, and the scene pass keeps that
  colour and draws no background, so the scene's opaque, transparent and additive surfaces are exactly what they are
  over their own background, and the main post chain (bloom, exposure, tone curve, grade, antialiasing, lens) runs
  over the composite. A backdrop's exposure is kept (its picture scaled by its exposure over the scene's).
- Opacity 0 costs nothing: no culling, drawing, blending or allocation, and with every backdrop at 0 the frame is byte
  for byte the frame without them. In split screen a backdrop is one picture behind the whole screen, drawn once,
  each view showing its part (one-pass and view-by-view frames alike).
- Sample `backdrop` (a note highway over a stage in volumetric haze with three sweeping shadowed spot lights and
  fires, and a sea, cross-fading); gates `backdrop`, `backdrop-split` and `backdrop-checks` (`tests/backdrop.mjs`:
  the scene's pixels unchanged over a backdrop, the 50/50 blend at opacity 0.5 in linear light, opacity 0 free and
  byte-identical, the backdrop's volumetric fog built; each with a control that must fail). GPU cost at 1080p on a
  Radeon 890M for the stage and the sea cross-fading: 3.8 ms GL, 3.5 ms WebGPU at High for the whole frame (the
  scene alone 0.6), 1.2 / 1.3 at Very Low; the guide's "Backdrops" section has every preset.

## v0.60.0 (2026-11-22)

### Added
- The Settings screen takes rows of the game's own, after the shell's rows (after Controls, before Back), from the
  title and from the pause menu: `cw_shell_desc` gains `settings_items` (up to `CW_SHELL_SETTINGS_MAX`, eight,
  `cw_shell_setting` rows: `label`, `key`, `value` (the game's int, its value at init the default), `choices`,
  `count`), `settings_item_count` and `settings_changed(index, value, user)`. They draw, scroll, size with the
  text and take pads, keys, mouse and touch like the shell's rows: left and right step a choice and stop at the ends,
  accept or a tap steps it forward and goes round. `cw_shell_set_settings_items` replaces the rows at runtime.
- The rows are saved under their keys (slots `shell:<key>`, cartwheel/save.h) and loaded into the game's ints before
  its first frame: in the game's slot store with `game_save_slots`, else in a store of the shell's in the last
  `CW_SHELL_SETTINGS_SAVE_BYTES` (1024) of the save area. A saved choice is found by its label, else its index, else
  the row's default: new rows, removed rows and added, moved or renamed choices keep what they can.
- Sample `shell_settings` and gates `shell-settings-rows` (its control has no rows), `shell-settings-change` (its
  control picks the other row), `shell-settings-pause`, `shell-settings-none` (no rows: the old page), `shell-settings-touch`
  (its control taps an empty corner) and `shell-settings-save` (a restart keeps the choice and an out-of-range save
  falls back; its controls never save the rows, and leave the save unpatched); `unit-save` covers the migrations.
  A game with no rows gets the same Settings page, pixel for pixel.

## v0.59.1 (2026-11-22)

### Fixed
- The native SDK builds (Linux, Windows, macOS, Android) fetch Signalsmith Stretch and Signalsmith Linear, the headers
  the tempo stretcher (`cw_voice_set_tempo`) compiles against; the SDK workflow's dependency list lacked them.

## v0.59.0 (2026-11-22)

### Added
- Tempo with the pitch kept: `cw_voice_set_tempo(v, tempo)` plays a voice faster or slower in the same key (a time
  stretch), from 0.5 to 2; `cw_play_desc.tempo` starts a voice at a tempo. Samples and streams alike, with pitch
  still working on top. A voice at tempo `t` takes exactly `t` source frames per frame it plays (32.32 fixed point)
  and `cw_voice_frames_played` keeps counting source frames, so the song position (what a chart or a cue is timed in)
  stays right at any tempo.
- `cw_voices_set_tempo(voices, count, tempo)` changes up to `CW_AUDIO_TEMPO_GROUP` (16) voices on the same mixer
  block, one command, so the stems of one song started on the same frame stay locked to the sample.
- The stretcher is Signalsmith Stretch 1.4.0 (MIT, header-only C++, on Signalsmith Linear 0.6.4), vendored through
  `scripts/deps.lock` and listed in NOTICE. Its latency is hidden: a voice started with a tempo is pre-fed on its first
  block (it starts on its frame, from its offset), the clock counts what is heard (a change on a stretching voice is
  heard, and moves the clock, about 90 ms after the block that takes it), and a voice playing at tempo 1 that gets
  another tempo warms its stretcher up for 2048 mixer frames before cross-fading into it over one block (and back when
  it returns to exactly 1). About 0.1 ms of one core per 10 ms of sound per stretching stereo voice (five stems: 0.50
  ms native and 0.53 ms in a cart on a Ryzen AI 9 HX 370, 0.57 ms on a Steam Machine), spread evenly over the blocks;
  about 1 MB per voice slot the first time it stretches, allocated on the calling thread.
- Sample `audio_tempo`: five generated stems as streams, the tempo on left and right (or the shoulders) in 5% steps,
  beat lights from the stems' clock. Guide section "Tempo" in docs/guides/audio.md.
- Gates `unit-audio-tempo` (pitch within 2 cents at 0.75 and 1.5 while the length scales; control: the same speeds
  as pitch), `-lock` (five stems mix to exactly one voice's sound with equal clocks; control: changes a block apart),
  `-clock` (a click track heard within 128 source frames of the clock; control: frames played out), `-bypass` (tempo 1
  is bit for bit the old mix; control: the stretcher run at 1), `-clicks` (no step past 0.05 on a 440 Hz tone over nine
  changes; control: no warm up or cross-fade), and `audio-tempo` (the sample with a pad, GL and WebGPU).

### Changed
- A voice at tempo 1 (every voice before this release) mixes bit for bit as before: the existing audio gates'
  hashes are unchanged. Stream rings hold 7200 frames of history behind what plays (so a playing stream can start
  stretching), doubling each ring's memory (`stream_ring_frames` still sets how far ahead it decodes); decoding reads
  the same chunks as before.
- Interactive music (`cw_music`) plays its clips at tempo 1. A stretching voice's clock is exact on every host; its
  stretched samples are the same on every run of one build but not bit for bit across hosts.

## v0.58.0 (2026-11-21)

### Added
- The pause menu takes up to two items of the game's own, after Resume and before Settings: `cw_shell_desc` gains
  `pause_items[2]` (labels, NULL for none) and `pause_item(index, user)`. Choosing one returns to play as Resume does
  and then calls the hook with the item's index; the game switches its own screen (restart a level, pick another song).
  Gamepad, keyboard, mouse and touch all choose them. A game that sets none gets the same three-item menu, pixel for
  pixel. `cw_shell_set_pause_items` changes the items from the next time the menu opens.
- Sample `shell_pause` and gates `shell-pause-items` (order and index; its control chooses the other item),
  `shell-pause-items-wired` (its control leaves the hook unanswered), `shell-pause-leak` (the choosing press does not
  reach the game; its control presses again on the game's first tick), `shell-pause-none` (no items: the old menu; its
  control adds two) and `shell-pause-touch` (a tap on a game item; its control taps an empty corner).

### Fixed
- Resume no longer hands its press to the game. The tick Resume (or Back, or
  Start) left the pause menu on also ran gameplay, which saw the South or Start press as just pressed: a jump on South
  fired on resume. Gameplay now starts on the next tick, as it already did for the press that opened the menu.

## v0.57.7 (2026-11-21)

### Fixed
- The join screen centres its row of seats for any `max_players`. It spaced the seats a quarter of the canvas apart
  from the left edge whatever their number, so a two or three player game showed its seats bunched on the left under
  a centred "Join" heading and hints. Each seat keeps its quarter-canvas width; two or three now sit in the middle and
  four are drawn exactly as before (the same pixels on GL and WebGPU).

### Added
- `cw_shell_join_seat_rect(seat)` returns a seat's box on the join screen in 2D pass units, so a game's
  `draw_background` can put its own art where the seats are.
- The `shell_join` sample takes `SHELL_JOIN_SEATS=1` to `4` from the environment to show another seat count.
- Gate `unit-shell-seats`: the seat boxes are centred under the heading for two, three and four seats, and four are
  where they always were; its control puts them where the old layout did and must fail for two and three seats.

## v0.57.6 (2026-11-21)

Carries v0.57.5, v0.57.4 and v0.57.3, none of which published an SDK (their CI runs stopped on a flaky control or a share over its time limit).

### Fixed
- CI's GL gates are split over nine jobs instead of seven, from gate times measured again on the latest runs
  (`tests/ci-times.json`). Two gates new since the last measurement weighed only the 30 second default
  (`program-tables`, 36 minutes on the runner) or had grown (`views-masks`, 30 minutes with its spots cases), so one
  share ran past the job's 90 minute limit and was cancelled, stopping v0.57.3's and v0.57.5's runs. Each GL share now
  holds about 45 minutes of measured gates (it was up to 84 minutes); the WebGPU shares stay at six, the longest about
  40 minutes. Every gate is in exactly one share, before and after.

## v0.57.5 (2026-11-21)

Carries v0.57.4 and v0.57.3, which published no SDK (their CI runs stopped on this control).

### Fixed
- Gate `cart-version-order`'s control no longer depends on timing. It rewrote an asset under a cart repack and needed
  the rewrite to land mid-read, which CI missed (0 of 5 runs), failing v0.57.3's run and holding its release. The
  control now runs the gate's graph check over a generated cart tree shaped as before the fix (the version target with
  no edge to the asset pack), which it must name, and over the same tree with the edge, which it must pass: the same
  result on every run (ten local runs of each). The check of the real tree and the repack check are unchanged.

## v0.57.4 (2026-11-21)

### Fixed
- A split screen drawn in one pass cast the clustered spot and omni lights' shadows (the shadow atlas) from what view 0
  draws in every view: a view whose level of detail differs from view 0's (cw_object_set_views), and a caster the
  Shadows setting culls as small from view 0's camera but not from that view's, showed view 0's shadows. A
  two-player demolition derby under four shadowed floodlights differed from its per-view picture in up to 0.57% of a
  frame, all of it in the second view (a car's shadow and the dirt round it). Each view's lights pass now draws the
  atlas from that view's casters, as a frame drawn view by view does, and the tiles they change are drawn again for it;
  the sun's and three.c's own shadow maps stay drawn once a frame from view 0, as before. Recorded together
  (`pipeline views_submit 0`, one atlas for every view) a frame whose views cast differently is drawn view by view.
  The derby now differs from its per-view picture in at most 0.008% (arenas 1 and 2, two and four players, GL and
  WebGPU, 240 frames in play). Cost: each view whose casters differ draws the tiles again, as a frame drawn view by
  view does. On a Radeon 890M (GL, release cart, romdev, five interleaved rounds) the four-player derby's one pass
  went from 11.68 to 13.49 ms wall a frame (CPU 8.12 to 10.88, GPU 8.56 to 9.30), the same as its views drawn one by
  one (13.78); two players 11.53 to 11.94. The guide says how a game keeps one tile for every view (one unmasked
  caster standing in for its levels of detail).
- Gate `views-masks` gains spots: clustered spot lights with shadows over statues whose level of detail is chosen per
  view, a depth prepass, a decal and particles beside them, at two and four views; the per-view picture within 0.3%.
  Control: every view casting view 0's casters (CW_TEST_VIEWS_SHARED_CASTERS=1) fails it.

## v0.57.3 (2026-11-21)

### Fixed
- A game whose program table was generated before v0.57.0 drew its water wrong in a split screen drawn in one pass.
  Its water program has no view rectangle, so every view sampled its planar reflection and refraction at the uv of the
  whole picture (6.5% of a two-player frame differed from the per-view picture). A Water3D whose program lacks the view
  rectangle now draws the split screen view by view, and an error names the command that regenerates the table.
  Regenerated, the same frame matches the per-view picture within 0.002% on GL and WebGPU.

### Added
- Program tables are stamped with the extension sources they were generated from. `tools/programs.mjs` writes one hash
  per extension directory the table's states use into the generated C. The configure compares the stamp with the
  sources the build has: the engine tree's files, or an SDK's new `cmake/program-sources.txt`. It stops, with the
  regenerate command, when they differ or when a table has no stamp. Every later shader change to an extension is
  caught for every game that uses it. The configure names every out-of-date table at once, with one command for them
  all, which `tools/programs.mjs` runs a few tables at a time (several `--table`).
- A value an extension hook sets on a program that lacks it is no longer lost without a word (three.c 0.187.19's
  extension miss hook). It is reported once per program state and name: an error, the debug fields
  `cw.three.dropped` and `cw.three.dropped_values`, and `dropped_values` in the `pipeline` reply. Every gate fails on
  it, and so does a `tools/programs.mjs` survey.
- Gate `program-tables`: every table's stamp matches. Natively on GL and WebGPU, water, terrain and clustered lights drop
  no value at any preset, and a stale water program draws split screen view by view within 0.3% of the per-view
  picture. Controls: a changed water helper, a changed SDK hash and an unstamped table each fail the check, and a configure with two stale tables names both
  with one command for both; a value
  the program lacks is reported; the stale program drawn in one pass misses the bound.

### Changed
- Every program table in the engine (samples, tests, the editor's templates and tutorial project, the engine's own)
  is regenerated and stamped. The editor templates, the tutorial project and the agent test project had been
  generated before recent extension changes.
- three.c 0.187.19.

### Upgrading
- A game repository's configure stops on this version until each of its program tables is regenerated against it.
  The configure names every out-of-date or unstamped table in one run and prints one command that regenerates them
  all: `node deps/cartwheel-engine/tools/programs.mjs --table <manifest> --table <manifest> ...`. That command needs
  Node only, no GPU, and runs a few tables at once; each table takes about ten minutes, so a repository with a dozen
  tables takes about half an hour. Commit the regenerated `_gl.c` and `_wgpu.c`.
- `-DCW_PROGRAM_TABLE_CHECK=OFF` turns the check off. It is for an emergency build only, never the fix: a table it
  lets through still draws with programs older than the engine's shaders.

## v0.57.2 (2026-11-21)

v0.57.1 published no SDK either: `views-array` still took 69 minutes of a CI shard with only the heavy cases left
out, and the shard timed out at 90. This release carries v0.57.1 and v0.57.0.

### Fixed
- CI runs three `views-array` cases on its software GPU: two views, four views and four views over 4x MSAA, with their
  controls (each view's passes a view over; the last view's scissor left on). Every case still runs on a real GPU (the
  local gate run). The test now also takes CI's own switch (`CW_TEST_GPU=software`) as the sign it runs there.

## v0.57.1 (2026-11-21, no SDK)

v0.57.0 published no SDK (its release job timed out waiting on a CI shard that ran over an hour): this release carries
all of v0.57.0's changes, below, with these.

### Fixed
- **GL: a split screen in one pass is no longer slower than the views drawn on their own** on a host that waits for
  each frame (a wasmcart host under a libretro frontend, romdev). GL recorded every view before any reached the GPU,
  so the CPU and the GPU ran one after the other: the frame took longer than the per-view frame it replaced even when
  it cost less CPU and the same GPU time. GL now draws each view up to its opaque passes in turn and flushes it, as
  WebGPU submits it, so the GPU draws a view while the CPU records the next. The later views clear and draw inside
  their own rectangle (a scissor, turned off again before the passes after the views, whose MSAA resolve and depth
  copies are blits). The later views also no longer walk the scene's world matrices again (the first view's renders
  bring them up to date), on WebGPU too. `pipeline views_submit 0` records every view first, as before.
- The `views-wall` gate runs at two and four views and at four with a gun a view over 4x MSAA (the viewmodel pass),
  and on GL each view flushed as it ends must beat every view recorded first; its control is now 0.5 ms of CPU a view.
  v0.57.0 fails it (GL at four views: recorded together is the frame it drew; WebGPU with the guns: 3.43 against
  3.15 ms view by view); this release passes every case on GL and WebGPU (a Steam Machine: GL four views with the
  guns 2.65 against 4.25 ms). The `views-array` gate adds the scene multisampled 4x
  at two and four views (`SA_MSAA`), with a control that leaves the last view's scissor on
  (`CW_TEST_GL_VIEW_SCISSOR=1`, fails at 70% of the pixels). The `views-masks` gate compares the views sent to the
  GPU one by one with the views recorded together on GL as well as WebGPU.
- In CI, `views-array` leaves out the Ultra GI cases and the four-view water, distortion and prepass cases (the whole
  set took 71 minutes of one shard on CI's software GPU); not enough: see v0.57.2.

### Added
- `pipeline shared_post 0|1`: the debug request switches a split screen between one post chain over the views and a
  chain of each view's own (for A/B timing).

## v0.57.0 (2026-11-21)

### Added
- More passes take part in a split screen drawn in one pass (`cw_pipeline_set_views_array`), so a frame with them
  no longer goes back to drawing each view on its own:
  - reflection probes and the light probe grid (the `gi` pass): captured and updated once a frame, in the first
    view's run, as a frame drawn view by view does;
  - screen-space reflections and bounce light (`ssr`, `ssgi`): each view's G-buffer and half-resolution
    targets are its own, at half its size, and the passes read the frame's depth and colour through the view's
    rectangle, so one view draws the numbers it drew before;
  - the depth prepass (`depth_prepass`), through the same array camera as the scene;
  - distortion (`distort_sources`, `distort`): one buffer over the whole frame, each view's shockwave rings and
    heat haze particles drawn in its own rectangle, the shifted samples kept inside the view;
  - a lightmap bake (once, no view's).
- The `views-array` gate covers them: `samples/split_array` with a polished slab in a reflection probe's box and a
  light probe grid under SSR and SSGI (Ultra), with a depth prepass, with the pond's planar reflection and
  refraction (alone and under the probes), and with a shockwave and a heat haze, at two and four views on GL and WebGPU, one pass against each view drawn on its own within 0.3% of the pixels over 16 levels.
  Controls: each view's passes a view over (fails at 31% to 41%), and the frame without the `ssr`, `ssgi` or
  `distort` pass must differ from it. Every run must also draw every draw (no state missing from the program table).

### Changed
- Every built-in pass now says how it takes part in a one-pass split screen. Those that still send the frame back to
  each view on its own, and why, are listed in the rendering guide's "Split screen in one pass": `velocity`,
  `taa`, `motion_blur` and `dof` (each view's previous frame and history), `exposure` (each view adapts on its
  own), `water_under`, `terrainset` (a TerrainSet3D chooses its tiles from one camera), and a VisibilityManager's
  `impostors` and `occlusion_queries`.
- Apps whose programs include the SSR, SSGI or distortion programs need no new program states; `samples/split_array`'s
  table (`cw_samples`) gained the states of its new scenes.

## v0.56.2 (2026-11-21)

### Fixed
- CI no longer runs the `views-wall` gate: it times a release cart on romdev against the test GPU, which the CI runners do not have (it stays a local gate, like the other timing gates). v0.56.1 failed CI on it and published no SDK. Same engine as v0.56.0.

## v0.56.1 (2026-11-21)

### Fixed
- `CW_VIEWS_ALL` has a comment of its own, so `cw_object_set_views` keeps the comment above it and the API check (`tools/gen-api.mjs --check`) passes again; v0.56.0 failed that check in CI and published no SDK. Same engine as v0.56.0.

## v0.56.0 (2026-11-20)

### Added
- **What each split screen view draws** (`cw_object_set_views`, `cw_node3d_set_views`, `cw_object_views`,
  `CW_VIEWS_ALL`): an object and everything below it drawn only in the views whose bit is set. It says once a
  frame what a view hook that shows and hides did view by view (a player's own model close up only in its view, a
  level of detail chosen from each view's camera, an item one player collected gone from that player's view), and
  keeps the frame in one pass. Drawn view by view the masks hide and show each object before its view; the shadow
  maps are drawn from what view 0 draws, as before. Sample `split_views`, gate `views-masks` (the masks in one pass
  draw the picture the sample's view hook draws, GL and WebGPU, two and four views, High and Very Low; control: each
  mask the next view's).
- More passes take part in a split screen drawn in one pass: the viewmodel pass (each camera's `viewmodel_layers`
  in its view, 4x MSAA samples kept from view to view), a water surface's planar reflection and refraction (each
  view's own targets at its own size), a VisibilityManager culling to each view's frustum, distance and rooms. A view
  under a water surface that another view sees from above no longer sends a WebGPU frame back to the per-view runs.
- `vignette_per_view` (PostProcess, `cw_post_settings`): with a shared post chain the vignette, chromatic aberration
  and grain in each view's rectangle, as a chain of each view's own draws them, so a game whose look has a vignette
  per view can share its post chain.
- Gate `views-wall`: a split screen in one pass is never slower in wall time than the views drawn on their own on a
  host that waits for each frame (romdev's wasmcart host, GL and WebGPU; control: 0.15 ms of CPU a view more).

### Changed
- WebGPU: a split screen in one pass draws each view's shadow-phase passes, depth prepass and scene in turn and
  submits each view as it is recorded, so the GPU draws a view while the CPU prepares the next (before, nothing
  reached the GPU until every view was prepared). On a host that waits for each frame (a race at High on a Radeon 890M, wall ms a frame), two players 27.4 per view, 25.6 in one pass recorded together, 21.7 submitted view by view; four players 36.4, 34.5, 29.7 (`pipeline views_submit 0|1` switches it; the debug field
  `cw.views_submits` says how many views a frame submitted so).
- The water surface's program reads the view's rectangle (`waterView`): apps with water regenerate their program
  tables (tools/programs.mjs) when they take this release.
- The `pipeline` debug request reports `view_hook` and `view_masks`.

## v0.55.0 (2026-11-20)

### Added
- **Split screen in one pass** (`cw_pipeline_set_views_array`, on by default): with a shared post chain the views
  are drawn into one target, the scene in one three.c render through an array camera (each view culled and sorted
  by its own camera, one render pass, the frame's uploads once) and every per-view pass once per view inside its
  rectangle: clustered lights, terrain and its scatter (each view's own patches), the sun disk, decals, particles
  and trails, height fog, water, volumetric fog and SSAO. The picture is the one each view drawn on its own gives.
  In a four-player race on a Radeon 890M (High, 1920 x 1080) GL went from 12.7 to 10.0 ms of CPU and 7.1 to 6.4 ms
  of GPU a frame, WebGPU from 16.6 to 15.2 and 7.2 to 6.3. A frame with a game's own per-view pass, a view hook,
  the sun's cascades, a planar water reflection or refraction, or the views on both sides of a water surface is
  drawn view by view as before. `cw_pipeline_views_array_used` and the `pipeline` debug request
  (`views_array`, `views_array_why`; `pipeline views_array 0|1` switches it) say what a frame did.
- For passes: `cw_pass_desc.views` (`CW_PASS_VIEWS_NONE` / `EACH` / `ONCE`), `cw_pass_ctx.view_count`,
  `view_index`, `view_rect`, `cw_pass_view_uv` and `cw_pass_view_viewport`.
- Sample `split_array` and gate `views-array` (native GL and WebGPU, two and four views, Very Low, volumetric
  fog, the cascaded sun's fallback; control: each view's passes a view over).

### Changed
- In such a frame the geometry the engine draws for one view only (a terrain's patches and scatter) is on layers 28
  to 31: keep a game's own objects off those layers.
- The guides and headers describe the engine on its own terms; the porting guide is removed.

### Fixed
- Split screen with a shared post chain at Very Low and Low lost its height fog: it was fused into the tonemap pass,
  which runs over the laid-out views and drew no fog. It is drawn per view again.

## v0.54.0 (2026-11-20)

### Added
- **Randomized sounds** (`cw_randomizer`): several sounds, one picked per play,
  weighted with no repeats, weighted with repeats, or in order, with each play's pitch and volume varied within
  `random_pitch` and `random_volume_db`. Seeded, so the same calls pick the same sounds on every host.
- **Interactive music** (`cw_music`): clips with a beat grid (bpm, bar beats,
  length in beats, loop, auto advance to a next clip or back to a held one) and transitions between them (at once,
  on the next beat, the next bar or the clip's end; a cut, a fade in, a fade out or a cross fade over some beats;
  from the start or at the same position; through a filler clip; holding the clip left). Switches are on the mixer's
  frame clock, scheduled `CW_MUSIC_LEAD` (4096) frames ahead, and exact to the sample.
- **A sound's own loop points**: `cw_sound_desc.loop`, `loop_start`, `loop_end` and `cw_sound_set_loop`; every
  voice of the sound loops (an intro, then the loop), samples and streams alike (a stream's decoder seeks back to the
  loop start). A WAV file's sampler chunk (`smpl`) gives a sound its points. `cw_play_desc.once` plays such a sound
  through once.
- **Stream resources**: a `.cwaudio` text file holding a randomizer or an interactive music, named as an
  AudioStreamPlayer's `stream` (any of the three players). A randomizer player picks per play; an interactive
  player has its own music, a `clip` property that switches by the file's transitions, `current_clip`, and
  `cw_audio_player_music` for C.
- `cw_voice_stop_at` (end a voice on a mixer frame, to the sample, or fade it from there) and
  `cw_voice_started_at` (the mixer frame a voice really started on).
- Sample `audio_streams` and gates `audio-streams`, `audio-streams-random`, `audio-streams-loop` (the offline
  mixer, the same samples on every host): loop points as a sample and as a stream, the randomizer, and a calm to
  battle to calm music through a one-beat filler, each switch on its clip's grid. Controls: every switch at once,
  a randomizer that may repeat, the whole file looping instead of its points.

### Changed
- A WAV with a sampler chunk now loops by its chunk's points (none of the engine's or the example games' WAVs have
  one). `docs/guides/audio.md` covers the new parts.

## v0.53.5 (2026-11-20)

### Fixed
- **GL pass timers report passes that start late in a run.** With no display (SDL's offscreen driver, every test and
  tool run) or with vsync off, nothing paced the native loop, and the CPU queued frames 100 and more ahead of the GPU
  on the 890M. A pass's timer queries came back that late, so a pass that ran for fewer frames (`exposure`,
  `motion_blur` and `dof` in post_stack) never reported a GPU time on GL, while WebGPU did. The native loop now
  holds the GPU at most two frames behind the CPU (a fence after each swap, as a swap chain does). Native runs with
  no display now wait for the GPU like a windowed game, so their wall time includes it. Gate `pass-timing` checks
  dof, exposure and motion_blur on GL and WebGPU a few frames after they start; its control
  (`CW_TEST_GL_FRAMES_AHEAD=0`, the queue unbounded) leaves exposure untimed.
- **A version change no longer repacks a cart while its asset pack is being written.** After a version change the
  `<app>_version` step packs the existing cart again from the app's asset pack, and nothing ordered it after
  `<app>_pack`: when the same build rebuilt the packs (an engine pin move does), the packer could read an asset
  while cwpack rewrote it and stop with "file data stream has unexpected number of bytes" (a rebuild then passed).
  The version step now runs after the pack. New gate `cart-version-order` (in CI's carts job): every app with an
  asset pack is ordered so in the cart tree's graph, and a repack with still inputs carries the new version; its
  control, the same repack with an asset rewritten under it, fails with the packer's error.

## v0.53.4 (2026-11-20)

### Fixed
- **CI builds every app as a dev cart, in one job again.** The cart checks (every cart is dual, art, version,
  controls) read imports and manifests, which are the same in a dev cart (no ThinLTO, no wasm-opt), and building
  all 213 apps as release carts took 54 to 60 minutes. Four release carts (hello, plugin_demo, platformer3d,
  tiles2d) are still built as games ship them, with ThinLTO's cache kept between runs, and pass the dual check. This
  also ends v0.53.3's two shares, whose second share failed the art check (it needs hello and vertex_colors
  from one build).

## v0.53.3 (2026-11-20)

### Fixed
- **CI builds the carts in two shares.** One job building every app's cart took 54 minutes on v0.51.0, 57 on v0.52.0
  and passed its 60 minute limit on v0.53.2, so the run never went green and the release waited on it. The carts
  are split over two jobs (every other cart each); the share that builds plugin_demo checks its manifest controls.

## v0.53.2 (2026-11-20)

### Fixed
- **Gate `wgpu-post-taa`: its broken-velocity control runs with TAA's moving-pixel terms off.** Since v0.53.0 TAA
  takes the frame's unjittered picture wherever the motion it reads is wrong, so a broken velocity program alone
  costs only the history (mean 0.04 levels on post_synth's orbiting-camera segment) and passed the control. The
  control is now `CW_TEST_BREAK_PROGRAM=velocity` with `CW_TEST_TAA_STILL_ONLY=1`, where the history follows the
  broken velocity and the picture breaks. Measured on that camera pan (frames 92 to 96, against a 36-sample
  picture of each, GL and WebGPU alike): v0.53 TAA error 0.47 levels and frame-to-frame change of that error
  (shimmer) 0.68; v0.51's TAA 0.87 and 1.26; no TAA 0.59 and 1.06. Keeping the full history for the camera's own
  motion and weighing only motion against the camera was tried and is worse on the pan (0.61 and 0.88): a history
  resampled every frame softens and lags a pan as it does a mover.

## v0.53.1 (2026-11-20)

### Fixed
- **The first frame on GL is drawn again (it came out black since v0.52.0).** The tonemap pass made its neutral
  exposure state (the 1x1 texture it reads when automatic exposure is off) the first time it ran, after it had
  bound the frame to unit 0, and `cw_pass_texture_new` left unit 0 with no texture: the first frame tone mapped
  black, in every app on GL. The state is made before anything is bound, and `cw_pass_texture_new` now puts back
  the texture the active unit had, so a pass that makes a texture in the middle of its draw keeps its inputs. Found
  by `vis-city-check` (its culled frame against a reference drawn the same frame: the whole first frame apart,
  2073600 pixels; now 83 pixels at most, on one frame, as on v0.51.0).

## v0.53.0 (2026-11-20)

### Added

- **Gate `csm-specular`: the sun's highlight under cascades.** gi_room's chrome ball, the ceiling taken away, lit
  by the sun through three cascades and by the same sun with three.c's one shadow map fitted over the room, on GL
  and WebGPU: the highlight is there under cascades (brightest pixel 255 on both) and matches the one map's (mean
  3.3 levels on GL, 2.5 on WebGPU, bound 12). Control: with the ceiling in place the ball's highlight point lies
  in the ceiling's shadow, under cascades and under the fitted map alike (peak 193 and 199), and the presence check
  fails there. The room's default one map starts at the light and leaves the ceiling out of it, which is why that
  map showed a highlight the cascades did not: the cascades were right. gi_room takes `GI_SUN_CASCADES`,
  `GI_SUN_FIT` and `GI_NO_CEILING` for it.

### Fixed

- **TAA on things that move.** With object motion vectors a fast mover under TAA was still about twice as far
  from a 36-sample picture as no TAA at all. Three causes: where little history survives, the frame's sub-pixel
  jitter showed (a turning bar sat up to half a pixel off); a history resampled every frame softened what moves
  and lagged its shading; and the ground a mover uncovered still held the mover in its history. A moving pixel
  now takes the frame unjittered (a 4 x 4 Catmull-Rom at the pixel's centre in a tonemapped space, held inside
  its 2 x 2 neighbours), its history weight falls with its speed (to 0.25 by one pixel a frame), and a pixel whose
  history surface left (the last frame's motion there is not its own; the velocity pass keeps the last frame's
  target) drops its history. Still pixels are unchanged. Error over the mover (display levels, 640 x 360, GL and
  WebGPU within 0.02), before, after and with no TAA: post_stack's bar 3.40, 1.37, 1.70; a turning mesh 6.13,
  1.58, 2.17; a skinned character 6.55, 3.99, 4.02; an instanced swarm 5.29, 2.92, 3.43. `tests/motion-vectors.mjs`
  now also holds TAA at or under no TAA on every mover (control: TAA without the moving-pixel terms,
  `CW_TEST_TAA_STILL_ONLY=1`, fails it) and the still yard as sharp as before (`MV_REF=3`; control: every pixel
  taken as moving fails it). The TAA pass costs 0.04 to 0.07 ms more at post_stack's size on a Radeon 890M
  (GL 0.42 to 0.49 ms, WebGPU 0.41 to 0.45 ms on a still frame; 0.44 to 0.50 and 0.46 to 0.50 on the spinning bar).

### Changed

- **`samples/anim_retarget`: the four generated people are built athletic.** Narrower hips (the hip joints under the
  pelvis instead of outside it, the pelvis narrower, the waist a little wider), leaner thighs, and a heavy build
  (the lifter) carried in the shoulders and arms, its legs only a little thicker. Same generator
  (`samples/anim_retarget/make-characters.mjs`), same bones, names and rest poses; the walk and the punch retarget as
  before: planted feet slide 0.002 to 0.003 mm (gate bound 5 mm), the control (rotations only) 411 to 697 mm.

## v0.52.0 (2026-11-20)

### Added

**Scenes and nodes**

- **SubViewport: render a camera of the scene, or a scene of its own, into a texture, and show it on a mesh, a sprite
  or a UI control.** Security monitors, mirrors, minimaps, a portal's far side (`camera`: a Camera3D of the same
  scene, drawn by the whole pipeline after the frame's own picture, the way a later splitscreen view is); character
  portraits, a 3D model turning in a menu panel, an off-screen 2D canvas (`scene`: a .cwscene instanced into a world
  of its own, with its own cameras, lights, environment and canvas). `update_mode` is ALWAYS, WHEN_VISIBLE (only
  while something shows the texture), ONCE or DISABLED; `update_every` spreads the cost, and the Low and Very Low
  effects presets render every second and third due frame. Scenes name the texture as `"viewport://Name"` in any
  2D node's or UI control's `texture`, and as `viewport_texture` on a MeshInstance3D (emissive by default, or
  the colour map with `viewport_slot = COLOR`); C has `cw_subviewport_texture` and `cw_subviewport_t3_texture`.
  The main picture is what it was without the node. Cost on the 890M at 1080p in `samples/subviewport`: a
  512 x 288 camera view adds about 0.1 ms of GPU a frame, a 1920 x 1080 one about 1.4 ms (a light scene; the table
  per preset is in the guide). Guide: rendering-3d, "Rendering to a texture: SubViewport". Gates `subviewport`
  (five viewports, every mode, GL against WebGPU; its control freezes the monitor and fails) and
  `unit-subviewport`. Games add the new material states with `tools/programs.mjs` as for any new material.
- **MultiMeshInstance3D: many instances of one mesh from a buffer the game fills.** A forest, a field of rocks, a
  swarm: one node, with a MeshInstance3D child as the stamp (a primitive, a mesh resource or a glTF scene of several
  meshes). Fill it with `cw_multimesh_set_instance_count`, `cw_multimesh_set_transform` / `_set_color` /
  `_set_custom`, or write `cw_multimesh_transforms` in a loop and `cw_multimesh_touch`; `fill = GRID` fills a
  grid from the scene file alone. Instances are sorted into `chunk_size` cells, each culled as one draw against
  the camera and every shadow light; `chunk_size = 0` is one draw rewritten in place for a buffer that changes
  every tick. They take the scene's lights (forward and clustered), single-map, atlas and cascaded shadows and
  probes like any mesh. `visible_instance_count`, per-instance colour (`use_colors`), and
  `cw_multimesh_get_stats` (cells and instances in view, draws, rebuild time). 100000 boxes, 56000 in view, with
  sun shadows at 1080p on the 890M: about 0.7 ms (GL) and 1.0 ms (WebGPU) of GPU a frame. Guide: rendering-3d,
  "Many copies of one mesh". Gates `multimesh` (its control draws none of the field and fails) and
  `unit-multimesh`.

**Rendering**

- **Static batches (three.c 0.187.12, three.js r187's BatchedMesh).** `batch = true` on a `MeshInstance3D` draws the
  mesh through its tree's static batches: every batched mesh that shares a material (and its shadow flags) lives
  in one BatchedMesh, whatever its geometry, and the props in view that follow each other in its buffer are one
  draw. Automatic instancing only merges meshes that share a geometry; this is for the thousands of rocks, crates
  and bits of rubble that do not. Each prop is still frustum culled on its own, against the camera and each shadow
  pass's light; hiding, moving or freeing a node updates its prop. Primitives, mesh resources, glTF scenes and
  procedural meshes batch; transparent materials and meshes with a lightmap of their own stay out. A batched mesh
  gives up level of detail, occlusion culling, impostors and `visibility_range`.
  [cartwheel/static_batch.h](include/cartwheel/static_batch.h): `cw_static_batch_get_stats`.
  `samples/static_batch`: 5,000 boulders and crates, each a geometry of its own, in three materials under a
  cascaded sun. Measured on a Radeon 890M, 1920 x 1080, High, the release cart, three interleaved rounds of 110
  frames (machine load 36): the scene pass goes from about 3,200 draws to 4; a frame's CPU time from 57 ms to 14 ms
  on WebGPU and from 37 ms to 14 ms on GL; GPU time from 3.7 ms to 2.1 ms on WebGPU and from 2.8 ms to 2.5 ms on
  GL. The batches form the same way when the material carries the engine's shading parts: `static_batch_lit` is the
  same field under clustered lighting (sixteen omni lights), the cascaded sun and a probe grid (the props' material
  carries cluster, csm and gi): about 3,200 draws to 4, CPU 52 ms to 11 ms on WebGPU and 48 ms to 13 ms on GL, GPU
  time unchanged (2.6 ms WebGPU, 3.1 ms GL: with these lights the pixels cost more than the draws; machine load 12).
  Gates `static-batch` and `static-batch-lit` on GL and WebGPU (native and the cart); their control turns batching
  off and the state differs. Guide: [Thousands of different props: static batches](docs/guides/rendering-3d.md#thousands-of-different-props-static-batches).
  three.c's BatchedMesh feeds the instance id from a vertex attribute where r187 feeds it per draw, so a run of
  visible instances is one draw on both backends (r187 issues one draw an instance); the picture is r187's.
- **Automatic exposure (eye adaptation).** `PostProcess` `auto_exposure` makes the picture follow what it shows:
  step out of a cave and it is bright for a moment, then settles; step back in and the dark comes up more slowly.
  The frame's average log luminance is brought to `auto_exposure_key` (0.18), within `auto_exposure_min_ev` and
  `auto_exposure_max_ev` stops of the exposure you set (`exposure_ev` stays the compensation), at
  `auto_exposure_speed_up` toward a brighter picture and `auto_exposure_speed_down` toward a darker one. It
  always moves by a share of the way, never in a step: over a 30 times jump of the lamps in `samples/post_stack`
  the mean brightness never moves more than 6% a frame and never turns back, and `tools/flash-check.mjs` passes
  on GL and WebGPU. The adapted value stays on the GPU and the tonemap pass reads it there, so nothing is read
  back (no stall) and its clock is the frame clock: a deterministic run adapts the same on every host, and GL
  and WebGPU agree within 0.01% on every frame's mean. `cw_pipeline_exposure_reset` starts over at a cut. It
  runs on every graphics preset (a preset must not change how bright the picture is) and costs 0.09 to 0.15 ms
  of GPU time at 1920 x 1080 on a Radeon 890M. Guide: docs/guides/rendering-3d.md, "Automatic exposure". Gates
  `post-auto-exposure`, `post-auto-exposure-swell`, `post-auto-exposure-return` and the scripted
  `auto-exposure` (control: no adaptation must fail).
- **Motion blur.** `PostProcess` `motion_blur` smears what moved while the shutter was open, from the velocity
  target, so a fast pan, a spinning wheel, a swung arm and each box of an instanced swarm blur alike
  (`motion_blur_shutter` 0.5, `motion_blur_samples` 10, `motion_blur_max` 32 pixels at 1080 lines). A moving
  thing blurs past its outline over what stands still behind it; nothing still is blurred by what moves behind
  it. The UI and a first person viewmodel stay sharp: under a fast camera turn the viewmodel's pixels are within
  1 level of the unblurred frame (`tests/viewmodel-blur.mjs`, with a control that smears it). Off on the Very
  Low and Low presets, 0.6 of the samples on Medium, 1.5 times on Ultra, and off while the player's reduced
  motion setting is on (`cw_ui_set_reduced_motion`). 0.6 to 0.9 ms of GPU time at 1920 x 1080 on a Radeon 890M
  with a bar sweeping the frame. Guide: "Motion blur". Gates `post-motion-blur`, `post-motion-blur-reduced`,
  `viewmodel-blur`.
- **Glints.** `PostProcess` `glints` gives what is brighter than `glint_threshold` thin star rays, as a camera's
  star filter does: lamps, sparks, a gem's highlight, sun glitter. `glint_points` (4, 6 or 8 rays),
  `glint_length`, `glint_rotation`, `glint_intensity`. The rays keep the light's colour and are added in
  scene-linear light before the tone curve. Drawn at a quarter of the frame's size (two passes of 7 reads a ray);
  a one-pixel light does not flicker (the bright part is a 4 x 4 box of the frame), and a whole bright wall
  does not wash the frame out (what is over the threshold counts up to twice it). Off on the Very Low and Low
  presets; 0.52 to 0.60 ms of GPU time at 1920 x 1080 on a Radeon 890M with four rays. A game that drew its own sparkle sprites on highlights can use this instead. Guide:
  docs/guides/rendering-3d.md, "Glints". Gate `post-glints` on GL and WebGPU. Lens dirt is not in this release.

### Fixed

- **Reflection probes and the probe grid capture rooms lit by clustered lights and cascaded sun shadows as they
  are (three.c 0.187.18).** A capture's cube faces were shaded with the view's light data: the clustered lights' view
  space positions and froxel grid, and the sun's view space direction and cascade splits, all of the main camera.
  Every face got a wrong answer, and a different one on GL and WebGPU (the room's floor reflection under the chrome
  ball in `gi_room`: a dark disc on one, a light ring on the other, 3.9% of the frame apart). A capture is now lit
  with its own camera's light data, as r187 lights any render: the clustered lights in the face's view space, all of
  them in one cluster, and the sun's direction in it with every point in the widest cascade (three.c 0.187.18's
  `t3_extension_camera` tells the hooks which camera a draw is for). `gi_room` with clustered lights and three
  cascades (`GI_ONCE`): GL against WebGPU 0.000% captured every other frame and once (forward lighting with the
  sky: 0.000%), and the reflections' light matches FORWARD lighting's (0.000% GL, 0.001% WebGPU around the ball and
  the floor); the control, the view's light data in the captures (`CW_TEST_LIGHTING_NO_CAPTURE_MODE=1`), is 3.9% and
  2.7% apart and 72% off FORWARD's (tests/gi-probe.mjs). Cost: the gi pass on GL 0.62 to 0.63 ms against 0.58 to 0.65
  ms before (1920 x 1080, 890M, two interleaved rounds, load 9-10), the same within noise; with many lamps a face
  shades all of them.
- **three.c 0.187.18** also brings extensions reading an r187 `uniformArray` (a buffer binding no longer drawn
  silently wrong: refused when nothing fills it, filled by the hook when the extension names its elements), and
  auto-instanced meshes casting their shadows as one instanced draw (200 boxes: 4 draws a frame instead of 203).
- **Meshes auto-instance again once the last ReflectionProbe3D and LightProbeGrid3D leave the tree.** The gi shading
  part stayed on every material it had been put on, and a material carrying it is drawn one mesh at a time, so a
  level that unloaded its probes kept paying a draw per mesh. The part now comes off every material when the last
  probe or grid exits (a new one, SSR or SSGI put it back). `gi_probe_check` with `GI_LEAVE=1` adds 24 look-alike
  boxes and frees the probe: 9 draws after, 20 with the part kept (`CW_TEST_GI_KEEP_PART=1`, the control, which
  fails), on GL and WebGPU (tests/gi-probe.mjs).
- **A ReflectionProbe3D captured once (update_mode ONCE) no longer reflects a darker room on WebGPU under clustered
  lighting and cascaded sun shadows.** Its one capture is drawn in the first frame, with command buffers of its own,
  while that frame's cascades and clustered shadow atlas were still waiting in the frame's encoder: the capture went
  to the GPU first and sampled maps not drawn yet. The frame's encoder is now submitted before a probe or probe-grid
  capture. `gi_room` with `GI_ONCE=1` (clustered, three cascades, no sky): GL against WebGPU 2.70% of pixels over 16
  levels apart, within the 3.89% of the same scene with the probe captured every other frame; the old ordering
  (`CW_TEST_GI_NO_FLUSH=1`, the control) 5.19% (tests/gi-probe.mjs).
- **The forward-cascades check of tests/gi-probe.mjs has a control that fails again.** Its control (the cascaded
  sun's part keeping gi off) stopped changing anything once the gi part composed with that part, so it passed
  along with the check. The control is now `CW_TEST_GI_NO_PART=1`, no material gets the gi part: 6 of 6 ball
  checks wrong and gi.materials 0 on GL and WebGPU, while the check itself passes with 7 materials.
- **Play in the editor sees a game crash in romdev again.** romdev now reports a cart trap during a debug command
  after the tool's name (`wasm({op:'command'}): unreachable`), and the editor's romdev client read anything under
  that prefix as a failed request, so a crashed game looked alive (the editor-play gate failed 7 of 90 checks). The
  prefix is now taken off and the rest read: a WebAssembly trap's message is a crash in the old wording and the new.
  tests/remote.mjs runs tests/remote/classify_test.c (11 wordings) and its control, the old rule, which misreads 4;
  editor-play's romdev leg passes 90 of 90.
- **Restoring a Box2D world snapshot with no chain shapes, sensors or islands is no longer undefined behaviour**
  (`patches/box2d/0004`): it zeroed each of those arrays with `memset` even when empty, on a null pointer, which
  UBSan stops on (unit_net, under the sanitizer build). unit_net passes under ASan and UBSan with the patch (66
  checks) and stops at `snapshot.c:713` without it.

### Changed

- **three.c 0.187.18** (was 0.187.11): three.js r187's BatchedMesh (0.187.12), uniform arrays for extensions
  (0.187.13 to 0.187.15), ArrayCamera and a second renderer in one process drawing lit materials right (0.187.16),
  auto-instanced meshes casting their shadows as one instanced draw (0.187.17), and `t3_extension_camera` (0.187.18).
  Every program table is regenerated against it.
- The tonemap programs take their exposure as `u_tm_exposure` times the automatic exposure's state (a texture
  of zero stops when it is off): the same picture as before with automatic exposure off (`tests/post-fusion.mjs`
  and `tests/quality-verylow-post.mjs` pass unchanged).

## v0.51.0 (2026-11-19)

### Added

**Animation, skeletons and retargeting**

- **Skeleton3D: a skinned glTF model's bones as a node; BoneAttachment3D: a node that rides a bone.** A Skeleton3D
  under the model's node (or holding the model) gives bone count, names, parents, rest and pose transforms to read
  and set from C (`cw_skeleton3d_*`, `cartwheel/skeleton.h`) and over the debug channel (`skeleton <node> ...`),
  `show_rest_only`, a `cw_pose` for the solvers and ragdolls and a pose hash. It is a view of the bones glTF loaded,
  so bone tracks, AnimationTree, skeleton modifiers and ragdolls drive it and scenes without one are unchanged;
  modifiers may be its children and bone tracks may name it. A BoneAttachment3D takes its bone's transform each tick
  and again before each frame's draw, so a sword or a hat is drawn where the bone is drawn the same frame. Sample
  `skeleton_attach`; gates `skeleton-attach` (the sword held to the palm bone to 0.1 mm; its control lags one tick
  and fails) and `unit-skeleton`. Guide: [animation](docs/guides/animation.md#skeleton3d-and-boneattachment3d),
  "Skeleton3D and BoneAttachment3D".
- **An AnimationTree's blend graph is text in the scene file: `[animtree tree="..."]` sections.** One statement
  per line (`param`, `clip`, `blend1d`, `blend2d`, `point`, `blend2`, `add`, `layer`, `oneshot`, `timescale`,
  `machine`, `state`, `transition`, `filter`, `root`), nodes named and usable before they are defined, so an agent
  or a person writes a character's whole animation logic with no tool and no C. An attribute a statement does
  not know, a name that matches nothing or a machine without states is an error with the file and the line. A
  loaded scene saves byte for byte; a section that names a tree inside an instanced scene replaces that instance's
  graph and is saved only while it differs. From C: `cw_animtree_to_text`, `cw_animtree_load_text`,
  `cw_animtree_find` (a node's id by name), `cw_animtree_declare_param`, `cw_animtree_set_stored`; on the debug
  channel `animtree_text <tree>`, and `animtree_travel` takes a machine's name.
  [Guide](docs/guides/animation.md): "Blend graphs in scene files".
- **Animation layers with bone masks, one-shots and time scale.** `cw_animtree_layer`: the base plays in full and
  an overlay replaces it only on the bones it writes, so an upper body aims while the legs run (a `blend2` with
  the same mask fades every bone toward its rest pose; the unit test keeps that as the control).
  `cw_animtree_oneshot`: setting a parameter plays a clip once over the base with a fade in and out (an attack, a
  hit reaction). `cw_animtree_time_scale`. A mask name ending in `+` is the bone and every bone below it
  (`Spine+`).
- **Synced blend spaces and transitions.** `sync` on a blend space runs its clips through their cycles together,
  so a walk and a run of different lengths keep their feet in step while they blend; `sync` on a transition starts
  the new state where the old one was in its cycle. Controls: the same graphs without `sync`.
- **Retargeting: one set of clips for every humanoid (`cartwheel/retarget.h`).** A clip made for one skeleton plays
  on another with other proportions, another rest pose and other bone names. Bone maps fill themselves from the
  names of Mixamo, VRM, Unreal, Rigify and Biped rigs and plain names with a side, with a text override
  (`left_hand = Palm2L`). Rotations go across relative to the rest poses in model space (a T-pose and an A-pose
  line up), the hips travel by the ratio of the leg lengths, and each foot is put where the source's is by two-bone
  IK; `plant_feet` takes the slide out of planted feet. At import, a model's `.cwimport` names another model
  (`retarget.source`, `retarget.clips`, `retarget.plant`, `retarget.map.<slot>`) and `cwpack` bakes its clips into
  this one; at load, `cw_retarget_clip`; per frame, `cw_retarget_apply`. `cw_anim_ground_velocity` gives the speed
  to walk a character at. Sample `anim_retarget`: a robot's walk and punch on three generated people (1.86 m, 1.58 m
  and 1.78 m; Mixamo, VRM and Unreal names), the punch layered over the walk by a tree from scene text. Gate
  `anim-retarget`: a planted foot travels at most 2.7 mm over the ground in a stance (bound 5 mm; the robot's own
  clip slides 266 mm; without the planting pass 313 to 397 mm, without foot IK 58 to 67 mm, the gate's control),
  the cwpack bake and the clip made at load agree to 0.0003 mm, and the pose hashes match across hosts.
- **`cw_animtree_set_update_divisor`**: a far character's tree is evaluated on every Nth tick with the time since,
  as an AnimationPlayer already could.

**Gameplay nodes, sound players and saves**

- **Gameplay nodes a game no longer writes by hand** ([gameplay nodes](docs/guides/gameplay-nodes.md)). Each is a
  registered node type with reflected properties, a scene-file round trip and an entry in `docs/nodes.json`, and each
  is deterministic: it counts fixed ticks and reads the tree, never a clock.
  - `Timer`: `wait_time`, `one_shot`, `autostart`, `paused`, `time_left`, signal `timeout`, methods `start` and
    `stop`. It counts whole fixed ticks, and its live count travels in tree snapshots, so a replay and a rollback
    fire on the same tick. `cw_timer_start`, `cw_timer_stop`, `cw_timer_ticks_left`.
  - `Path3D` / `Path2D` with `PathFollow3D` / `PathFollow2D`: a Bezier curve as `points` text and a child that
    sits on it at `progress` (or `progress_ratio`), with `loop`, offsets, a rotation mode (`NONE`, `Y`, `XY`, `XYZ`,
    `ORIENTED`; `rotates` in 2D), a `speed` that moves it every tick and the signal `end_reached`.
  - The curve in C, with no node: `cw_curve_*` (`cartwheel/curve.h`): points with in and out handles and a tilt, a
    baked length, `cw_curve_sample_baked` by distance, `cw_curve_sample_frame` (forward, up and right carried along
    the curve without twisting, upside down through a loop, meeting at the seam of a closed curve),
    `cw_curve_closest_offset` and `cw_curve_closest_point`. Float arithmetic and the engine's own trigonometry in a
    fixed order: the same bits natively and in a cart.
  - `SpringArm3D`: a camera boom along the node's +Z that shortens when the 3D physics world is in the way
    (`spring_length`, `radius`, `margin`, `collision_mask`, `exclude_parent`, `extend_speed`). It never shakes.
  - `VisibleOnScreenNotifier3D` / `VisibleOnScreenNotifier2D`: `screen_entered` and `screen_exited` as a box comes
    into and leaves the current camera's view; `cw_view3d_sees_box` and `cw_view2d_sees_rect` are the tests alone.
- **Sound players as nodes** (`cartwheel/audio_nodes.h`, [audio](docs/guides/audio.md#players-in-a-scene)):
  `AudioStreamPlayer`, `AudioStreamPlayer2D` and `AudioStreamPlayer3D` over the existing mixer, with `stream`,
  `volume_db`, `pitch_scale`, `autoplay`, `loop`, `bus`, `max_polyphony`, `stream_paused`, `playing` and the signal
  `finished`. The 3D player feeds a spatial voice (attenuation, cone, doppler, reverb send, occlusion) from the
  node's world transform every fixed tick; the 2D player pans and fades by where the node is on the view.
  `AudioListener3D` is the ears (several for split screen); with none the current camera listens. `finished` is
  counted in fixed ticks from the sound's length, so it arrives on the same tick on every host. A paused tree holds
  the voices of the players it pauses.
- **What is inside an area.** `cw_area2d_overlapping_bodies`, `cw_area2d_overlapping_areas`, `cw_area2d_overlaps`
  and the `cw_area3d_` set list the bodies and areas inside an `Area2D` / `Area3D`, oldest first, in an order that
  is the same on every host and after a snapshot restore. `cw_physics_body2d_colliding_bodies` and the 3D twin list
  what touches a body with `contact_monitor` on. Methods `get_overlapping_bodies`, `get_overlapping_areas`,
  `overlaps` and `get_colliding_bodies` answer the debug channel.
- **Saves that survive a game update** ([saves](docs/guides/saves.md)).
  - The save store (`cartwheel/save.h`): named slots in a game's save data, each with a version, a size and its own
    checksum. `cw_save_read` always fills the caller's struct: a slot that grew or shrank keeps the bytes both have,
    an older version goes through a migrate hook, a damaged slot is dropped without taking the others with it.
    `cw_save_write`, `cw_save_erase`, `cw_save_info`, `cw_save_count`, `cw_save_name`, `cw_save_room`;
    `cw_save_app_store` over the app's own save data, `cw_shell_save_store` on the game shell
    (`cw_shell_desc.game_save_slots`). The store is plain bytes in the save data every app already has.
  - `cw_shell_desc.game_save_migrate` converts the game's struct from an older `game_save_version`, and
    `game_save_import` turns an existing struct into slots.
  - `cw_save_data` returns the app's save data and its size.
- `cw_canvas_viewport`: the canvas rectangle the last 2D frame drew.
- Sample `gameplay_nodes`: all of the above from one scene file. Gates `gameplay-nodes`, `unit-gameplay`,
  `unit-curve`, `unit-audio-nodes`, `unit-save`, each with a control that must fail.

**2D tile maps: collision, autotile, navigation, isometric and hexagon layouts**

- **Tile maps collide: `tile_shapes` on a TileMap2D and the new TileCollision2D node.** The tile set says what
  each tile id is made of, as text in tile pixels: `"1-4: full; 5: slope 0 16; 6: rect 0 8 16 8; 7: oneway;
  8: poly 0 0, 16 0, 8 16"` (whole cells, slopes by their floor height at each edge, rects, any simple polygon,
  one-way platforms). A cell's flips and transpose turn its shape with its picture. A `TileCollision2D` child of
  the map (a StaticBody2D: its layer, mask, friction and bounce are the body's) builds Box2D static geometry from
  the cells, per map layer and per chunk of 32x32 cells: the outline of the union of the tiles as chain shapes.
  Edges two cells share are removed, also where only part of an edge is shared (a half slope against a block), a
  straight run of any length is one segment, and a chunk's chains carry ghost vertices from the next chunk, so a
  body sliding along a floor never catches on a tile seam or a chunk seam. A 10x2 block of cells is one loop of
  four segments. `layers` picks the map layers that collide, so two TileCollision2D nodes over one map give two
  map layers their own physics layers and masks.
- **One-way platforms from tiles, and for CharacterBody2D.** A `oneway` tile becomes a chain segment that faces
  up on the physics layer `one_way_layer` names: rigid bodies rest on it from above and pass it from below.
  CharacterBody2D has `one_way_mask` (the layers whose shapes are one-way platforms for it: landed on from above,
  passed from below and from the side), `drop_through` (while set, a move falls through the platform it stands
  on) and read-only `on_one_way`; the 2D mover had these, the node did not.
- **Only the chunk of an edited cell is rebuilt.** `cw_tilemap2d_set_cell` rebuilds that cell's chunk (and the
  neighbour's when the cell is on a chunk's edge) before the next physics step, or at once with
  `cw_tile_collision2d_update`; a cells text, new shapes or a resize rebuild every chunk. A tree snapshot restored
  over an edit (rollback) gets the colliders of the snapshot's moment. On a 256x256 map with slopes all 64 chunks
  build in 7.9 ms natively and 13.8 ms in a cart (0.12 and 0.22 ms a chunk); gate `tiles2d-perf-report` holds a
  budget and the same chains on every host.
- **Custom data per tile.** `tile_data = "damage: 5=1, 6-7=2; sound: 1-4=stone, 9=wood"` gives tile ids named
  numbers or words; `cw_tilemap2d_tile_data`, `cw_tilemap2d_tile_data_text` and `cw_tilemap2d_cell_data` read
  them, and `cw_tile_collision2d_cell_at` turns a contact point and normal into the cell that was touched.
- **Queries without physics:** `cw_tilemap2d_cell_solid`, `cw_tilemap2d_point_solid` (exact against the shape,
  flips applied), `cw_tilemap2d_tile_shape`, `cw_tilemap2d_get_raw` / `set_raw` (a cell with its flip bits),
  `cw_tilemap2d_cell_size`, `cw_tilemap2d_cell_center`.
- Sample `tiles2d`: a side-scroller strip from one scene file (gentle and steep slopes, a cliff, half blocks,
  one-way planks, crates, a ledge removed in play). Gates `tiles2d` (GL and WebGPU, every host; the control
  never jumps and so never stands on a plank) and `unit-tiles2d` (outlines by segment count, a frictionless box
  sliding 60 cells, slopes, one-way platforms for characters and rigid bodies, rebuild counts, rollback). Guides:
  2D rendering ("Tile shapes and collision", "Custom tile data"), physics ("Tile maps").
- **2D navigation: grids, paths, flow fields and crowds (`cartwheel/nav2d.h`).** A `cw_navgrid` is a grid of
  cells with a cost each (0 blocks). `cw_navgrid_find_path` is A* with eight neighbours and no corner cutting,
  jump point search on grids where every walkable cell costs the same (the same shortest paths, a fraction of the
  cells visited), with the cell path pulled straight where its corners are in sight; `cw_navgrid_find_paths`
  answers a batch on the job pool; unreachable goals and exhausted budgets return the nearest cell reached and
  say partial. `cw_flowfield_build` gives every cell its distance to the goals and the neighbour to step to, for
  crowds heading to one place. `cw_crowd2d` mirrors the 3D crowd on a grid with the same ORCA solver. Circle
  and rectangle obstacles block and free cells. Costs are integers and ties break in a fixed order, so the same
  grid and request give the same path on every host and at any worker count.
- **NavigationRegion2D, NavigationAgent2D and NavigationObstacle2D**, with the 3D nodes' property and signal
  names. A region bakes its grid from a TileMap2D's `tile_shapes` (the cells with a solid tile on its `layers`;
  `agent_radius` for agents wider than a cell; `cost_data` for cells that are dearer to cross) and bakes map
  edits in per cell at the next tick: painting a wall or cutting a door changes the paths without a whole bake.
  An agent walks its parent Node2D to `target_position` (`path_changed`, `target_reached`,
  `velocity_computed`; `drive_parent` off for a body that moves itself), or follows the region's flow field
  (`follow_flow`, `cw_nav_region2d_set_flow_target`).
- Sample `tiles2d`'s room gains a region, four scouts patrolling between the chambers on paths of their own
  (they take the other doorway when one is painted shut) and ten followers on one flow field toward the hero.
  Gates: `unit-nav2d` (jump point search held to plain A* on 720 seeded pairs, flow distances held to path
  costs, crowds through a doorway, the nodes on a map; checksum pinned), `tiles2d-room` (crowd and field
  hashes on every host), `nav-determinism` now runs both at four pool sizes, `tiles2d-perf-report` times a
  256x256 map and holds every host to the same hashes: the navigation grid bakes in 3.6 ms natively and 4.2 ms
  in a cart, 1000 batched paths take 13.9 and 38 ms, a flow field 5.3 and 9.3 ms, a step of a 500-agent crowd
  0.23 and 0.31 ms (measured on a loaded machine, so upper bounds). Guide: navigation,
  "2D navigation: grids, tile maps and flow fields".
- **Terrains: tile maps that pick their own tiles.** `terrains` on a TileMap2D lists autotile sets as text:
  `"floor: single 12 x4; wall: blob47 16 x2 outside; moss: corner16 112; fence: edge16 128"`. The kinds are the
  47-tile blob set (sides and corners), 16 tiles matched by sides, 16 matched by corners (two-corner Wang tiles,
  the terrain living on the map's vertices) and a single tile that only varies; each set's tiles sit in a fixed
  order the header gives (`cw_tile_terrain_mask` hands it to an art tool). `cw_tilemap2d_set_terrain` paints a
  cell, picks its tile and fixes the cells round it; `cw_tilemap2d_set_terrain_rect` paints a rectangle;
  `cw_tilemap2d_fix_terrain` picks tiles again after raw cell writes (a generated level);
  `cw_tilemap2d_get_terrain` reads a cell's terrain. `xN` gives a set N variants, chosen by a `cw_rng` seeded
  from the terrain's seed, the layer and the cell, so a cell shows the same variant on every host and whatever
  order the map was painted in. `outside` makes cells past the map's edge count as the terrain.
- **`autotile` in a scene.** With it set, a cells text names a terrain by any of its tiles and every cell's tile
  is picked as the text is set, so a hand-written or generated scene never spells out edge tiles. A cell belongs
  to a terrain when its tile is one of the terrain's, so nothing is stored beside the cells and a saved scene
  loads to the same map. Painting goes through the cell edits a TileCollision2D follows: the colliders of the
  chunks touched are rebuilt.
- Sample `tiles2d` gains a room seen from above built only from terrains (Start swaps the scenes), with a
  doorway painted shut in play. Gate `tiles2d-room` (GL and WebGPU, every host; the control leaves the doorway
  open and the hero walks back through); `unit-tiles2d` covers the 47 masks, painting and erasing each kind,
  variants in any paint order, fixing twice, the scene form and collider rebuilds. Guide: 2D rendering,
  "Terrains (autotiling)".
- **Isometric and hexagon tile maps.** `layout` on a TileMap2D (`cw_tilemap_desc.layout` in the immediate API):
  `ISOMETRIC` diamonds, `HEX_ROWS` (pointy-top hexagons, odd rows shifted) and `HEX_COLUMNS` (flat-top, odd
  columns shifted), beside `SQUARE`. The chunk renderer places each cell's quad by the layout and culls chunks
  by the box of their quads; a square map's vertices are what they were, to the bit.
  `cw_tilemap2d_local_to_cell` finds the cell whose diamond or hexagon holds a point and
  `cw_tilemap2d_cell_center` its middle; `cw_tile_layout_cell_at` and `cw_tile_layout_cell_origin` are the same
  arithmetic without a map. These are flat layouts: a tile's picture fills its cell.
- **Collision and navigation follow the layout.** `full` in `tile_shapes` is the cell's diamond or hexagon, and
  a TileCollision2D joins neighbouring cells into one outline (two hexagons side by side: one loop of ten
  segments; six diamonds in a block: four). `cw_navgrid_desc.layout`, and a NavigationRegion2D on such a map:
  diamonds are searched as squares (jump point search, straightened paths, the crowd); hexagons have six
  neighbours, plain A* with the hexagon distance, paths through cell middles, flow fields and the crowd.
- Sample `tiles2d_layouts`: an island of each layout with collision outlines and walkers trading places
  through a wall's gap. Gates `tiles2d-layouts` (GL and WebGPU, every host), and layout cases in `unit-tiles2d`
  and `unit-nav2d`. Guides: 2D rendering ("Isometric and hexagon layouts"), navigation.

**Rendering**

- **Object motion vectors.** The velocity target held the camera's motion only, so under TAA a walking character
  smeared and the edges of anything moving broke up: its history was read from where the background had been. The
  velocity pass now draws every mesh that moved since the last frame over the camera's motion: a node that moved
  or turned, a skinned mesh whose bones moved, and an instanced mesh whose instance matrices were written, each
  placed where it was a frame ago (previous world matrix, bone matrices, instance matrices). Nothing is tracked,
  uploaded or drawn for a mesh that stood still, and nothing to turn on: any scene with TAA gets it. TAA also
  takes the motion of the nearest surface in each pixel's 3 x 3 neighbourhood, so a moving object's antialiased
  edge follows the object. Measured against a picture of the same frame rendered with 36 samples a pixel (mean
  error in display levels over the mover, 640 x 360, the same on GL and WebGPU): a fast-turning bar 3.4 with its
  own motion against 6.4 with the camera's alone, a skinned character 6.6 against 10.4, an instanced swarm 5.3
  against 8.4. The whole velocity pass takes 0.17 ms of GPU time at 1920 x 1080 on a Radeon 890M with three movers
  drawn, the same within noise as before. Blended materials, sprites, points and lines keep the camera's motion,
  and a first person viewmodel counts as still on the screen. `PostProcess` `debug_view = VELOCITY` shows it.
  New sample `samples/motion_vectors`; `samples/post_stack` gains three motion segments. Guide:
  docs/guides/rendering-3d.md, "Motion vectors". Gates `post-motion-taa`, `post-motion-plain`,
  `post-motion-velocity`, `motion-vectors-taa`, `motion-vectors-view` on GL and WebGPU, and the scripted
  `motion-vectors` (the measurement above; its control, camera motion only, must fail).
- **Toon shading (three.c 0.187.9, three.js r187's MeshToonMaterial).** A surface lit in flat tones with hard edges
  between them. In a scene it is one property: `MeshInstance3D` `shading = TOON` with `toon_bands` (2 to 16
  tones; below 2, three.js's own two soft-edged tones), on the node's primitive or on every material of its mesh
  resource or glTF scene (nodes showing the same file still share materials). From code,
  [cartwheel/toon.h](include/cartwheel/toon.h): `cw_toon_apply_tree` and `cw_toon_restore_tree` for a loaded
  model, `cw_toon_material` for one material, `cw_toon_ramp` for the shared ramps. A toon material keeps colour
  and colour map, emissive colour, map and intensity, normal map, ambient occlusion, light map, alpha map and
  cutout, vertex colours, transparency and sides; every light lights it with shadows (ambient, hemisphere,
  three.c's lights, the clustered omni and spot lights, the cascaded sun), each light banded on its own.
  `samples/toon_shading` shows banded spheres, an emissive cylinder and two toon trees from one glTF beside their
  physically based twins. Gate `toon-shading` on GL and WebGPU (native and the cart): its control sets every mesh
  back to STANDARD, and the state and the picture differ. Measured on a Radeon 890M, GL, 1920 x 1080, High, three
  interleaved rounds of 180 frames: the sample's frame takes 1.62 ms of GPU time toon shaded against 1.92 ms with
  the same meshes physically based. Guide:
  [Toon shading](docs/guides/rendering-3d.md#toon-shading).
- **IES light profiles (three.c 0.187.11, three.js r187's IESSpotLight and IESLoader).** `ies_profile` on a
  `SpotLight3D` or an `OmniLight3D` names an IES photometric file (`.ies`), and the light takes the fixture's
  measured shape: rings, hot spots, a street lamp's forward throw, a lantern's bars. The profile is read around the
  light's own axes (the tilt off its -Z, the twist from its +Y, so turning a lamp turns its light), replaces a spot
  light's cone and covers the whole sphere on an omni light; shadows, range and decay work as before. `cwpack`
  takes `.ies` files, checks each one when it packs it and stops with the reason on one it cannot read. Profiles
  with a single horizontal angle and with a measured range (mirrored to the circle as the file asks) both work.
  IES lights are drawn by the clustered lights: the scene's profiles sit in one atlas and, while a clustered light
  has one, lit materials draw with the new `clusteries` part in place of `cluster` (a scene without profiles
  keeps its programs and its cost). `cw_lighting_stats.ies` counts them. With FORWARD lighting a spot light's
  profile is three.c's own IESSpotLight; an omni light's needs CLUSTERED (a warning says so).
  `samples/ies_lights`: a ring downlight with a shadow, a street lamp turning about its axis, a lantern on an omni
  light, a plain spot light. Gate `ies-lights` on GL and WebGPU (native and the cart); its control takes the
  profiles away, and the state and the picture differ. Guide:
  [Real fixtures: IES profiles](docs/guides/rendering-3d.md#real-fixtures-ies-profiles).
- **A surface of your own that keeps the engine's lighting** ([surface.h](include/cartwheel/surface.h), guide
  "Writing your own surface" in docs/guides/rendering-3d.md). A game writes how one kind of surface looks (a
  dissolve, triplanar rock, grass leaning in the wind, a force field, lava) as a small three.js r187 TSL module,
  `shaders/<name>.mjs`, that exports `name`, `params` and `surface()` and returns only what it changes: `color`,
  `normal`, `roughness`, `metalness`, `emissive`, `ao`, `opacity`, `mask` (cut-outs, in the shadow too),
  `position` (vertices) and `output` (a last word on the lit colour). Everything that lights a surface stays the
  engine's: three.c's lights and shadows, the clustered lamps, the sun's cascades, reflection probes and the light
  probe grid, screen-space reflections, fog and decals. With its effect at zero a surface draws the pixels the
  plain material draws.
  - C side: `cw_surface_register` (the same parameter list: floats, vectors, colours, a 4x4 matrix, arrays of up
    to 32 vec4, textures), `cw_surface_apply` / `_apply_tree` / `_remove`, `cw_surface_set`, `_set_float`,
    `_set_at` (one array element), `_set_texture`, `cw_surface_set_global` (one value for every material of the
    surface: time, wind), `cw_surface_get`, `_unset`. A value is a memory write sent with each draw; a texture can
    be replaced, or its pixels changed in place (`t->version++`).
  - A surface can be a **node type** whose properties are its parameters (`node_type = "DissolveSurface3D"`): put
    one under a MeshInstance3D in a scene file and an AnimationPlayer keys it like any property.
  - Program tables: name the module in the manifest (`# extend: ../shaders/dissolve.mjs`); `tools/programs.mjs`
    captures the composed states the game draws (`standard+l0001+xcluster_csm_dissolve_gi`) like any others.
  - Meshes that share geometry and a material with a surface are one instanced draw wherever plain ones are.
  - `samples/custom_surface`: a dissolving chrome orb, a triplanar slab with moss and a sticker, forty swaying
    reeds among eight clustered lamps, three cascades, a reflection probe and a probe grid;
    `custom_surface_field`: two hundred reeds as one draw. Gates `custom-surface` (every host, GL and WebGPU) and
    `custom-surface-lighting` (plain materials against surfaces, pixel for pixel).
- `cw_shading_part_traits` / `CW_PART_SURFACE`, `CW_PART_MOVES_VERTICES` ([shading.h](include/cartwheel/shading.h)):
  a part a game wrote by hand can say it is a surface and get the same treatment. `cw_shading_part_everywhere`
  registers a part's hook for every renderer, present and future.

### Fixed

- **A material takes up to 8 shading parts and a 63 character composed name (was 4 and 31; three.c 0.187.10).** A
  game part on the Very Low preset with clustered lamps and cascades is five parts
  (`cluster_csm_plain_<part>_gi`): the fifth was refused without a word, so the game's part, or the probes, went
  missing on that preset (4.0 % of the sample's 1080p pixels were wrong on GL, 3.0 % on WebGPU; 0.000 % now). A material that still cannot take a
  part now says so in the log, once, naming the parts.
- **Reflection probes and the light probe grid light a game's surface on forward lighting.** A material that
  carried only a game's part was left out of the probes unless a lighting part happened to be on it too
  (4.9 % of the sample's pixels on GL, 3.6 % on WebGPU; 0.000 % now).
- **A mesh decal is clipped from a mesh whose material carries a surface** that leaves its vertices alone. It was
  refused for any extension but the engine's lighting parts, so a decal placed after the part was on the material
  never appeared.
- **Screen-space reflections and bounce light see a surface's vertices and cut-outs.** Their G-buffer replaced each
  material's extension with its own, so a dissolving or swaying mesh was reflected whole and still; the G-buffer
  program now keeps the surface (`<surface>_gibuf`).

### Changed

- **three.c 0.187.11** (was 0.187.8): three.js r187's MeshToonMaterial (0.187.9), extension names up to 63
  characters and up to 4096 of them, each with its own hook (0.187.10), and IESSpotLight with IESLoader (0.187.11).
  Every program table is regenerated against it.
- **A game on the shell whose save struct changes size keeps its players' progress.** Before, a save whose
  `game_save_size` differed from the build's was thrown away whole, settings included. Now the bytes both sizes have
  are kept and the rest reads zero, so a struct that grows at its end loses nothing; a different
  `game_save_version` with no migrate hook starts the game's data over and keeps the settings (volumes, graphics,
  text size). Existing saves load unchanged.
- **The 3D platformer's hero keeps its state machine in `scenes/player.cwscene`**, not in C. Its gates carry a new
  field, `anim.hash` (every pose the hero's tree wrote, folded each tick): the same with the graph built in C and
  loaded from the scene, on the input, auto and fall runs.
- **After upgrading, run your program survey** (`./programs.sh` / `node tools/programs.mjs <app>`): a material that
  needed more than four parts used to drop one silently and now asks for the state it should have had (a
  character with feathers and skin shading under the cascades on Very Low, say), and a game part registered as a
  surface asks for its `_gi` and `_gibuf` states.

### Measured

- 890M, 1920 x 1080, `samples/custom_surface`: a frame takes 1.4 to 2.4 ms of GPU time on GL and 1.2 to 2.3 ms on
  WebGPU from Very Low to Ultra; the three surfaces add between nothing and 0.14 ms against the same room with
  plain materials (medians of four interleaved rounds, a round varies by about 0.2 ms; load 23, GPU clock 998 MHz
  mean). `tests/custom-surface-perf.mjs` prints the table. Estimate for a Vega 8: under 0.6 ms.
- Program tables: the sample's table is 99 states with three surfaces across every lighting mode and preset (29
  for the same room with plain materials); its cart is 3.11 MB against 2.85 MB, under 4 KB a state. Raising the
  part limit adds no program by itself: a state exists only when a game draws it.
- AnimationTree: a tree that walks and layers a one-shot over it on a 22-bone character takes 5.7 to 10.9 us per
  character per tick natively on the 890M laptop (a hundred characters: 0.6 to 1.1 ms; the machine was under heavy
  load from other work).

## v0.50.4 (2026-11-18)

### Fixed
- **Distant ground no longer shows the sky through holes on Macs (three.c 0.187.8).** With a depth prepass on, the
  prepass and the colour pass computed the clip position a last bit apart on Metal (Chrome on macOS, native WebGPU
  there), and the colour pass failed its depth test on about half the pixels of far terrain: a racing game's
  mountains looked bright, blotchy and shiny in Chrome on a Mac while every Linux host drew them whole. Every vertex
  program now declares its position invariant (WebGPU `@invariant`, GL `invariant gl_Position`, for WebGL on a Mac
  through ANGLE). Found and proved on a macOS runner with an Apple GPU: the cart draws the mountains whole with
  this, with holes without it; three.c's test checks all 340 WebGPU and 340 GL vertex programs, with a control.
- **An Explosion3D added to the tree before its `scorch_texture` is set no longer logs "texture not found" for
  the default sheet.** It loaded its scorch sheet the moment it entered the tree, so a game that added the node
  and then named its own sheet loaded the default `scorch.png` first, and a game that does not pack that file
  logged `Decal3D: texture 'scorch.png' not found in the assets` (an error: two games' CI smoke tests failed on
  it). The sheet now goes into the decal atlas at the next pre-render, which the warm-up's shader phase runs too,
  so it still loads under the loading screen, and it is the sheet the node names by then. Proved on such a game:
  its cart built against this engine logs nothing; built against v0.50.3 it logs the error. Gate `fx-explosion-kit`
  passes on GL and WebGPU.

## v0.50.3 (2026-11-18)

### Fixed
- **CI runs the cart-controls gate where the carts are built.** It reads plugin_demo's packed cart, which the native
  gates job never builds, so v0.50.1 and v0.50.2 failed CI there and published no SDKs. The gate now runs in the
  carts job (`node tests/cart-controls.mjs --carts build/carts/carts`) and tests/ci.mjs leaves it out of the native
  shares. v0.50.1 and v0.50.2 have no prebuilt SDKs: use v0.50.3, which carries both.

## v0.50.2 (2026-11-18)

### Fixed
- **A game that loads its bindings from `input.cfg` gets its manifest `controls`.** Games that keep their bindings in
  a bindings file they load themselves (`cw_input_load_bindings_asset("input.cfg")`, `action = bindings` lines) and
  have no `input.` lines in a project shipped with no `controls` field. cw_add_app now also reads `input.cfg` beside
  the `PACK` list as the input map; a `controls = ...` key still wins, and a bindings file by another name needs
  one. `tools/cart-controls.mjs` takes `--bindings <file>`. tests/cart-controls.mjs checks a bindings file with
  inline comments and the override winning over it.

## v0.50.1 (2026-11-18)

### Fixed
- **A game whose input map is in its packed `project.cwproj` gets its manifest `controls`.** v0.50.0 read only the
  `project.cwproj` beside `CMakeLists.txt`, so a game with the usual layout (the export project at its root, the
  input map in `assets/project.cwproj` beside the `PACK` list) shipped with no `controls` field and the host fell back
  to its default pad. cw_add_app now reads both, the packed one first, so a `controls = ...` key at the root still
  wins; `tools/cart-controls.mjs` takes several projects. tests/cart-controls.mjs checks the split layout, the root
  override winning, and a control (the root project alone) that must not give the list.

## v0.50.0 (2026-11-18)

### Changed
- **In a cart the wasmcart host draws every on-screen pad control; the engine draws none and claims no touch.** A phone
  playing a cart used to show two sets of controls, the host's pad and the engine's overlay, each catching touches.
  Now one place draws the pad. In a cart (CW_CART) the touch controls, anchored (`cw_touch_add_thumbstick`,
  `cw_touch_add_round_button`) and rect (`cw_touch_add_button`, `cw_touch_add_stick`), never claim a touch, so every
  touch reaches the game as gameplay (the pointer with `touch_pointer`, and the raw touches); the overlay is never
  drawn and `cw_touch_overlay_visible` is false. Native builds (desktop, Android, iOS) keep the controls and the
  overlay as before. New query `bool cw_touch_controls_on(void)` (`cartwheel/input.h`): true natively, false in a
  cart. A game that draws its own touch controls (rect controls, or anchored ones marked `hidden`) draws them only
  while it is true. `CW_TEST_TOUCH_CONTROLS=1` keeps the controls on in a cart, for tests.
- **In a cart a touch player's button prompts show the host's pad buttons.** The engine's touch controls are not drawn
  there, so a prompt pointing at them (`cw_prompt_text`, `cw_prompt_action`) named a control the player could not see.
  For a player on touch in a cart the prompt is now the pad glyph of the action's pad binding (an action on pad:south
  draws the face-button diamond with south solid), the button the host draws. The device is still reported as touch.

### Added
- **Each cart's manifest says which pad parts the host draws: `controls`, worked out from the project's input map.**
  `cw_add_app` reads `project.cwproj` and passes the list to wasmcart-pack as `--controls`: every `pad:` and
  `axis:` binding of every `input.<action> = ...` line (south `a`, east `b`, west `x`, north `y`, the d-pad
  `dpad`, lx/ly `left_stick`, rx/ry `right_stick`, lt `left_trigger`, rt `right_trigger`, lshoulder `l`,
  rshoulder `r`, start `start`, back `select`, lstick `l3`, rstick `r3`), plus the d-pad, `a`, `b` and `start`
  the shell's menus and pause read. A project key `controls = a, b, start` replaces the list and `controls = none`
  writes an empty one (a game played by touch alone: the host draws no pad). A project without an input map leaves
  the field out. `cw_add_app(... CONTROLS ...)` gives the list for an app without a project, and
  `node tools/cart-controls.mjs project.cwproj` prints what a project gets. What games do: declare their pad through
  the input map (or `controls`), and gate any touch controls they draw themselves on `cw_touch_controls_on`.
- Gates `touch-host-pad` (romdev, GL and WebGPU: a finger on input_demo's round button and one in its thumbstick's
  zone reach the game for all 12 frames, the button, the stick and jump stay untouched, `cw.touch_overlay` 0; after a
  touch the prompts sample's jump hint draws the pad face with south solid; control: `CW_TEST_TOUCH_CONTROLS=1` fires
  the button and jump and brings the touch button glyph back) and `cart-controls` (the token rule, an override, `none` and no
  input map; plugin_demo's built cart carries its project's list; a pack with an override and with
  `none`; controls: a pack without `--controls`, and `none` handed to wasmcart-pack directly).

## v0.49.0 (2026-11-18)

### Added
- **A level loaded in play shows the loading screen instead of freezing the window: `cw_loading_begin(step, user)`**
  (`cartwheel/platform.h`). From the next frame the engine calls the step once a frame, before any tick, under the
  same loading screen as the warm-up (progress through `cw_loading_set`); a scene app then compiles the new scene's
  programs a slice a frame as the warm-up's shader phase does. No tick runs while it loads and its frames are not game
  time; a test run does the whole phase in one frame, so its ticks are the same as a level built in one go. A racing
  game measured on the Radeon 890M (WebGPU, 1080p) loaded a race in one 1.2 s frame followed by two 670 ms frames of
  shader compiles. Gate `loading-phase` (the `loading_phase` sample on romdev, GL and WebGPU): the screen shows for
  every step (14 and 15 frames for 12 steps), no tick runs while it loads, the bar never steps back, and a test run
  ends with the same 150 ticks as the level built in its tick. Controls: `LP_SYNC=1` (the level built in one frame)
  shows no loading frame; `CW_TEST_LOADING_NO_SHARE=1` steps the bar back.

### Fixed
- **The loading bar no longer steps back when a scene app's shader phase takes over from the app's warm-up.** The
  shader phase appended 101 parts to the app's total, so an app that reported 12 of 12 steps (a full bar) dropped to
  about half. The app's part is now the first half of the bar and the shader phase the second.
- **The shader phase no longer builds every remaining WebGPU pipeline in its last slice.** It showed the first object of
  each material and object type, then all the rest at once; a WebGPU pipeline is also keyed on the vertex layout, the
  shadow passes and the render state, so the pipelines the first objects did not cover were all built in that one
  frame (300 to 430 ms in a WebGPU cart, nothing on GL). The first-of-each key now includes each attribute's type and
  size and the shadow flags, and the rest come in doubling bites a slice. Gates `warm-states`, `warm-culled` and
  `loading-phase` pass on GL and WebGPU.
- **A slow shader-phase slice makes the next one smaller.** The slices grew while no new program appeared, so one could
  reach several new programs at once (a 226 ms slice in a game's stadium load); a slice over 40 ms now halves the next.
  A loading phase with no step (`cw_loading_begin(NULL, NULL)`, the shader phase alone) has the whole bar instead of
  starting at half.

## v0.48.0 (2026-11-18)

### Added
- **A game sets the 3D scene's share of the output itself, below the Resolution setting's 50% floor:
  `cw_quality_scene_scale(s)`** (`cartwheel/quality.h`, s from 0.1 to 1; 0 gives the scene back to the setting;
  `cw_quality_scene_scale_get` reads it). A look that wants a small scene on purpose (a stylized post effect that
  pixelates, posterizes or redraws the picture, a retro look) renders the scene and its post at that share and has it
  scaled up with the Resolution setting's filter, while the HUD and every overlay pass stay at full size. It replaces
  the setting while it is set; the player's Resolution choice stays in the menu and the save and applies again at 0.
  `cw_render_size` reports the scene's size. Measured on a game with such a look at 1920 x 1080 on the Radeon 890M,
  WebGPU, GPU time a frame: 4.38 and 4.33 ms at 100% (two runs), 1.79 ms at 50%.

### Changed
- **Every overlay pass draws at the output's full size when the scene renders at a share of it** (the Resolution
  setting, `cw_quality_scene_scale`, `pixel_scale` with crisp UI). The scene used to be scaled up only at the first
  2D window pass, so a game's own `CW_PHASE_OVERLAY` pass that ran before the 2D canvas pass (order below -100) drew
  into the reduced scene target: `ctx->output` was 960 x 540 at 50% of 1080p, and what it drew was scaled up with the
  scene. The scene is now scaled up as the overlay phase starts, on GL and WebGPU, so every overlay pass, raw pass
  code included (`cw_pass_bind_target(ctx, NULL)`, `cw_pass_fullscreen`), sees the full-size output in `ctx->output`,
  `ctx->width` and `ctx->height`. A custom output (`cw_pipeline_set_output`) and split-screen views keep their own
  sizes. Gate `overlay-full-res` (the `overlay_full_res` sample on romdev, GL and WebGPU, its scene at 25% of 1080p):
  an overlay pass at order -200 sees 1920 x 1080 and its one-pixel checker alternates on 100% of the neighbour pairs,
  and `cw_render_size` is 480 x 270. Controls: `CW_TEST_OVERLAY_SCALED=1` (the old scaled target) gives the pass
  480 x 270 and 0% of the pairs alternate; `scene_scale 0` gives back 1920 x 1080.

## v0.47.1 (2026-11-12)

### Fixed
- **v0.47.0's CI was red, so it has no release; this is the same water change with CI green.** The water-see-through
  gate drives romdev, which CI does not have, so it is now listed as local only (`tests/ci.mjs`, the testing guide).
  The water-default-look reference was drawn again: a crate standing at the waterline in `water_ripples` now shows
  through the surface, which moved 1.5% of the wake region and nothing else. The CI shares were balanced with water
  gates counted at the default time, which put them all in one job that ran past its 90 minutes; the times in
  `tests/ci-times.json` are measured again from the last runs, so the water gates spread over the jobs.

## v0.47.0 (2026-11-11)

### Added
- **Water shows what is just under its surface, blurred and fading with depth, by day and much less by night.** The
  surface was opaque to a hull that dips below it, a rider's legs or a post: a game that hid them from the refraction
  (the way to keep their ghost off the water) saw them vanish at the surface, and what the refraction did draw read
  as a copy at full strength to a metre or more. A Water3D with the refraction (High and Ultra) now draws a
  submerged object through the surface as cloudy water does: blurred by a radius that grows with its depth (about a
  tenth of it, five taps over a disc, each by its own depth), tinted toward the water's colour, red eaten first, and
  faded by `exp(-depth / see_through)` with the depth straight down from the surface. `see_through` (metres, 0.4 by
  default; 0 is the old look) is the new property: 0.4 m of water leaves a third of the object, 1 m under a tenth,
  1.5 m nothing. `see_night` (0.05) is the share that stays with no light: the sun's light reaching the water
  (smooth through dusk, no pop) and the sky's night light scale the rest (`cw_water_get_stats`: `see_light`).
  What counts as an object is a point much shallower than the ground two metres around it on the screen (the second
  deepest of three taps), so the floor, a slope, a quay or a hull wider than that keep the old look, and an object is
  never read as a shoal: its depth makes no shore colour and no shore foam (a deck seen through the water read as a
  shoal with a hard foam edge). The colour taken from the refraction is capped, since a lit float's very bright
  colour went through the red-eating absorption as lime patches. Same shader on GL and WebGPU (a frame differs
  from the other backend in under 0.0002% of its pixels by more than 16 levels). New sample `water_see_through`
  (five slabs 0.05, 0.2, 0.5, 1 and 2 m under the surface, a half-sunk box, a stern, legs, a lit float) and gate
  `water-see-through` on GL and WebGPU: the slab's difference from the open water beside it is at least 40 at 0.05
  m and 30 at 0.2 m, under a quarter of that at 1 m and an eighth at 2 m, no foam over a slab, a bright float
  not blown out, 0.2 m under a quarter at night, and the light reaching the water with no step over 0.45 across
  dusk. Controls that must fail: refraction off (opaque), `see_through 0` (the old look: 1 m still 33, foam over
  57% of the slab, the float blown out) and `see_night 1` (night as bright as day). Cost on the 890M at High
  (frame({op:'timing'}), GPU mean, 3 interleaved rounds of the before and after carts and the before cart twice as the A/A
  control, whose difference was under 0.03 ms): `water_boat` +0.29 ms on GL (1.83 to 2.12) and +0.23 ms on WebGPU (1.83
  to 2.05), `water_shore` +0.34 ms on GL (1.80 to 2.13) and +0.24 ms on WebGPU (1.80 to 2.04). Open water pays for three
  depth reads and nothing else; the blur and the picture are a branch taken by the pixels of an object only (a first
  form, nine taps and four ground taps for every pixel, cost 1.2 to 1.7 ms). The effect is in the High and Ultra presets
  only, as the refraction is. Other water scenes: `water_ripples` and `water_open_sea` draw the same
  pixels as before; in `water_boat` and `water_shore` only what is under the surface changes (crates, hulls, pier
  legs: under 1.4% of the frame by more than 16 levels).
- **A game that hid its craft from the refraction can stop** (`cw_water_refraction_hide`, still 16 nodes): with
  `see_through` on the ghost of a hull part above the real surface is faint, and the part below it shows.

### Changed
- Games link a new program table: the water's surface program changed. Regenerate it (`node tools/programs.mjs`,
  or `./programs.sh` in a project) after taking this release.

## v0.46.3 (2026-11-10)

### Fixed
- **Gate scripts with keys run through romdev; run-cart sends them as the cart's keyboard.** A gate whose input
  script held keys (`input-keys`, `action2d-keys`) skipped romdev, so a game's keyboard bindings were checked natively
  and in Chromium only, and a game that runs its checks on romdev alone (the starter's `./test.sh`) could not check
  them at all. `tools/run-cart.mjs` now sends a script's keys as SDL scancodes on romdev's pad sets and input sequence
  steps, where a real host's keyboard delivers them (key down and up events with modifiers, the held mask every
  frame); a cart that never asked for a keyboard (`WC_FLAG_KEYBOARD`) fails the run, naming it, and so does an older
  romdev (before 0.155.0) that drops the keys. `input-keys` and `action2d-keys` run through romdev on GL and WebGPU
  in the same requests as the pad script of the same play (`input-keys`: 5 for its 62 frames, the keys on one input
  sequence; `action2d-keys`: 1288, as `action2d`, since its mouse entries take one each); `action2d-keys` reaches the
  pad run's exact state (`g.score` 3530, `g.state` 6) and both controls still differ (32% of pixels, `g.score` 50). Scripts
  with `text` entries still skip romdev: it has no text op.
- **The romdev mode's control ran the gate's own start requests.** `tests/gate.mjs --hosts romdev` gave a gate's
  control the gate's `startCmds` when it had no `controlStartCmds`, so the control of a gate whose control is the same
  frames without its requests (`fx-camera-fade`, `quality-scope-ssao`) was the gate's run itself and CONTROL PASSED
  on romdev GL and WebGPU since v0.40.0. The control gets `controlStartCmds` alone, as the native legs do; both gates
  pass through romdev with their controls differing (1.3% and 3.3% of pixels).

## v0.46.2 (2026-11-10)

### Fixed
- **The first image into the decal atlas cost its frame 13 to 21 ms on WebGPU.** A Decal3D's image went into the
  shared 2048 x 2048 atlas at the decal's first draw, and on WebGPU the whole atlas's mips 1 and 2 were rebuilt on
  the CPU then (4M texels box filtered in the cart) and uploaded; GL did it with glGenerateMipmap (about 4 ms
  natively, 10 ms and more through a cart host). A game whose first scorch mark landed mid-play paid it in that
  frame, and a near-clear decal with the image drawn at load was the workaround. Now every cell of the atlas (an
  image with its 4 pixel border) sits on the mip 2 grid, and its three levels are built from the cell alone when it
  is uploaded: a new image touches nothing else and nothing is rebuilt at draw time, on GL and WebGPU alike (GL no
  longer calls glGenerateMipmap on the atlas; WebGPU keeps no 16 MB CPU copy of it). And a screen-space decal's
  image is loaded when the decal gets it in the tree or enters the tree with it, not at its first draw, so decals
  set up before play load under the loading screen with everything else; the explosion kit puts its scorch sheet in
  as the Explosion3D enters the tree (or gets `scorch_texture` or `scorch_size` there). [cw_decal_preload](api:cw_decal_preload)
  does it ahead of time for any image a game stamps in play; a decal stamped with an image the atlas has not seen
  costs that image's decode in its frame (about 2 ms for a 128 x 128 PNG in a cart) and nothing more.
  `cw_decal_stats.atlas_load_ms` and `atlas_decode_ms` say what the last image cost. Through romdev on the test
  GPU (`samples/decal_late`: a decal with the atlas's first image stamped at tick 60, the stamp's frame against the
  run's usual frame): +0.2 ms of CPU on GL and WebGPU with the image preloaded, +2 to 3 ms when the stamp decodes
  it; the old path, kept as the gate's control under `CW_TEST_DECAL_FULL_MIPS=1`, +8 to 12 ms on GL and +13 to
  17 ms on WebGPU. `fx_decals` draws the same picture as before (WebGPU identical; GL within 2 levels on the
  minified splats, which glGenerateMipmap filtered). Gate `decal-first-image` (romdev, GL and WebGPU, every frame
  timed with `frame({op:'timing'})`, a frame's cost its least over three runs; its second control
  `CW_TEST_DECAL_NO_MIPS=1` leaves a new cell's mips empty and must lose the far mark, which samples mip 2).

## v0.46.1 (2026-11-10)

### Fixed
- **A physics step uses at most 12 threads by default.** A Box3D or Box2D world made with `workers = 0` (the default,
  `cw_world3d_def`, `cw_world2d_def`, `cw_world2d_set_workers`, `cw_box3d_tasks`, `cw_box2d_tasks`) was handed
  every job-pool thread, and past about 12 a step gets no faster and, with a frame's other jobs on the pool, slower:
  6000 awake Box3D bodies in a cart on a 24-thread machine stepped in 5.8 ms on 12 threads and 5.35 on 24, and a blast
  under load took 6.2 to 7.1 ms on 24 against 4.0 to 4.2 on 12. The default is now the pool, at most
  `CW_PHYSICS_DEFAULT_MAX_WORKERS` (12); a count of your own still overrides it, up to the whole pool.
  `cw_physics_workers` says what a count resolves to. The cap is a fixed count because a cart sees only the host's
  hardware threads (logical CPUs) and cannot learn its physical cores. The new `physics_workers` sample steps Box3D's
  and Box2D's large pyramids both ways on the host's own pool (through romdev on a busy 24-thread machine: Box3D 3.6
  to 5.3 ms per step on the default against 4.7 to 7.7 on every thread, Box2D 1.3 to 3.0 against 2.7 to 4.8), and the
  `physics-workers` gate checks the counts and that both ways give the same bits ([physics](docs/guides/physics.md)).

## v0.46.0 (2026-11-10)

### Added
- **The flash check runs through romdev.** `tools/flash-check.mjs --host romdev` (the default for `--app`) checks a
  game's built dual cart on GL or WebGPU (`--gpu`) with no native run: `tools/run-cart.mjs --flash-from K` loads the
  cart and runs the start requests, environment and input script to frame K-1, then one romdev
  `frame({op:'flash'})` call steps frames K to N, filters every frame as a native dump is (a box in linear light, by 8)
  and runs the same photosensitive analysis and its 8 Hz strobe control on the server. A run of 1800 frames is three
  requests, never one a frame. Pad input and `@N` start requests inside the checked frames ride on that call. The
  output adds the worst second's frames and numbers and the romdev request count; `ROMDEV_URL` picks another server.
  `tests/flash-check.mjs` runs fx_explosion through romdev on GL and WebGPU with the frames kept and checks that
  romdev's numbers equal `tools/lib/flash.mjs`'s on those same frames (they agree to the last digit on both).

### Changed
- **A romdev run's `--env` reaches the game in frame 1.** `tools/run-cart.mjs --host romdev` sends a test's
  environment with the load (romdev's `firstCommand`, answered in the frame the load runs), as a native run has it
  in its process environment, instead of with the first start request at frame 2, where a switch the game read in
  frame 1 was missed. Needs romdev 0.153.0 or later; an older one, or a request the cart refuses, fails the run.

## v0.45.1 (2026-11-10)

### Fixed
- **A native run's scripted finger never tapped.** The native input script (`CW_INPUT`, written by
  `tools/run-cart.mjs` from a gate's `touches`) held a finger down and lifted it, but never marked the frame it
  landed as a tap, the edge SDL's finger-down event gives a real device and a cart host's pointer slots give a cart.
  Anything that reads a tap (`cw__input_tap`: the shell's menus and join screen, the graphics page) saw none on a
  native run, so `shell-touch` stayed on the title there while it passed through romdev on GL and WebGPU. Real touch
  screens (Android, a touch laptop) were never affected: their fingers arrive as SDL events. A scripted finger now
  taps on the frame it lands, on GL and WebGPU alike, and `shell-touch`, `shell-touch-pause` and `shell-mouse` run
  natively again (CI on llvmpipe and lavapipe) as well as through romdev; each keeps its control (the taps in an empty
  corner), which the unfixed script could not tell from the real run.

## v0.45.0 (2026-11-10)

### Added
- **GPU timing through romdev.** `tools/quality-range.mjs --host romdev` measures every preset's GPU time from the
  built cart through romdev's `frame({op:'timing'})` on the server's pinned test GPU, GL and WebGPU, with no native
  run: each preset a fresh deterministic load run to the same frame, the last 60 frames timed. On the 890M it read
  night_street within about 10% of the native pass sums at every preset on both backends. A 720p sample is loaded at
  romdev's preferred 1080 lines, as natively it gets `CW_RENDER_SCALE`; the control asks every preset for High; a
  noisy run (another process on the GPU) is run again. `tools/lib/romdev-timing.mjs` is the client a game's perf
  gates use: one load (with an optional first-frame request such as `env NAME=value`), setup requests, a warmup and
  the measured frames, checked against the test GPU.
- **A cart's pass timers on WebGPU.** A cart now times its passes when the host's WebGPU device has timestamp queries
  (romdev with `gpuTiming:true`): the `pipeline` request reports `timer_query` true and each pass's GPU ms, as a
  native run does (their readbacks, and 2D's, complete between frames, as a cart's pixel reads do). A browser host's
  device has none and nothing changes there.

## v0.44.2 (2026-11-10)

v0.44.1 was never released: its tag points at the commit after v0.44.0 (a CI change only) by mistake. Use v0.44.2.

### Fixed
- **Split screen's volumetric fog state said the fog was off.** Since v0.41.0 a run without the fog grid zeroes
  `cw_volumetric_fog_get_state`, so a game sees the fog go off when a preset turns it off in play. Split screen ends
  each frame with its overlay run, which has no camera and so no grid, and it zeroed the state the views had just
  set: every split-screen frame reported no fog (gate `fog-split` failed on every host). The views still drew their
  fog; only the state was wrong. A run with no grid now keeps a grid built earlier in the same frame, and a frame with
  none still reports off (gate `fog-volumetric-off`).
- CI: `warm-states`, `text-floor` (tools/check-text.mjs runs its screens on romdev) and `fx-distort-fringe` are
  local gates (they need romdev), and the WebGPU run leaves out romdev-only gates as the GL run does (`shell-touch`,
  `shell-touch-pause`, `shell-mouse`); `unit-weakgpu-auto` reads the run's `unit.failed` at the end
  (`CW_DEBUG_DUMP`), so its control sees the injected failure, which runs at frame 2, after the suite's summary line
  it read before; a stalled apt mirror times out and retries instead of holding a job until its time limit.

## v0.44.0 (2026-11-09)

### Added
- **The shell's menus take touch.** A finger on a touch screen (any of wasmcart's pointer slots 1 to 9) taps menu
  items on the title, pause, settings and graphics pages as a mouse click does, whether or not the app sets
  `cw_app_desc.touch_pointer`; before, only the mouse reached them, so a tap on Play did nothing on a phone. A tap (or
  click) on the join screen seats the keyboard's player, who holds the mouse and touch, and plays (in a match, goes
  back to it), and with no pad seated the screen says "tap to play". Gates `shell-touch`, `shell-touch-pause` and
  `shell-mouse` (sample `shell_join`, through romdev on GL and WebGPU), each with its taps in an empty corner as the
  control.
- `tools/run-cart.mjs --warmup-spread` runs on romdev too: the cart loads with no seed, as a player's host runs it
  (the warm-up spread under the loading screen, the real clock), quality locked to High unless `--keep-auto`.
- `tools/programs.mjs --carts` also runs each cart, and each gate's run with `--gates`, that way, so a survey sees what
  a player's first frames draw; a deterministic load does the whole warm-up inside frame 1 and never showed it.
- Sample `warm_states` and gate `warm-states` (below).

### Fixed
- **A player's first frames drew program states play never asks for, and the red "no program" banner stayed up.**
  The warm-up's shader phase renders the scene a slice at a time, several slices a frame, and each slice is a pipeline
  render of its own; only a frame's first slice had the tree's pre-render, so the later ones had no cascaded sun and
  drew it as a plain shadowed light (`standard+...+shadow+l1501+s100+xgi` and the like). No survey found those states
  (a deterministic run has no slices), so a cart whose table was complete in every check still showed the banner on a
  player's machine and left those draws out. Every slice now gets its pre-render. Gate `warm-states`: sample
  `warm_states` (a cascaded sun, a probe grid, many meshes over few materials) loaded through romdev as a player's
  host runs it has no missing state on GL and WebGPU; its control, `CW_TEST_WARM_NO_PRERENDER=1`, drops the later
  slices' pre-render and must miss states.
- The probe grid and reflection probes no longer capture during a warm-up slice, which showed only part of the scene:
  a grid baked there kept that partial scene's light. They wait for the warm-up's full render.
- The debug field `cw.three.missing_states` holds the whole list (up to 16 KB); it was cut at 1 KB, which hid states
  from the gates and checks that read it.

## v0.43.2 (2026-11-09)

v0.43.1 was never released: its tag points at the v0.43.0 commit by mistake. Use v0.43.2.

### Fixed
- **Carts get their title.** wasmcart moves to v0.41.0 (both the GL test host pin and the WebGPU tier pin), whose
  wasmcart-pack packs `--title`, so `project.cwproj`'s `title` / `cw_add_app(... TITLE "...")` now reaches the
  manifest's `title` and `tools/check-art.mjs` no longer reports `title: missing` on a cart that sets one. The cart's
  version is unchanged: cw_add_app still works it out (`tools/cart-version.mjs`) and passes it as `--version`, which
  the newer pack's own git rule never overrides.
- Cart SDKs ship wasmcart's `src/cartVersion.js`, which wasmcart-pack imports since 0.39.0; without it the SDK's pack
  tool could not start.

### Changed
- `tests/cart-art.mjs` checks the title on every run: a pack tool without `--title` fails instead of being skipped,
  and a new control packs the fixture without `--title` and must find no title.

## v0.43.0 (2026-11-09)

### Added
- **`tools/check-art.mjs`: a built cart's launcher art, checked.** `node tools/check-art.mjs <cart.wasc | carts dir>`
  reads the manifest and art out of each `.wasc` (nothing else is inflated) and prints one line per problem, exit 1 on
  any: a missing `title`, a missing picture (icon, cover, background, logo, title screen, at least one screenshot), a
  screenshot without a label, a file that is not a whole PNG or JPEG (every PNG chunk's CRC, its image data inflating
  to the full picture, a JPEG's frame, scan and end marker) or whose extension names the other format, an icon not
  square or under 256 x 256, a cover not 2:3 or under 600 x 900, a background not 16:9 or under 1920 x 1080, a logo
  that is not a PNG, not wider than tall, under 1280 wide and 720 tall, or without real transparency (under 5% of its
  pixels at most half opaque), a title screen or screenshot under the cart's size (1920 x 1080 when the manifest
  declares none). It cannot read text in a picture, so each cart prints `cover: name not machine-checked`: look at
  the covers. Shipped in every SDK; `tests/check-art.mjs` runs it with 18 controls that must fail, a 16:9 cover first.
- **A game's title.** `project.cwproj`'s `title` (or `cw_add_app(... TITLE "...")`) goes to the cart's manifest
  `title`: the game's name as people read it, for launchers and frontends; the app's name stays the cart's id. It
  needs a wasmcart-pack that knows `--title` (after wasmcart 0.40.0); the pinned one ignores it until the pin moves.
- `tools/lib/wasc-splice.mjs` `readNamedEntries(wasc, names)`: the named entries of an archive, inflating nothing else.

### Changed
- The `hello` sample's art fixture has a 1920 x 1080 title screen and screenshot, so the sample passes the art check.

## v0.42.0 (2026-11-09)

### Added
- `cw_rollback_set_no_rollback` (cartwheel/net.h): the desc's `no_rollback` test control, set after creation (a gate's
  switch that arrives in play).

### Changed
- `AGENTS.md`: every check goes through romdev. The no-strobe check is a game's own flash meter (debug fields read over
  a ranged romdev run, at most 3 flashes a second, with a control) until romdev can hand over frames in ranges for
  `tools/flash-check.mjs`; the engine checkout's gate command is `--hosts romdev --gpu both`.

### Fixed
- **Every engine gate's switches reach its cart on romdev.** A gate's `env`, `controlEnv` and WebGPU controls' `env`
  go to a cart as the debug channel's env request, answered at frame 2; 93 of 161 such runs failed because the switch
  was read in `init` or the first frame (`fx_distort` read `FXD_OFF` in its init, so its romdev control failed). Each
  is now read with `cw_test_env` where it acts and applied from frame 2, natively the same: 35 samples (`fx_distort`,
  `gi_room`, `gi_probe_check`, `vertex_colors`, `instanced_attributes`, `character_skin`, `texture_filtering`,
  `perf_nodes`, `audio_3d`, `audio_play`, `nav_links` (the links removed and the region baked again), `r2d_hdr`,
  `r2d_motion`, `ui_scene`, `water_open_sea`, `water_ripples`, `night_street`, `fx_pipeline`, `fx_decals`,
  `fx_bursts`, `fx_collide`, `fx_sub_emitters`, `decal_walls`, `fx_mesh_decals`, `vis_impostor`, `vis_city`,
  `viewmodel_demo`, `lightmap_yard`, `rim_light`, `prompts`, `gltf_scene`, `post_synth`, `l10n_demo`,
  `triggers_demo`, `net_arena`), the unit suites (the injected failure and a suite's `cw_test_late()` case run at
  frame 2; `unit.done` waits for them), `fx_gpu`, and the engine's own switches (`CW_TEST_PROMPT_BREAK`,
  `CW_TEST_LIGHTS_STALE`, `CW_TEST_NO_REMARK`). Only control runs change: a gate's main run reads nothing new.
  Gate `env-romdev` runs each such
  environment on its cart through romdev (0 of 161 refused; control: a variable a unit suite reads in its init on
  purpose is refused).
- **LightmapGI `shading` set after the bake applies.** It was read only when the bake landed, so a change in play (the
  lightmap-yard control's `LIT`) did nothing; a lightmapped mesh now keeps its original material and is remade from it.
- `unit_resource`'s GPU-resident check holds on WebGPU (the texels go to three.c, which uploads them at the first draw;
  there is no GL texture).
- The romdev mode's WebGPU leg (`gate.mjs --hosts romdev --gpu both`) runs gates written for GL alone: gate keys
  `glOnlyFields` (state measured on GL only: viewmodel's `vm.wall_ok`), `vsGlTol` (a GPU readback that rounds differently:
  fx-collide's mean height, 1 mm) and a top-level `vsGl` (lightmap-bake's ball covers 0.1% of the frame). All 121 gates of
  the samples changed here pass on romdev GL and WebGPU with their controls failing; 4 are native only.

## v0.41.0 (2026-11-09)

### Added
- **`AGENTS.md`**: the page a coding agent reads first, shipped in every SDK. Where to start (the template and the
  example game closest to the brief, by game type), how a game is laid out, the APIs most games use with examples
  that compile against the headers, the build, run and check loop through romdev (ranged calls), the rules that keep
  a game from failing and the mistakes made most often with their fixes. The SDK also ships `tools/flash-check.mjs`.
- **`DEV=1 scripts/build.sh [targets]`** in an engine checkout: dev carts (no ThinLTO, no wasm-opt) for the
  edit-build-run loop, and the named ninja targets only (`scripts/build.sh platformer3d`). platformer3d after a
  one-line change: 11.2 s (release cart: wasm-opt is 12 s of it) to 1.9 s for the native build and the cart.
- `tools/run-cart.mjs` answers `--start-cmds "@N cmd"` on romdev too (the frames before N in one step, the
  request on frame N).
- **The SDK ships `tests/gate.mjs`** (a game runs its `tests/gates.json` with `CW_PROJECT_ROOT=<game> node
  <sdk>/tests/gate.mjs`), `tools/flash-check.mjs` and `AGENTS.md`; `scripts/sdk-link-check.sh` fails an SDK that lacks
  any file a game's scripts name or a module one of them imports (control: the v0.39.1 SDKs lack `AGENTS.md`).

### Changed
- **A dev cart's pack after a code change splices the new `cart.wasm` into the last archive** when the assets,
  art, version and pack command are what the last pack had (`tools/cart-version.mjs pack --reuse-assets`, which
  `cw_add_app` passes with `CW_CART_DEV`; `tools/lib/wasc-splice.mjs`). Packing deflated every asset again: 4.2 s
  of fighter's 4.5 s cart link (130 MB of models). The archive has the same entries in the same order with the same
  bytes as a fresh pack; a release cart is always packed in full. A games repository's fighter after a one-line
  change, native and dev cart: 6.0 to 7.6 s before, 2.5 to 2.7 s after. Gate `cart-repack` (a stored and a
  deflated wasm against fresh packs, `unzip -t`; an asset changed, added or a new version packs in full; controls:
  a splice past a changed asset and a splice of the old wasm are caught). The cart loaded in romdev draws the same
  frame and debug state as a fully packed one.
- **`tools/programs.mjs` also surveys each preset switched in play**: High to each other preset half way through a
  run, and each back to High, natively and with `--carts` (`--no-switch` leaves them out). Content a game builds
  for the preset it starts on, drawn with another preset's renderer state, asks for states no run started on one
  preset asks for; those draws vanished after a player changed the preset or Auto stepped down ("1 draw state(s) have
  no program" mid-race). Gate `programs-switch`: a scene that adds shadow-casting omni lights on High draws
  everything after a switch to Very Low, natively and as the dual cart through romdev on GL and WebGPU; control: the
  same scene with a table surveyed `--no-switch` misses `standard+instbig+shadow+l1200+s100+xplain`.
- three.c v0.187.7 (`t3_renderer_set_missing_hook`).

### Fixed
- **Reflection probes and the probe grid act on FORWARD lighting with a cascaded sun.** The GI part joined only bare
  materials and those with the clustered lights' part, so with FORWARD lighting and sun cascades (every material
  carrying the sun's `csm` part) no material took it: `cw_gi_get_stats` read 0 materials and the probes did nothing,
  silently. It now composes after `csm` too (`xcsm_gi`, `xcsm_plain_gi` on Very Low). A material the GI part still
  cannot join while the tree has probes is named in an error with the parts it composes with. Gate `gi-probe`: the
  mirror ball in `gi_probe_check` with `GI_CSM=1` shows the six walls and 7 materials carry gi, on GL and WebGPU;
  control `CW_TEST_GI_SKIP_CSM=1` (the old rule) reads 0 materials and fails the ball.
- **A draw with no program says what it is and how to fix it.** Each missing state logs `render: NOT DRAWN: node
  "/root/Level/Crate" (mesh "..."), MeshStandardMaterial "...": its program state ... is in none of the app's
  program tables`, naming the nearest node holding the drawn object, the glTF mesh and the material; the pipeline's
  error then gives the command for this app (and the SDK form, and `--carts`), says a preset changed in play is a
  cause, and names the guide section (rendering-3d.md, "Program tables"); the banner points at the log. render3d's
  error named `<app>` instead of the app; its extension error names the call (`t3_extension_set_texture`). Gate
  `programs-switch` checks the node, material, command and guide in the log (control: a run with nothing missing
  logs no NOT DRAWN).
- **`cw_volumetric_fog_get_state` reads inactive once a preset turns the fog off in play.** It kept the last grid's
  `active` and `volumes` after the effects detail dropped to Very Low or Low, so a game that swaps in a stand-in
  when the fog is off showed neither. Gate `fog-volumetric-off` (High, then `quality verylow` at frame 20, natively
  and through romdev on GL and WebGPU; control `CW_TEST_VFOG_STALE=1`, the old state, fails).
- **The first rebuild after a clean configure no longer recompiles every cart object.** `cmake/cart.cmake` included
  wasi-sdk's toolchain file, which appends `-pthread` and the memory flags to the cached flags; CMake reads a
  toolchain file twice on a first configure, so the flags changed on the second configure and every object (the
  whole engine in an engine checkout) rebuilt once. The flags are now `CMAKE_*_FLAGS_INIT`; the wasm is byte
  for byte the same. Gate `cart-toolchain` (control: wasi-sdk's own file changes the flags).

## v0.40.1 (2026-11-09)

### Fixed
- **Heat haze, shockwaves and blasts no longer paint rainbow fringes.** The distortion pass split the picture's colours on High and Ultra (red sampled further along the bend than green, blue the other way, a third of the shift apart), which drew oil-slick colour round every haze column and blast ring over a high-contrast background. It now moves the picture without splitting it: a colourless shimmer on every preset, the same on GL and WebGPU, with two texture reads a pixel fewer where it bends. `cw_quality_scale("dispersion")` is 0 (it no longer appears in the effects table). New gate `fx-distort-fringe` (`tests/distort-fringe.mjs`, romdev, GL and WebGPU): fx_distort with its scene turned grey, the share of the pixels the distortion changed that come out coloured; 0 % now, 24.8 % on v0.39.1's build, and a frame with red and blue moved 3 pixels apart fails it as its control.

## v0.40.0 (2026-11-09)

### Added
- **Gates run on romdev alone, GL and WebGPU.** `node tests/gate.mjs --hosts romdev [--gpu webgpu|both]` runs no native leg: the game's dual cart on romdev with GL is the reference (a real picture, `expect`, the text floor, missing program states, prompt errors) and its control on romdev GL must differ from it; with `--gpu webgpu` or `both` the same cart runs on WebGPU with the same checks, its named state exact against the GL run, its frame within `webgpu.vsGl` and `maxArea`, and its own control must differ from both. Gates that leave romdev out, tool gates and `webgpu.controls` are listed as skipped, never counted as passing. Before, `--hosts romdev` crashed reading a native reference shot, and `--gpu webgpu` ran only gates with a `webgpu` block. The mode takes no GPU suite lock (it runs no GPU work of its own). `--gates-file` takes an absolute path too.
- **A gate's environment reaches a cart.** The debug channel's new built-in `env NAME=VALUE ... [-- request]` sets variables in the running game on any host; every cart link wraps `getenv`, so a game's own `getenv` calls read them unchanged. `tools/run-cart.mjs --env '{"NAME":"v"}'` (the gate runner passes a gate's `env` and `controlEnv`) sends it riding on a request each host sends anyway, so no host's frames move: before frame 1 on Chromium and wasmcart-native, at frame 2 with the first start request on romdev. A variable the game read before the request arrived fails the run, naming it, rather than running unset. `cw_test_env(name)` (cartwheel/debug.h) reads a test switch alike on every host: NULL in the first frame, the variable from frame 2. derby's `DERBY_NO_MUD` control and partypack's `PP_ROUNDS` boards (read from frame 2) pass on romdev GL and WebGPU against the values measured natively.
- **`tools/check-text.mjs` runs on romdev** (the default; `--host native` for the native build): each screen is a run of the cart, its `env` sent as the env request, the text sizes read from the `text` request after the last frame. `--pref` needs `--host native` (romdev takes no preferred frame size from a client).
- `tools/lib/flash.mjs` `boxDown` (a cart host's RGBA frame filtered down in linear light as a native frame dump is) and `frameDumpHeader`; `tests/flash-check.mjs` checks the filter against sums worked by hand.

### Changed
- **`tools/run-cart.mjs` sends romdev ranges, never a request per frame.** A pad-only input script goes to romdev as one `input` `sequence` call (each entry held until the next, the last to the run's end) instead of a step and a set per entry: a 700-frame derby run with a 10-entry script took 25 requests and now takes 5, with the same frame and state byte for byte. Only mouse, touch or wheel entries take requests per entry. The result reports `romdevCalls`, and every request names its caller (`x-romdev-agent`, `CW_ROMDEV_AGENT`).
- **`tools/flash-check.mjs --app` defaults to romdev and stops there** (exit 2, saying why): romdev cannot hand over every frame of a run in ranged requests yet, and a request per frame floods the shared server. `--host native` runs the engine's own samples natively as before; `--dump` and `--dir` are unchanged.
- `tools/quality-range.mjs` says it is native only: a cart on romdev has no GPU timer (`pipeline` reports `timer_query` false on GL and WebGPU), so a game's gates leave the timing out until romdev can time a cart.

## v0.39.2 (2026-11-09)

### Changed
- **GL's depth prepass costs about a fifth less.** It draws into a framebuffer that holds only the scene's depth. With the scene's colour target bound and colour writes masked off, Mesa's radeonsi still ran much of each colour program's fragment work for the prepass (the sun's cascaded shadow filter above all: the prepass read 0.35 ms with the sun's shadow off and 0.50 with it on, where WebGPU's pipelines, which know at creation that they write no colour, read 0.33 to 0.34 either way). The depth written is the same, so the picture is too (Ember Throne's meadow, native GL frames 300 and 420 byte-identical with and without; the romdev GL and WebGPU frames of its cart identical to the last release's). Ember Throne's meadow on the 890M at 1080p High, six interleaved rounds (load 2 to 3, the GPU at 1380 to 1450 MHz): the GL prepass 0.50 to 0.40 ms. `CW_TEST_PREPASS_COLOR=1` (native) draws the prepass into the scene target as before, the timing control (0.50 ms in the same rounds).

### Fixed
- **`tools/run-cart.mjs`: a long romdev run is no longer cut off at five minutes.** Its romdev calls went through Node's fetch, which stops waiting for a reply after 300 s, so a 2400-frame step on a busy GPU pool failed with "fetch failed". The calls now go over node:http and wait `CW_ROMDEV_TIMEOUT_MS` (default 300000) plus `CW_ROMDEV_FRAME_MS` (default 500) for each frame a call steps; a call past that fails naming both (the testing guide says so). Control: `CW_ROMDEV_TIMEOUT_MS=2000 CW_ROMDEV_FRAME_MS=1` fails the load at 2 s.

## v0.39.1 (2026-11-09)

### Fixed
- **The sun's shadow maps are drawn once a frame with screen-space reflections or SSGI on, not twice.** The "gi" pass draws the half-resolution G-buffer before the view's own render, and that render drew every armed shadow map (with the surfaces the G-buffer leaves out missing), so the pass re-armed them and the view's render drew them again. The G-buffer now draws holding the maps (`t3_renderer_set_shadow_hold`, as the probe faces have since v0.39.0): it reads none of them, and the view's render draws them once. The frame looks the same (the maps it samples were always the second drawing). arenafps's Foundry in four-view split screen (a 2048 sun map, SSR on): 2 shadow-map draws a frame before, 1 after; the "gi" pass's GPU time 1.75 to 1.16 ms on GL on the 890M (mean of two runs each, on a machine under load: indicative). `CW_TEST_GBUF_SHADOWS=1` (native) draws them in the G-buffer as before, the timing control.

## v0.39.0 (2026-11-09)

### Changed
- **Reflection probe captures cost a fraction of what they did, and no frame pays for a whole one.** three.c 0.187.6 draws a capture's filtered levels side by side in one target and copies them into the cube (each of the 30 face-and-level passes used to wait for the one before it), and copies level 0 instead of filtering it. A ReflectionProbe3D now captures at its own `resolution` (r187's `fromScene` raised every capture to 256 a face, so a 64 or 128 probe paid for 256). An EVERY_N_FRAMES probe refreshed every 2 frames or more spreads each capture over those frames (a few faces of the scene a frame, the filter in a frame of its own); a first capture, a new size or a request is still made whole. The faces use the shadow maps as the last frame drew them (`t3_renderer_set_shadow_hold`), so a capture draws no shadow pass of its own. A mirror-ball pinball table at 1080p High on the 890M (a 128 probe every third frame): the worst frame from 8.5 to 4.3 ms on GL and from 10.0 to 4.9 ms on WebGPU, the window's mean from 3.5 to 3.0 ms (GL) and 4.3 to 3.3 ms (WebGPU). A 128 capture reflects a little less sharply than the 256 it used to be raised to; set `resolution = 256` to keep that, now at about two thirds of its old cost.
- **Terrain: two reads a map for the stochastic tiling, not three.** The least-weighted of a point's three cells has no share and is not read; the other two are read together. The cells and their offsets are unchanged, the ground looks the same (a pebbled path or a flagstone floor is a little crisper: no ghost of a third offset under it), and Ember Throne's meadow scene pass went from 4.43 to 3.71 ms on GL and 4.06 to 3.80 ms on WebGPU (interleaved rounds, a loaded machine, the GPU near 900 MHz). Which two layers a point blends is worked out on the CPU per control cell (a new `pair` texture, rebuilt with the control map): the shader reads one control texel and that cell instead of searching seven candidates over four texels. Projects with terrain regenerate their program tables to get both (an older table still draws as before).
- **The sun disk is drawn only where it can be** (the scissored box round its disk), on GL and WebGPU: the same pixels lit, nothing else shaded. Ember Throne's meadow: `sky_sun` 0.07 to 0.04 ms on GL, 0.29 to 0.11 ms on WebGPU. What WebGPU's pass timers still give `sky_sun` beyond that is the wait for the scene before it: with the sun's pass skipped, that time shows in the next pass instead.

### Fixed
- **WebGPU pass timers time the water's refraction.** three.c's render of the scene under the water ran on the frame encoder with no timestamps, so the "water" pass read only its depth copy (0.03 ms) where GL read the whole render; it is now timed as a span of the pass (0.22 ms in Ember Throne's marsh). GL's water pass there (0.40 ms) is that render and the frame's shadow maps, which the frame's first render draws (the depth prepass when there is no refraction).

### Added
- **`tools/lib/gpu-clock.mjs`**: the test GPU's shader clock sampled while a run measures GPU time (`gpuClock`, `clockLine`). An integrated GPU's clock follows how busy it is, so a CPU-bound run on a loaded machine reads every pass at the floor clock (600 to 700 MHz of the 890M's 2900) and two to three times slower. The profiling guide's new section says how to time GPU work so the numbers hold: A and B back to back in one hold of the suite lock, the clock and the load beside every time, medians of window means, a control that must fail. Neither `CW_WGPU_POWER` nor a pool's `CW_GPU_POWER` moves the clock (measured: the same runs at the same clocks).
- `samples/gi_probe_check`: `GI_EVERY` and `GI_RES`; `tests/gi-probe.mjs` checks captures spread over frames against a whole one, and a 64 capture against the known walls.

## v0.38.9 (2026-11-08)

### Removed
- **Screen shake.** No camera shakes in cartwheel: a hit, a landing or a blast is felt in the pads (`cw_input_rumble`) and seen in the effects. The shell's Settings page has no Screen shake row. `cw_shell_screen_shake()` is deprecated and returns 0 at any stored level, so a game that multiplied its shake by it shakes nothing. `cw_shell_shake_level` and `cw_shell_set_shake_level` are deprecated and only keep the level an older save stored (a save keeps its layout and a game's save migration can still read it). `cw_shake_offset` is deprecated: `cw_explosion_shake` is now documented as a strength for a pad's rumble, never a camera offset. The shell unit test checks 0 at every level with reduced motion on and off, and that the stored level survives an init; its control (the old Full answer of 1) fails. The explosions, game shell and accessibility guides say so.

## v0.38.8 (2026-11-08)

### Fixed
- **The explosion kit's flash no longer strobes.** Its pooled light jumped to full brightness on the blast's first frame and flickered about 11 times a second (its energy times 0.9 + 0.1 sin(70 t)) as it faded. It now swells over the new `flash_rise` property (eased, 0.08 s by default, at most half the flash) and falls smoothly to nothing at `flash_duration`: one rise and one fall, nothing that oscillates. One `Explosion3D` takes a flash at most every third of a second, so a looping or quickly refired blast cannot strobe either, and each flash runs on its own curve to its end, even when its node fires again or leaves the tree (a refire used to leave the old light lit at whatever level it had reached). `tests/explosion.mjs` traces the flash energy every frame (`FXE_TRACE=1` in `fx_explosion`) and holds it to a swell over at least 3 frames from under a quarter of its peak followed by only a fall; the old curve fails the same judge. Games that use the kit (hordeshooter, crawler, arenafps and fighter in more-cartwheel-examples; towers in even-more-cartwheel-examples) get the new curve when they update; destructo sets its flash to 0 and is unchanged.
- **Engine samples and the action2d game no longer flicker or flash.** `night_street`'s muzzle flashes switched on and off about 3.5 times a second; each now swells over 5 ticks and fades over 15, 1.5 times a second. `rim_light`'s pulsing rim beat 4.3 times a second and now about once. `r2d_hdr`'s torches carried a 4.9 Hz wobble, now 1.2 Hz; `showcase`'s campfire light changed 12 to 40 times a second, now under 3. action2d's hero blinked on and off 5 times a second while invulnerable and now turns translucent; its full-screen white boss flash (95 % on the first frame) and red hurt tint (35 % on the first frame) now swell softly to 16 % and 14 %. The accessibility guide lists what the engine's own effects do.
- **2D normal maps turn with their sprites.** A rotated or flipped normal-mapped sprite was lit as if unturned (src/render2d): its normal map's x and y were written to the normal buffer as they were, whatever way the sprite faced. The lit sprite, instance and particle shaders now take where the texture's axes point on the canvas from the screen derivatives of the uv and of the canvas position, and turn the normal into them, on GL and WebGPU: `rotation`, `flip_x`, `flip_y`, an instance's rotation and flip flags, a particle's spin and a turned camera all count. An unturned, unflipped sprite writes exactly what it did. New sample `r2d_normal_turn` and gate `r2d-normal-turn`: turned sprites and instances (30, 90, 137 and 200 degrees, each flip, both, a flip then a turn) match unturned sprites whose normal maps hold the turned normal, within 3 levels on both APIs; the unturned normals (the old lighting) are at least 12 levels off in every row.
- **WebGPU pass timestamps time every pass.** While the pass timers ran, every draw opened its own render pass with its own pair of timestamps, so a pass of a few hundred draws used up the frame's 256 timestamps and the passes after it (velocity, TAA, tonemap and the rest of the post chain) went untimed: `gpu_ms` undercounted on WebGPU against GL. Draws into one target now share a render pass and one pair while timing too (an open render pass closes when the timed pass changes, so each pass keeps its own time), clears are timed with the draws after them, the frame holds 1024 timestamps, and running out says so once. The decals pass and the sky's sun disk, which record render passes of their own, were never timed on WebGPU (they read 0 ms); they are timed now. Gate `pass-timing`: `fx_pipeline` with 600 draws in its scene pass (its decals and particles after it) and `post_stack`'s full segment (velocity, TAA, tonemap) are timed on WebGPU for every pass GL times; its control (`CW_TEST_TIMING_SPLIT=1`, a render pass per draw as before) leaves passes untimed.
- **A big 2D stream on WebGPU goes up in pieces.** render2d writes its vertex and index streams to the GPU at most 4 MB at a time (one 6 MB write was seen to abort inside Dawn), never grows a stream buffer past the device's largest buffer, and a pass too big for that buffer is not drawn and logs one clear error instead of losing the device. Gate `r2d-big-stream`: `r2d_stress` sprites200k (a 22 MB vertex stream) draws on WebGPU as on GL, and with `CW_TEST_R2D_STREAM_MAX` lowered under the stream the pass is skipped with the error and the run ends normally.

## v0.38.7 (2026-11-08)

### Fixed
- **The flash check no longer calls a 3 Hz pulse flicker.** Three flashes a second is the bound itself, but the one-second spectrum's 1 Hz bins put any slow wobble of a game scene (a light swaying, a camera bob) at 3 Hz, so real games failed on it. The flicker measure now reads two-second windows every half second (half-hertz bins) and counts a peak from 3.5 Hz up; a peak that drifts one bin between windows still counts as held. The `flash-check` gate adds a small light pulsing at exactly 3 Hz (passes) and at 4 Hz (fails), and `node tests/flash-check.mjs --synthetic` runs the synthetic cases without a GPU.

## v0.38.6 (2026-11-08)

### Added
- **A flash check: `tools/flash-check.mjs`.** It runs an app natively for N frames on the fixed clock (with a gate's input script and start requests) and holds every frame to the photosensitive flash thresholds of WCAG 2.2 success criterion 2.3.1 and the Harding test: at most three general flashes and three red flashes in any second over a sixth by a sixth of the screen, the same for small lights that switch together over a quarter of a 10-degree field, and no regular flicker from 3 to 30 Hz in any twelfth by twelfth of the screen. `--max-rise` can also bound the hardest two-frame onset. A frozen capture fails (it proves nothing), and every check runs its control: the same frames with an 8 Hz full-screen strobe laid over them must fail. `tools/lib/flash.mjs` is the analyser for a games repository's own sweep (`flashGate`, `analyseFrames`, `readFrameDump`, `withStrobe`); it also reads a directory of PNG frames. The `flash-check` gate holds it to synthetic runs with known answers (a moving high-contrast picture, a swell and fade, a 2 Hz pulse and random sparkles pass; a full-screen strobe, a red strobe, dots switching together, a small light flickering at 8.6 Hz, a hard onset and a frozen run each fail on their measure) and checks fx_explosion's blasts, which pass.
- **`CW_FRAME_DUMP`** (native, with `CW_FRAMES`): every frame from `CW_FRAME_DUMP_FROM` on, box-filtered down by `CW_FRAME_DUMP_SCALE` (default 8) in linear light and appended raw to one file, on GL and WebGPU. It is how the flash check sees every frame of a run.
- **The accessibility guide has a section on flashes**: the thresholds, and how to make a flash that passes (rise over a few frames and fade over many, rate-cap anything that retriggers, blink slowly and softly, no regular flicker on lights). The testing guide documents the check.

## v0.38.5 (2026-11-08)

### Fixed
- **The terrain's second layer is not read where it cannot show.** Where two layers blend, the height blend gives the second layer exactly nothing wherever the first layer's weighted height stands out over the second's share by more than the blend's sharpness, since a layer's height is at most 1. The second layer's albedo (three to six texture reads, more on a steep face) was still read there to learn its height. That bound is now tested first, and the second layer is read only where it could get a share. WebGPU frames are the same to the bit as before (terrain_demo, open_world, Ember Throne at three places, jetski, skyfighter, tuxracer). The skip itself is exact on GL too: against a build with the same shader that never skips, every GL and WebGPU frame checked matches to the bit.
- **The terrain's side projections read the normal map with gradients taken before any branch.** The triplanar weights read the terrain's normal map inside branches that differ pixel to pixel, with the derivatives the hardware takes across a pixel's neighbours; GLSL leaves those undefined there (WGSL's uniformity rule forbids them, and r187 programs turn its check off), so a driver may return anything at the edges of such a branch. They now read it with explicit gradients (`textureGrad`, `textureSampleGrad`) of the same coordinates, taken before the branches. WebGPU frames are unchanged; GL frames move where the old reads were undefined: none in open_world, tuxracer and Ember Throne's wood, 24 to 164 pixels by one or two levels in Ember Throne's spire and skyfighter, 51 pixels (up to 21 levels) in Ember Throne's meadow, 213 (up to 25, along hill silhouettes) in terrain_demo and 1664 (up to 7) in jetski, of a 1080p frame. The terrain guide's Performance section has the attribution of the terrain's cost.

### Measured (Radeon 890M, native, 1080p High, Ember Throne's bench; scene pass GPU time, median of 7 interleaved runs)

| Place | GL before | GL after | WebGPU before | WebGPU after |
|---|---|---|---|---|
| meadow | 3.27 ms | 3.16 ms | 3.51 ms | 3.30 ms |
| wood | 3.22 ms | 3.13 ms | 3.65 ms | 3.44 ms |
| spire | 3.07 ms | 3.00 ms | 3.29 ms | 3.20 ms |

### Moving a game to v0.38.5
- Regenerate the program tables of any app that draws a Terrain3D (`ninja programs`, or `tools/programs.mjs --table`): the terrain states' shaders changed.

## v0.38.4 (2026-11-08)

### Fixed
- **A dev build counts from the nearest semver tag.** `tools/lib/app-version.mjs` took the nearest `v*` tag reachable from HEAD; when that tag was not semver (`v1.4`, `v1.5.02`) it gave up and a dev cart said `0.0.0-dev.g<commit>`. It now passes over such tags (`git describe --exclude` each one) and counts from the nearest `v<semver>` tag, as wasmcart v0.39.1 does. `tests/app-version.mjs` puts two such tags nearer than `v1.2.3` (the old code fails it).

## v0.38.3 (2026-11-07)

### Fixed
- **Terrain3D obeys `visible`**: the terrain and its scatter are drawn, and cast shadows, only while the node and every Node3D above it are visible. Its meshes now sit in one group the pass shows or hides; before, they were added straight to the scene root and a hidden node drew anyway. A hidden terrain is not selected or posed either (no CPU time per frame), and it still collides. `terrain-coverage` checks a hidden terrain, a hidden parent and a terrain shown again (v0.38.0 fails the first two).
- **A Terrain3D owns its terrain's origin**, and now says so: the node set the origin every tick, so `cw_terrain_set_origin` on a node's terrain was silently undone. It is still undone (move the node instead), with a warning naming the node, and the header and the terrain guide state the rule. `unit-terrain` checks both directions.
- **The terrain's second layer reads less**: where two layers blend, the second layer's top-down normal is read only where the height blend gives it a share (none where one layer's height stands out by more than the blend's sharpness). WebGPU frames are the same to the bit; GL frames move by one to eleven levels at a few scattered pixels: 15 to 220 of a 1080p frame in the terrain samples and example games checked (the GL compiler rounds the reordered code differently).
- **Cascaded sun shadows read only what they use**: the shadow lookup and filtering are skipped where no cascade weighs in (past the last cascade's far edge), and the fade partner's filter runs only across the band where it fades in. Before, every lit pixel ran both cascades' filters (ten compare samples) and threw away what the weights zeroed. Frames are the same to the bit on GL and WebGPU (every sample and example game with sun cascades checked). In a meadow view at 1080p High the scene pass went from 3.68 to 3.61 ms on GL and from 3.67 to 3.59 ms on WebGPU (the whole sun shadow, maps and lookups, is about 0.4 ms of that pass there).

### Measured (Radeon 890M, native, 1080p High; a ground that blends two layers across the view; scene pass GPU time)

| Case | GL | WebGPU |
|---|---|---|
| whole scene pass, v0.38.0 | 3.96 ms | 4.86 ms |
| whole scene pass, v0.38.3 | 3.79 ms | 4.52 ms |
| the second layer alone, v0.38.0 | 1.0 ms | 2.1 ms |
| the second layer alone, anisotropic filtering forced off in the driver | 0.2 ms | 0.3 ms |

The WebGPU excess is the driver's: the generated shaders have the same structure on both backends and compile to code of the same size, and the cost is in 8x anisotropic fetches from a different layer of the layer array (the terrain guide's Performance section has the details).

## v0.38.2 (2026-11-07)

### Fixed
- **The grounding gate judges each caster where it stands.** `tests/quality-grounding.mjs` took every caster's base as the lowest point under the middle of its box, and judged whatever shadow fell there. For two kinds of caster nothing of it stands there: a caster whose box stands around the camera (a ring of walls, a floor; the camera is above its footprint), and a long one (a wall, a fence, a row of stands: a footprint over 6 times as long as it is wide and as it is tall). A night arena's walls failed frames because a floodlight High casts shaded the middle of the floor. The `shadow_contacts` request now marks the first `around` (the gate leaves it out: it has no single base) and the second `along` (its base is the point of its base line nearest the camera), and keeps the old point as `cx`, `cy`. `--centre` judges every caster the old way.

### Added
- `tools/lib/grounding.mjs`: the gate's judge, on its own so it can be checked without a GPU. Gate `quality-grounding-judge`: the judge on made-up frames; controls: the old rule fails a frame wrongly over a ring of walls around the camera and a long wall, no shadows fails, and a wide caster that is neither is still judged at its middle.

### Moving a game to v0.38.2
- Nothing to change. A games repository that worked around wide casters in its own grounding check (a size cap on the bases it counts) can drop the workaround.

## v0.38.1 (2026-11-07)

### Fixed
- **A cart's manifest carries its game's real version.** Every cart was packed with `"version": "0.1.0"` whatever its release. `cw_add_app` now works the version out on every build, from the game's git checkout: at a clean `v1.4.2` tag it is `1.4.2`, so a tag build is the release by construction; anywhere else it is the last tag plus `-dev.g<commit>` (`1.4.2-dev.g1a2b3c4`, `0.0.0-dev.g<commit>` before the first tag), so a dev cart is never taken for a release; outside git it is `project.cwproj`'s `version`, else `0.1.0`. When the version moves (a new tag, a commit) the next build packs the cart again with it, without relinking (`tools/cart-version.mjs`). The engine's own sample and test carts follow the same rule. See docs/shipping.md, "The version".

### Added
- `cw_add_app(... VERSION <semver>)` for one app, and `-DCW_APP_VERSION=<semver>` for every app of a build, to set the version by hand. Both must be semver; anything else stops the configure.
- `tests/app-version.mjs`: the semver rule (cmake and JavaScript agree), the git rule in a scratch repository, the repack when the version moves, and a built cart's manifest, with controls that must fail.

### Changed
- `cwexport` takes the same version as the cart build (`--version`, else the preset's `version`, else the git checkout's, else the project's `version`, else `0.1.0`), so an export's package names and its `.wasc` always agree; an explicit version reaches the cart as `CW_APP_VERSION` for that build only. The version must be semver (`1` and `1.2` in `project.cwproj` still mean `1.0.0` and `1.2.0`).

### Moving a game to v0.38.1
- Nothing to change. A `version` key in `project.cwproj` no longer sets a game's version inside a git checkout (the tags do); remove it, or keep it for builds outside git. A CI that builds carts from a shallow clone of a branch has no tags, so those carts say `0.0.0-dev.g<commit>`; a tag push checks its tag out and gets the release version.

## v0.38.0 (2026-11-07)

### Added
- **Sprite instances** (`cw_r2d_instances`, `cw_sprite_instance`, `cw_r2d_instance_buffer_*`): many sprites of one texture in one instanced draw, 24 bytes an instance (where, turn, scale, colour, a frame of up to 32 source rects, flips) built into quads on the GPU; per frame (copied at the call, one upload a pass) or kept in a buffer written once and drawn every frame for nothing on the CPU. They blend, take intensity, emission, flash and wind sway and are lit in lit layers. 200,000 moving sprites: 3.3 / 5.7 ms of CPU a frame as sprites, 0.36 / 0.99 ms as per-frame instances, under 0.01 / 0.07 ms from a kept buffer (GL / WebGPU, 890M, 1080p); the GPU time is the pixels', as before.
- **Lookup tables in the 2D post chain** (`cw_r2d_post.lut`, `lut_amount`, `cw_r2d_lut_load`, `cw_r2d_lut_from_strip`, `cw_r2d_lut_pixels`): a 3D colour table applied to the finished display colour, authored as a strip image (grade a screenshot holding the identity strip in any image editor, cut the strip back out); presets `cw_r2d_lut_preset`: warm, cool, teal and orange, black and white, sepia, bleach bypass, moonlight.
- **Light textures** (`cw_light2d.texture`, `texture_src`; Light2D `texture`): a point or spot light's colour times an image laid over its radius square and turned by its angle (window panes, a lantern's cage, stained glass).
- **Sharp scaling of a virtual canvas** (`cw_r2d_pass_desc.scale_filter`): `SHARP` draws each canvas pixel as a crisp block of its true width and blends only the window pixel on a block's edge, so pixel art at a scale that is not whole neither shimmers nor blurs; `LINEAR` smooths.
- `CW_R2D_FEATURES` 3. `CW_R2D_TIMERS` parts `cull` and `gi_source`. Stat `instances`. `r2d_stress` cases `inst200k`, `instkept200k` and `sidescroll` (a side-scrolling HDR screen: sky, four fogged parallax layers, a lit back wall, about 800 normal-mapped tiles, 7 soft-shadowed lights, the chain, global illumination). `r2d_hdr` modes `lut`, `lutid`, `cookie`, `front`, `frontnodistort`; `r2d_camera` mode `sharp`.

### Changed
- **Covered pixels are not shaded** in the offscreen canvases (the HDR canvas, a lit run's buffers): each submission gets a depth from its place in the sorted order, a group of layers first draws its fully opaque texels nearest first into a depth buffer (colour off), then draws as always testing it, so a pixel behind an opaque one is never shaded. The picture is the same to the bit. Groups end where something reads what was drawn (screen reads, distortion, the end of a lit run, the HUD layer). `CW_R2D_CULL=0` (native) turns it off.
- **A distortion layer bends only what is under it**: a layer above it (under the HUD) draws over the bent picture straight (one extra full-screen pass, only then). Before, every layer under the HUD bent.
- **Global illumination takes fewer passes**: last frame's bounce is part of the source pass, the flood starts from the source (no seed pass), and the composite adds the irradiance (no full-size apply pass).
- **Low and Very Low scale the 2D lights and HDR**: the lights shade a light buffer half (Low) or a third (Very Low) of the canvas each way, upsampled by an edge-aware composite (normals and occluder edges keep their place); the HDR canvas is R11G11B10 float where the host renders it, the pass clears opaque and no layer reads the screen; GPU particles draw the effects detail's share of each emitter (0.25 Very Low, 0.4 Low, 0.7 Medium); global illumination's field never exceeds the pass's own `resolution` below High (half of it on Low). High and Ultra draw as before.

### Measured (Radeon 890M, native, GL / WebGPU; the before and after runs interleaved in one suite)

| Case | v0.37.0 | v0.38.0 |
|---|---|---|
| explorer_bench, 1080p High, whole 2D frame to GPU completion | 4.5 / 5.1 ms | 3.1 / 3.3 ms |
| the same, its global illumination (GPU) | 1.6 / 2.1 ms | 0.29 / 0.36 ms |
| explorer_bench, 4K High | 15.0 / 17.6 ms | 11.1 / 12.1 ms |
| explorer_bench, 1080p Low | 4.3 / 4.9 ms | 2.2 / 2.4 ms |
| explorer_bench, 1080p Very Low | 2.1 / 2.2 ms | 1.6 / 1.7 ms |
| sidescroll (r2d_stress), 1080p High, layer drawing with culling | 0.62 / 0.60 ms | 0.48 / 0.46 ms (pre-pass included) |
| 64 shadowed lights (shadow64), the lights pass on Low | 2.0 / 1.6 ms | 0.58 / 0.47 ms |
| the same on Very Low | 2.0 / 1.5 ms | 0.34 / 0.26 ms |
| 200k sprites, CPU | 3.3 / 5.7 ms | instances 0.36 / 0.99 ms, kept 0.003 / 0.07 ms |

The global illumination source pass was the cost at an eighth of the canvas: each field pixel read 16 filtered taps of four full-size buffers in a row, with too few pixels in flight to hide the waits. It now runs in two steps (half the canvas, then the field). Depth culling helps scenes with opaque art over other layers (sidescroll's wall over its parallax layers); explorer's walls fade and its parallax is translucent, so it has no opaque art to cull with and takes no pre-pass. Every other 2D sample draws the same pixels as v0.37.0 (r2d_hdr within 2 levels on 3 % of its pixels, from global illumination's arithmetic now in 32-bit floats).

### Moving a game to v0.38.0
- Nothing to change in code. A layer drawn above a distortion layer (and under the HUD) now stays straight; a game that relied on it bending moves that layer under the distortion layer. `CW_R2D_FEATURES >= 3` gates the new calls for code that builds against older SDKs too.

### Tests
- `r2d-round2` (GPU, GL and WebGPU): culling changes no pixel (r2d_hdr, sidescroll), control: culling without its half step must lose opaque texels; the identity table keeps the picture within 2 levels, control: the teal and orange table must change it; light textures change the lit picture; a lattice above a distortion layer stays straight while the picture under it bends, control: the old bend-everything-at-the-end must bend the lattice; 200k instances draw the sprites' picture, control: the still kept buffer must differ; Very Low and Low near High but not equal; GL against WebGPU for every frame.
- `r2d-hdr`: a lookup table control. `r2d-perf`: the instance and sidescroll cases, instances one draw.

## v0.37.0 (2026-11-07)

### Added
- **HDR 2D and a post chain** (`cw_r2d_pass_desc.post`, `cw_r2d_post`): the layers under `hud_layer` draw into an RGBA16F canvas, then bloom (a soft-knee threshold, up to 8 halvings, a 13-tap filtered downsample and a tent upsample), exposure, a tone curve (`SOFT` by default: everything under its knee exactly as drawn), a grade (contrast, saturation, lift, gamma, gain, tint), a vignette and a dither below one 8-bit level. Layers from `hud_layer` up draw after it. A NULL `post` draws exactly as before.
- **Intensity and emission**: `cw_r2d_set_intensity` (colour x 1..16, so glowing things pass 1 and bloom) and `cw_r2d_set_emissive` (the share of the colour lit layers leave unlit).
- **Material maps** (`cw_texture_set_material_map`, `cw_texture_load_material_map`): emission, specular and gloss per texel; the lights add a glint on specular texels.
- **Lights**: spot cones (`cone`, `angle`, `cone_soft`), directional lights (a sun or moon over the whole layer), volumetric scatter (shafts between occluders, a glow round a lamp), soft shadows (`softness`), and `cw_r2d_layer_desc.occluder_depth` (light reaches only that deep into occluders).
- **Global illumination** (`cw_r2d_pass_desc.gi`, `cw_r2d_gi`): radiance cascades over a distance field of the occluders and the glowing pixels; glowing things light the world round them, light bounces off occluders frame after frame, occluders shadow all of it. Off on Very Low; the field at 1/8, 1/4, 1/4, 1/2 of the canvas from Low to Ultra.
- **Screen reads and distortion**: `cw_r2d_layer_desc.screen_read` with `cw_r2d_screen_texture()`; distortion layers (`cw_r2d_layer_desc.distortion`) bend the picture by their draws' red and green, with `cw_r2d_noise_texture()` for heat haze and ripples and `cw_r2d_shockwave`.
- **2D water**: `cw_water2d` (a spring surface, splashes, deterministic on the CPU) and `cw_r2d_water` (the world refracted through the body and mirrored on it from the screen texture, a depth tint, caustics from `cw_r2d_caustics_texture()`, a lit surface line).
- **Wind**: `cw_r2d_pass_desc.wind` and `cw_r2d_set_sway`: sprites' top edges sway in the vertex stage (grass, reeds, banners) at no CPU cost.
- **GPU particles** (`cw_r2d_particles`): stateless emitters, one instanced draw each, every particle a closed-form function of the time (spawn box, spread, speed, gravity, drag, life, size, colour, spin, wobble); lit in lit layers, additive with intensity for blooming sparks. A million particles cost their pixels and nothing on the CPU.
- **Trails**: `cw_r2d_trail`, a ribbon along a path tapering and fading from head to tail, textured along its length (`uv_repeat`).
- **Occluders from art**: `cw_r2d_set_occluder(true)` makes later sprites, shapes, text and tilemaps in lit layers cast shadows (and block global illumination) wherever their alpha is over half: ground tiles and props need no polygons.
- `CW_R2D_FEATURES` (2) in render2d.h, for code that builds against older SDKs too.
- `CW_R2D_TIMERS=1` (native): the GPU time of each part of `cw_r2d_end` (draw, field, lights, gi, composite, post) as debug fields `r2d_gpu.*`, on GL and WebGPU; `tools/r2d-perf.mjs --timers`.
- **Fog and flash**: `cw_r2d_layer_desc.fog` turns a layer toward a colour (atmospheric depth for parallax layers); `cw_r2d_set_flash` turns sprites and shapes toward their colour (hit flashes, silhouettes).
- **Mipmapped atlas pages** (`cw_texture_desc.mipmaps`): three box-filtered halvings made at load, 8-pixel gutters, so HD art drawn small stays smooth.
- Scene nodes: Light2D `softness`, `cone`, `cone_soft`, `directional`, `volumetric`; Sprite2D `sway`, `emissive`, `intensity`; CanvasSettings `occluder_depth`, `post` (with `exposure`, `bloom`, `bloom_threshold`, `bloom_intensity`, `tone`, `contrast`, `saturation`, `vignette`; screen-space CanvasLayers draw after the chain), `gi` (`gi_intensity`, `gi_bounce`), `wind_strength`, `wind_speed`, `wind_wavelength`, `wind_gusts`.
- Stats: `gpu_calls` (the WebGPU calls the 2D renderer made this frame: in a cart each is an import call) and `gi_cascades`.
- Samples `r2d_hdr`, `r2d_motion`, `r2d_stress`; `tools/r2d-perf.mjs` (the stress cases on GL and WebGPU at any size and preset: CPU ms, frame ms, draws, WebGPU calls).

### Changed
- **The lights of a lit run are tiled**: sorted into 32-pixel screen tiles on the CPU, then one full-screen pass shades each pixel with its tile's lights, reading its normal and material once and writing once (no blending of overlapping light quads). 500 lights: 3 draws and 70 WebGPU calls a frame, from 502 draws and 3058 calls.
- **Shadows come from a distance field of the occluders** instead of stencil volumes rebuilt on the CPU per light per occluder edge: the outlines are filled into a mask, a jump flood makes the field once per lit run, and each lit pixel marches toward its light. 500 shadowed lights over 120 occluders: 1.2 ms of CPU and 231 WebGPU calls, from 4.8 to 8.1 ms and 6061 calls. Shadows can be soft now. The field's size and the march's steps follow the effects detail. An occluder's own pixels stay lit, as before; the other 2D samples draw the same pixels as before, and the r2d_lights sample's shadow edges move by a pixel or two (0.04% of its pixels).
- The lit layers' normal and material buffers are made only when a normal map, a material map or emission is drawn into them.

### Fixed
- Batches merged across canvas layers that draw to different targets, and a lit run merged across layers lost the lights of its later layers.

### Measured (Radeon 890M, 1080p, native, GL / WebGPU; GPU parts from CW_R2D_TIMERS)

| Case | Before | After |
|---|---|---|
| 20k normal-mapped sprites, 500 lights | 502 draws, 3058 WebGPU calls | 3 draws, 70 calls; lights 1.6 / 1.4 ms |
| the same, 500 shadowed lights, 120 occluders | CPU 4.8 / 8.1 ms, 1002 draws, 6061 calls, hard shadows | CPU 1.2 / 1.3 ms, 13 draws, 231 calls; field 0.5 ms, lights 3.6 / 3.0 ms, soft shadows |
| 16 shadowed lights + global illumination | (no GI) | field 0.5, lights 1.0 / 0.8, GI 0.8 / 1.0 ms, 34 draws |
| post chain, 6 bloom levels | (none) | 0.6 ms (0.16 without bloom, as on Very Low) |
| a million GPU particles | (none) | 9.3 / 10.9 ms, 1 draw, 0.05 ms CPU; 100k: 0.7 / 0.8 ms |

Shadowed lights cost more GPU time than the old hard stencil shadows (the field and a march per light per pixel: 64 large shadowed lights 3.3 / 2.6 ms) and far less CPU and far fewer calls; the field halves on Very Low and Low (0.16 ms).

### Tests
- `r2d-hdr` and `r2d-motion`: GL against WebGPU, with controls that leave out the chain, bloom, global illumination, shadows, distortion, the pool, the penumbra, the wind, the trails and the mipmaps, each of which must change the frame.
- `r2d-perf` (local): every stress case within its WebGPU call budget, the lit cases within their few draws; control: budgets of one call fail.

## v0.36.1 (2026-11-07)

### Fixed
- WebGPU pass timing sees the GPU work three.c submits on command buffers of its own: a ReflectionProbe3D's or a ProceduralSky's capture (PMREM) and mip chains. three.c v0.187.5 tells the engine of each such command encoder, and the engine writes the pass's timestamps inside it. Before, that work was untimed on WebGPU, so a scene that captures a probe every few frames read far cheaper on WebGPU than on GL (the chromite game's High read 3.7 ms on WebGPU against 7.1 ms on GL).
- WebGPU pass timing reads back through two buffers, so every frame is timed. With one, the frame after each read back went untimed, and work that runs every other frame could fall only on untimed frames.
- A pass that ran in a frame and wrote no timestamp (a probe or sky pass between its captures) reads 0 for that frame on WebGPU, instead of holding the last frame it drew.

### Changed
- three.c v0.187.5 (its encoder hook, `t3_renderer_set_encoder_hook`).
- `tools/quality-range.mjs` takes a frame's cost as the passes' 16-frame averages summed. The pipeline's own total is the last frame's, which a capture or a changing sky every few frames made jump by whether the last frame had one.

### Moving a game to v0.36.1
- Nothing to change in code. On WebGPU a game with a reflection probe or a changing sky now reads its real GPU time: re-measure its quality range.

## v0.36.0 (2026-11-06)

### Changed
- **Very Low and Low draw the HDR scene in R11G11B10 float** where the device renders and blends it (GL: an R11F_G11F_B10F framebuffer that is complete; WebGPU: the rg11b10ufloat-renderable feature, which the native backend now asks for and a cart gets when its host's device has it). Half the bytes of RGBA16F a pixel, no alpha (nothing those presets draw after the scene reads it), less precision in the darks. On the 890M at 1080p it took the jetski game's scene pass from 1.46 to 1.05 ms and the arena shooter's from 3.73 to 2.84 ms at Very Low (GL). `CW_TEST_SMALL_HDR=0` (native) keeps RGBA16F.
- **Low runs the height fog and FXAA inside the tone mapping pass**, as Very Low did, with bloom's composite in the same pass (the glow is gathered from the scene before the fog, the composite adds it after). Bloom's first level on Low is made from four bilinear reads (a 4 x 4 texel footprint) instead of thirteen.
- The fused FXAA (Very Low and Low) averages its edge reads in a compressed space (each over one plus its exposed brightness, undone after the average) and tone maps once, instead of tone mapping four reads at an edge.
- **Low draws no volumetric fog and no distortion buffer.** A HeightFog with `volumetric` on draws as plain height fog on Low and Very Low (before, Very Low drew no fog at all for it), so the scene keeps its fog without the froxel grid's cost.
- ProceduralSky re-renders its cube and environment at most every 8 frames on Very Low, 4 on Low and 2 on Medium while its parameters keep changing (a sun or haze easing a little each frame); High and Ultra as before. A changing sky cost a racing game about 3 ms of GL time a frame at every preset.
- Docs: quality.h and the rendering guide's quality tables (HDR scene, sky re-render, fog, distortion, bloom), the Very Low and Low post section.

### Measured (GPU time on the Radeon 890M at 1080p, as a share of High)

| Game | Very Low / High, before -> after | Low / High, before -> after |
|---|---|---|
| Pirates | 0.22 / 0.27 -> 0.22 / 0.21 | 0.39 / 0.47 -> 0.38 / 0.34 |
| Jetski | 0.26 / 0.21 -> 0.18 / 0.24 | 0.42 / 0.51 -> 0.35 / 0.42 |
| Arena FPS (with its own depth prepass on Low and Very Low) | 0.48 / 0.42 -> 0.23 / 0.24 | 0.62 / 0.59 -> 0.31 / 0.32 |

(GL / WebGPU, before on v0.34.3. The example repositories carry every game. The engine samples in tests/quality-range-engine.json measured Very Low 0.20 to 0.64 and Low 0.31 to 0.89 of High, bound by terrain and open-ground pixels a preset does not cut; their shares are tightened to that.)

### Tests
- `quality-verylow-post` runs Low as well as Very Low (the fused fog and FXAA against the separate passes, FXAA at work), with a third control on Low: `CW_TEST_VERYLOW_POST=bloom` leaves the glow out of the fused pass and must break the bound.
- `quality-range`: the engine list's shares of High tightened to the new measurements. `tools/quality-range.mjs` takes a scene's `gpus` (the backends to measure it on), for a scene whose cost a backend's timers cannot see (a 2D game's app pass is untimed on WebGPU).

### Moving a game to v0.36.0
- Nothing to change in code. A game's Low looks closer to Very Low's post (no volumetric fog grid, no distortion), and a game whose fog is volumetric now has height fog on Very Low. A game that keeps its own ProceduralSky parameters easing every frame re-renders the sky less often below High. Re-measure the game's quality range: Low and Very Low cost less, so its shares of High can be tightened.

## v0.35.0 (2026-11-06)

### Added
- `cw_shell_hud_shown()` (cartwheel/shell.h): true only in play, false under the pause menu, the settings opened from it, the join screen opened during play, and on the title and loading screens. The shell draws its menus over the game's frame and dims it only lightly, so a HUD left on screen sits under the menu's lines, and at 150% and 200% text they overlap. A game draws its HUD only when this is true; the world and the views stay. Debug field `shell.hud`. The game shell guide shows it in the calls a game makes, and the shell_join sample draws a HUD line with it.

### Fixed
- The text scale cap (`CW_TEXT_SCALE_CAP`, 8% of the canvas height) is measured in canvas pixels, after the 2D transform and the layer camera's zoom. A game that draws on its own stage (a fixed-size virtual canvas scaled to the window with cw_r2d_set_transform) had the cap applied in the stage's units: on a 1080-unit stage in a 720-line window, text that asked for 6% of the canvas did not grow at all at 200%. It now grows to the cap like text drawn unscaled.
- The editor's text is at least 13 px on its 720-line window (the 18 px at 1080 lines floor): the inspector, scene tree, file system, import, preview and viewport panels drew captions, badges and buttons at 10 to 12 px, and the 2D view's ruler numbers and the curve editor's range label 10 px (the 2D rulers are 20 px deep for them, were 18). The interface font size setting goes down to 13 (was 10).

### Changed
- The gate option `textFloor` is on again by default for a game's editor builds (`<game>_editor_*`), as for the game: v0.34.1 turned it off while the inspector's text was under the floor.

### Tests
- `text-floor`: the text_size sample draws a banner on a 1920 x 1080 stage scaled to its 720-line window; at 200% it reaches the cap (sample.stage_share 0.08), where the cap in stage units left it at 0.06.
- New gate `shell-hud-pause`: the shell_join sample's HUD line is gone under the pause menu (`shell.hud` 0). Its control never pauses and keeps it.
- The editor gates (editor-view3d, editor-view2d, editor-gizmo, editor-pointer, editor-pointer-keys) run with the text floor on.

### Moving a game to v0.35.0
- A game on the shell: draw the HUD only when `cw_shell_hud_shown()` is true (where it drew it on `CW_SHELL_PLAY || CW_SHELL_PAUSE`). Nothing else changes.

## v0.34.3 (2026-11-06)

### Fixed
- WebGPU at Very Low under the water: the tonemap pass with the vignette, the grade or FXAA fused in and bloom off left its bloom texture binding holding whatever an earlier pass had bound there, the underwater view's depth, which does not fit that binding: each such frame logged a WebGPU error (a racing game's flooded track logged hundreds). The pass now binds an empty texture there when bloom is off.
- The graphics page (cartwheel/quality_menu.h) lays its two columns out from their measured widths: at 200% text in a wide font the Resolution row (`100%  1920x1080`) ran off the right edge. The pair is centred on the canvas and its text is drawn smaller only when even that does not fit. The debug field `quality_menu.overflow` says how far a row runs past an edge (0 when it fits).

### Tests
- New gate `post-verylow-underwater`: water_shore on WebGPU at Very Low, the camera under the water and the vignette on, with 0 WebGPU errors. Its control, `CW_TEST_BLOOM_UNIT=stale`, leaves the unit as it was and must log errors.
- New gate `quality-menu-wide`: the shell_join sample's graphics page at 200% in the monospaced font (`SHELL_JOIN_FONT=mono`) keeps every row on the canvas. Its control, `CW_TEST_QUALITY_MENU=centre`, splits the columns at the centre as before and runs past the edge.

## v0.34.2 (2026-11-06)

### Changed
- **Movement prompts draw the d-pad when the d-pad and a stick are both bound.** A pair or four directions whose actions are all on the d-pad draw the d-pad glyph with those arms solid, whether or not a stick is bound too and whatever the player last steered with: `{move_left|move_right}` lights left and right, `{move_up|move_down}` up and down, the four directions every arm. One movement action alone on both, such as `{lean_fwd}`, lights its one arm. Actions on a stick and not the d-pad (right-stick aiming, looking round) draw the stick as before. The old choice (the stick, unless the pad had only ever been used through its d-pad) is gone, and with it the input module's per-pad record of which was used.
- The prompts sample adds a line with a d-pad pair and a right-stick pair, and its stick ladder uses actions on the stick alone. docs/images/prompts.png is from the new sample.
- Docs: the input guide's Movement rule and prompt.h.

### Tests
- `unit-prompt` checks the d-pad for pairs, four directions and one direction bound to both (after the stick, the d-pad and the stick again were used), the stick for stick-only actions, and a face button first staying the face button.
- New gate `prompts-dpad`: the sample's glyph codes for a pad player, d-pad for the pairs bound to both, the right stick for look. Its control, `CW_TEST_PROMPT_BREAK=stick_first`, draws the stick when both are bound and fails. `prompts-glyphs` has the new codes.

### Moving a game to v0.34.2
- Nothing to change in code. A game that hand-draws a stick beside movement bound to the d-pad too should use the prompt markup instead, and a game whose prompt checks compare glyph codes or pictures gets the d-pad codes (5<<16 | arms) where it had the stick (4<<16 | arms<<4).

## v0.34.1 (2026-11-05)

### Fixed
- The gate option `textFloor` is no longer on by default for a game's editor builds (`<game>_editor_*`: the editor's inspector is a tool, not the game's text). CI's editor-pointer, editor-pointer-keys and editor-view2d gates failed on it in v0.34.0.

## v0.34.0 (2026-11-05)

### Added
- **One text scale for all 2D text.** `cw_text_scale_set` multiplies every cw_r2d_text, cw_font_measure, cw_font_advance and cw_font_caret_x call, the button prompts (cw_prompt_text, its size call and the glyphs) and every UI theme font: `cw_ui_set_text_scale` is now the same scale. Measuring scales as drawing does, so a layout made from cw_font_measure grows with no code. The steps a player picks are 100%, 125%, 150% and 200% (`cw_text_scale_cycle`, `_cycle_back`, `_label`). Text the scale would take past 8% of the canvas height (`CW_TEXT_SCALE_CAP`) stops there, a bitmap font scales by whole multiples of its pixel size, and text drawn into a render target is drawn as asked. `cw_text_drawn_size` answers the size a given size draws at now.
- **The size floor.** `CW_TEXT_FLOOR_BODY` (26 px at 1080 lines, 2.4% of the canvas height: HUD values, menus, hints, captions) and `CW_TEXT_FLOOR_MIN` (18 px at 1080 lines, 1.7%: the smallest text anywhere). A new `cw_text_style` field `fixed_size` marks art text (a title logo drawn as text, a word on a sign): drawn as asked, never scaled, not checked.
- **The check.** Every frame the engine records the smallest text drawn to the window, as a share of the canvas height (debug fields `text.min_share`, `text.min_where`, `text.run_min_share`, `text.run_min_where`, `text.scale`, `text.backdrop`). The debug request `text` lists every size the frame drew (with the caller's file and line in a debug build of the game); `text scale <k>` and `text backdrop <off|outline|panel>` set the settings. Render-only.
- **Gate option `textFloor`**, on by default for games (a games repository's apps, this repository's `games/`): a run that drew text under the smallest floor fails, naming the string. **`tools/check-text.mjs`** walks a game's screens at any text scale and host frame size and holds body text to the body floor, with a `secondary` list for the few smaller labels; `--shots` keeps frames for a contact sheet. `run-cart.mjs --end-cmds` runs debug requests after the last frame. check-text.mjs ships in the desktop SDKs (beside run-cart.mjs).
- **Text background**, the player's contrast setting for text over a 3D scene: Off, Outline or Panel (`cw_text_backdrop_set`, `_cycle`, `_label`). The engine adds a dark outline or a dark rounded panel to text whose style has neither an outline nor a shadow; `cw_text_style.own_backdrop` marks text on the game's own panel.
- **The game shell's Settings has Text size and Text background rows**, saved in the shell's save (a byte that was reserved: older saves load with the defaults). Games with their own menus keep `cw_text_scale_saved()` in their save and call `cw_text_scale_restore` at init.
- Sample `text_size` (a HUD laid out from measured text, an art title, prompts and a wrapped message), gate `text-floor` (check-text and the gate check pass the sample at 100% and 200% and fail its control, a line 12 px tall at 1080 lines; the HUD block measures twice as tall at 200%) and gate `text-size-scale` (200% with the panel background on every host). `unit-shell` checks the settings' steps and their save.

### Changed
- The game shell lays its screens out from the size its text draws at: at 200% nothing overlaps, a menu that no longer fits scrolls with its selection (a mark above or below says there is more), a hint line too wide for the canvas breaks into lines, and the controls list takes the menu's place when there is no room beside it. The settings rows are a little smaller (4.25% of the canvas height) to make room for the two new rows. The graphics page (cartwheel/quality_menu.h) scrolls the same way.
- Captions (CaptionPanel) are never smaller than the body floor (a little over it) times the player's text scale.
- The button prompts' minimum size is now given as a share of the canvas height (1.5%, 16 px at 1080 lines); a prompt line should have the body text size.
- The editor templates and the first 2D and first 3D tutorials size their hint line at 3% of the canvas height and place it by its measured height.
- Docs: localization and accessibility "Text size" (the floor, the scale, the background, the check), 2D rendering, the game shell, testing (the gate option and check-text), CONVENTIONS (the two numbers).

### Moving a game to v0.34.0
- **Gates now check text size.** Every gate of a games repository runs with `textFloor` on: a run that drew any text under 18 px at 1080 lines (1.7% of the canvas height) fails, naming the string. Make the text larger (body text 26 px at 1080 lines, 2.4%, or more), mark text that is art and not reading `.fixed_size = true` in its style, or (rarely) set `"textFloor": false` on one gate with a note why.
- **Write `tests/<game>-text.json`** (the screens: title, every menu, play, pause, results) and run `CW_PROJECT_ROOT=$PWD node <host sdk>/tools/check-text.mjs tests/<game>-text.json --scales 1,2` (with the GPU suite lock, or `CW_TEST_GPU=software`): body text must reach the body floor; the few smaller labels go in its `secondary` list.
- **Lay out for 200%.** Text, measuring and prompts now grow with the player's Text size. Place lines by measured height (`cw_font_measure`, the metrics `cw_r2d_text` returns, `cw_prompt_text_size`), size panels from measured widths, and where code spaces lines by a size, use `cw_text_drawn_size(font, size)`. Check every HUD, menu and results screen at 200% (`--start-cmds "text scale 2"`).
- **Games with their own settings** add Text size (`cw_text_scale_cycle` / `_cycle_back` / `_label`) and Text background (`cw_text_backdrop_cycle` / `_label`) rows, keep `cw_text_scale_saved()` (one byte) in their save and call `cw_text_scale_restore` at init. Shell games get both rows with no code.
- Text drawn on the game's own panel sets `.own_backdrop = true`, so the Text background setting does not add a second one.
- A game that called `cw_ui_set_text_scale` for its own reasons now scales its HUD text too (it is the one scale).
- The shell's settings page has two more rows (Text size, Text background before Controls): an input script that walked to Controls or Back by count needs two more downs.

## v0.33.1 (2026-11-05)

### Fixed
- Very Low in split screen: the shared post chain no longer takes the height fog into its tonemap pass (it has no one camera or depth for it, and crashed). The fog stays its own pass in each view there. Gate `quality-verylow-post` now runs fog_shafts_split too.

## v0.33.0 (2026-11-05)

### Added
- **The plain lighting model on Very Low.** On effects detail Very Low every MeshStandardMaterial and MeshPhysicalMaterial the lighting system marks carries a new shading part, `plain` (`cw_quality_scale("shading")` is 0 there, 1 on every other preset): Lambert diffuse and a Blinn-Phong highlight sized by the roughness; the environment and the probes light it with their diffuse light only (no reflection is sampled; the specular colour takes that light through an analytic estimate, so metals keep their tint); no clearcoat, sheen, iridescence or anisotropy. Colour, maps, normal map, emission, ambient occlusion and light maps are unchanged, and a material with transmission keeps the full model. Under it the light probe grid reads its first two SH bands (6 reads, not 14).
- **Very Low post in one pass.** On Very Low the height fog and FXAA run inside the tone mapping pass: the fog blended over the HDR value as it is read, and FXAA 3.11's console variant (four diagonal reads and the centre, two or four along an edge, no search), its edge test on a brightness estimated from the HDR value and its blend of tone-mapped reads. Two full-frame passes fewer.
- Gate `quality-verylow-post`: on Very Low the fog and FXAA are reported fused, the frame is the separate passes' but for FXAA's edges, and FXAA visibly smooths. Controls: `CW_TEST_VERYLOW_POST=fog` and `=aa` leave each step out and must fail.

### Changed
- Terrain on Very Low reads each layer once (no stochastic tiling, a third of the reads) and switches to its coarser levels from 0.6 of their distance (they still morph in, no cracks).
- Every sample, game and test program table regenerated with its Very Low states (`x<parts>_plain`, `xterrainmin`): cw_samples 103 to 158 states, terrain_demo 53 to 72, character_skin 18 to 26, gi_room 13 to 17, the editor 7 to 13. **A game's own tables need a survey at Very Low** (`node tools/programs.mjs <app> --presets verylow`, or every preset); a state missing there is a skipped draw on Very Low.
- `tests/quality-range-engine.json`: Very Low's share of High tightened to this release's measurements (fx_explosion 0.55 to 0.35, night_street 0.85 to 0.75, open_world 0.95 to 0.6, terrain_demo 0.97 to 0.6).

### Measured
GPU ms a frame on the Radeon 890M at 1920 x 1080 (GL / WebGPU, the pipeline's timers), Very Low in v0.32.0 against now, High unchanged:

| | Very Low before | Very Low now | High |
|---|---|---|---|
| Pirates (more-cartwheel-examples) | 1.51 / 1.51 | 1.37 / 1.44 | 5.52 / 6.16 |
| Jetski | 2.40 / 2.42 | 1.56 / 1.64 | 7.52 / 6.42 |
| Arena FPS | 4.81 / 4.92 | 3.81 / 3.80 | 9.81 / 9.50 |
| Sky Fighter | 3.26 / 3.01 | 2.21 / 2.03 | 6.84 / 5.31 |
| the co-op platformer | 1.99 / 2.03 | 1.56 / 1.51 | 4.20 / 4.39 |
| the fighter | 3.82 / 3.47 | 3.08 / 2.82 | 5.91 / 5.24 |
| open_world | 2.35 / 3.08 | 1.35 / 1.44 | 2.71 / 3.28 |
| terrain_demo | 2.42 / 3.41 | 1.50 / 1.64 | 2.95 / 4.06 |

Pirates and Jetski draw Very Low at a quarter of High or less. Scenes whose High is already cheap (the brawler, the horde shooter, platformer3d, around 2 ms or less) keep a floor of about a millisecond at 1080p: the scene's pixels at full resolution and one tone mapping pass.

## v0.32.0 (2026-11-05)

### Added
- Cart art: a cart can carry pictures of the game for launchers (an icon, a cover, a background, a logo, the title screen and labelled screenshots) with a description and the author, as wasmcart 0.38.0 defines them. `cw_add_app` takes `ART <dir>`, `DESCRIPTION` and `AUTHOR`, or reads a project's `art`, `description` and `author` keys from `project.cwproj` for the app the project names, and the cart build packs the pictures under `art/` in the `.wasc` with the manifest's `art`, `description` and `author`. A file that is not a PNG or JPEG stops the build; a picture of the wrong shape or size is a warning. docs/shipping.md, "Give the cart its art", says what to make; the templates carry the keys commented out.
- `tests/cart-art.mjs`: the project keys parse as `cw_add_app` reads them, the pack tool packs a fixture with every picture and its label, `samples/hello` carries the fixture's art and a sample without `ART` carries none, with a control (a cover of the wrong shape) that must be reported. CI runs it on the cart shares, and the cart SDK's check packs a cart with art using the SDK's own files.

### Changed
- wasmcart 0.38.0 (from 0.36.2). 0.37.0 gives WebGPU carts a core device where the GPU has one, on every host; 0.38.0 adds the cart art fields and `wasmcart-pack --art`, and hosts ignore manifest fields they do not know.

### Fixed
- The dual-cart check's control (`pipeline_test gl_msaa_on_webgpu`) passed on a core WebGPU device, which multisamples the scene, so the GL call it puts back never ran; it now takes the GL path on any device. `tests/programs-carts.mjs` expected two survey runs, where the survey now runs every graphics preset on both hosts.
- The cart SDK now ships `src/cartArt.js` beside `bin/wasmcart-pack.js`, which imports it from wasmcart 0.38.0 on: without it every cart build from the SDK would stop at the pack.

## v0.31.0 (2026-11-05)

### Added
- A **Very Low** graphics preset below Low (`CW_QUALITY_VERY_LOW`, first in `cw_quality`, so `q <= CW_QUALITY_LOW` reads "Low or cheaper"). It keeps Resolution at 100% and cuts what a lower resolution would not: no ambient occlusion, bloom, volumetric fog, distortion, SSR, depth of field or skin shading; FXAA in place of the scene's MSAA; the new **Minimal** shadows (the sun only, one cascade of 512 to 1024, hard edges, half the shadow distance, small casters culled), so the sun's shadow still grounds characters and props; a quarter of the GPU particles drawn, a fifth of the instancing density, three times the LOD error budget, a quarter of the clustered lights; and water on a grid half of Low's with a cheaper surface program (`waterlow`: one normal map octave, the floor's depth colour and the shore, crest and wake foam, without refraction, the ripples' slope, caustics, the foam's lace or shadows on the water).
- **Shadow caster culling**: Minimal, Low and Medium skip a mesh whose bounding sphere is small on screen (radius over its distance to the camera under 0.02, 0.012 and 0.006) in every shadow map of the frame. The debug fields `shadow.culled` and `shadow.casters` count them.
- `cw_quality_keep_msaa(true)`: a game whose look needs the scene's MSAA keeps it on every anti-aliasing value but Off.
- Named values for every setting (`CW_GFX_SHADOWS_MINIMAL` .. `CW_GFX_SHADOWS_ULTRA`, `CW_GFX_AA_OFF` .. `CW_GFX_AA_FULL`, `CW_GFX_SSAO_*`, `CW_GFX_RES_*`); the debug request `quality set` and scope caps take a value by name (`quality set shadows minimal`, `quality scope push ssao=off`).
- `tools/quality-range.mjs`: each app's GPU time per pass at every preset, natively on GL and WebGPU at 1080p on the test GPU, failing presets that do not order by cost.
- Gates `quality-unit`, `unit-quality`, `quality-sim-same`, `quality-grounding`, `quality-range`, each with a control that must fail.

### Changed
- **Resolution is independent of the presets.** Picking a preset or Auto never changes the player's Resolution, a preset with any resolution shows its own name (High at 75% is "High", not Custom), and the save keeps both. Auto lowers Resolution only in a game that calls `cw_quality_full_resolution(false)`, and then only below Very Low.
- Low and Medium no longer draw the scene's MSAA: the Anti-aliasing setting's values are Off, FXAA, SMAA and Full, and only Full (High, Ultra) keeps the PostProcess's MSAA. Medium now draws SMAA (it drew FXAA). Off and FXAA also draw without TAA and its velocity pass.
- Ultra holds finer levels of detail further (x0.75 the LOD error budget) and stretches the cascades' distance 1.5 times.
- **Auto** walks a ladder of single changes (High; High with shadows Medium; Medium; Medium without ambient occlusion; Low; Low with effects Very Low; Very Low) instead of whole presets, and on a big overshoot (the first second and a half at a rung over 1.6 times the budget) jumps to the rung expected to fit, so a weak device is at its level within a few seconds of play.
- **Source change for games with their own settings**: `cw_quality_lever_add` takes the value each preset picks as a `cw_quality_lever_presets` struct passed by value (`(cw_quality_lever_presets){ .very_low = 0, .low = 0, .medium = 1, .high = 1, .ultra = 1 }`), so a call written for four presets does not build instead of reading a shifted array. A game's own tables indexed by `cw_quality` need a Very Low entry, and an equality test against `CW_QUALITY_LOW` now misses Very Low.
- The save word (`cw_quality_saved`) takes 30 bits: keep four bytes. Every word an older engine wrote still restores the choice it held.
- `CW_GFX_SHADOWS` has a new lowest value, so every numeric shadow value moved up by one: use the names.
- `tools/programs.mjs` surveys every native app at all five presets (`--presets` narrows it), and every cart at each preset; gates (`--gates`) also run at Very Low.
- Every sample's program table regenerated for the new presets.

### Measured
GPU ms a frame on the Radeon 890M at 1920 x 1080 (GL / WebGPU, the pipeline's timers):

| | Low before | High | Very Low now |
|---|---|---|---|
| Pirates (more-cartwheel-examples) | 2.43 / 2.69 | 5.52 / 5.96 | 1.51 / 1.51 |
| Jetski | 3.62 / 4.52 | 7.54 / 6.36 | 2.40 / 2.42 |
| Arena FPS | 6.64 / 6.95 | 9.73 / 9.37 | 4.81 / 4.92 |
| Tux Racer | 2.82 / 2.69 | 4.71 / 3.74 | 2.32 / 2.29 |
| open_world | 2.82 / 3.41 | 2.80 / 3.54 | 2.35 / 3.08 |

Scenes bound by the pixels of their ground (open_world, terrain_demo) gain least: their cost is the terrain's shading, which no preset cuts at full resolution. Pirates' cart, through romdev on GL, takes 1.2 ms of CPU a frame on Very Low against 3.1 ms on High (its simulation 0.26 against 0.69 ms: the water's ripple grid has half the cells from Low down).

## v0.30.1 (2026-11-03)

### Fixed
- The stick prompt read as an eye or a target, not as a stick: a ring round a dot, with the arrows of a left and right pair closing it into an almond, and a press drawn as rings inside rings. A stick is now a thumbstick seen from the front and a little above (a flat socket, a short post, a wide cap whose top shows), with the other stick smaller and dimmer beside it (the left stick has its twin on its right). Arrows sit beside the cap for left and right, above it for up and under the socket for down; a press lowers the cap under an arrow pointing down onto it. The glyph's width is unchanged (1.42 times the size), so layouts do not move. Glyph codes are unchanged.
- The touch stick prompt had the same ring-and-dot look: it is now a knob on a filled base with the arrows inside the base. Its width is unchanged.
- A single-character keycap legend (J, W, 7) was the size of a word's and thin, so at the 16 pixel minimum a J in HUD text read as an I. One character is now drawn larger and heavier, centred on its capital height with a hanging letter (J, Q) lifted so its tail stays inside the keycap. Words ("Space", "Esc", "Left Shift") are unchanged, and so are keycap widths.
- `tools/check-prompts.mjs` missed a face-button letter in lower case in round brackets ("(a) resume", "(b): back"). It now reports one at the start of the text or after a space, a colon or a comma, and passes code and ordinary text such as `f(x)`, `bitcast<i32>(a)`, `item(s)`, `(x)%d`, `[x]` checkboxes and `[b]` tags; the fixtures test both.

### Added
- Sample `prompts`: the debug request `ladder` shows every stick glyph (a pair, four directions, one direction, each stick, a press, the touch stick) and the keycaps at 16, 20, 24, 32 and 48 canvas pixels on dark and light, then in lines of HUD text at 16 and 22.

## v0.30.0 (2026-11-03)

### Added
- Button prompts (`cartwheel/prompt.h`): a game names the action and the engine draws how to do it on the device each player is using right now. `cw_prompt_text(font, "{jump}: hop a gap", player, pos, size, color, align)` draws a diamond of four dots with the south one solid for a pad player, a keycap reading "Space" for a keyboard player and the on-screen button's disc for a touch player; rebind jump to north and the north dot lights on that frame. The markup: `{action}`, a pair `{move_left|move_right}` or four directions drawn as one stick or d-pad glyph, `{pad:west}` for one physical button (designs laid out by position), `{{` and `}}` for braces. It sits inside translated strings, so a translator moves the glyph, and right-to-left lines lay glyphs out in reading order. `cw_prompt_action`, `cw_prompt_actions`, `cw_prompt_binding` draw single glyphs, each with a `_size` call; `cw_prompt_device_of(player)` says which device a player used last (pad, keyboard, mouse or touch), from the frame snapshot, so no game tracks it itself. Player -1 is a screen every seat reads. Glyphs are vector shapes on a dark backing, readable on light and dark backgrounds, with no maker's letters or colours; Start is the word "Start". Minimum size 16 canvas pixels at a pixel scale of 1.
- Rules, each with a test: the first binding on the player's device in binding order (the keyboard and mouse stand in for each other); an action with nothing on the device draws nothing and logs once; a `{name}` that is no action logs once and counts in the debug field `prompt.errors`, which `tests/gate.mjs` now fails any gate on; a pad used only through its d-pad shows the d-pad where the stick would be shown (a pad with no stick); prompts never reach the simulation, recordings or `input.hash`, and a call from `fixed_update` asserts in a debug build and counts in `prompt.errors` in a release build. Tests force the device with `CW_TEST_PROMPT_DEVICE` natively or the debug request `prompt device <player|all> <device|auto>` in a cart.
- `tools/check-prompts.mjs` fails on text that names a controller button by one maker's label or colour (`A:`, `(A)`, `press A`, `A or`, `A B X Y`, `LB`, `RT`, `L1`, `ZR`, `Cross`, `green button`) in C strings, scene files and catalogs; `prompt-ok: <reason>` marks a line that means it. It runs in `tests/all.mjs` over the engine and ships in the SDK, so a game runs `node <sdk>/tools/check-prompts.mjs src`.
- `cwpack --cwtr-check` checks every `{...}` in a catalog is well formed and, with `--po-source`, that a translation keeps the source's placeholders and prompt markup.
- Sample `prompts`; gates `unit-prompt`, `prompts-glyphs`, `prompts-device`, `prompts-device-switch`, `prompts-device-keys`, `prompts-device-env`, `prompts-rebind`, `prompts-text`, each with a control that must fail.
- The docs can show a picture rendered by a sample (`@image`); the input guide's "Showing controls" has one of every glyph.

### Changed
- The game shell draws its hints as button prompts: the join screen's slots and footer, and a line of controls under the title, pause, settings and graphics pages. It has a new action, `ui_start` (Start on a pad, Enter on the keyboard), which the join screen's prompt names; it adds a slot to every shell game's input snapshot, so `input.hash` values change. On a touch screen the hint lines are left out.
- `RemapButton` shows the binding as a glyph beside its name.
- `games/platformer3d`, `games/action2d`, the editor templates, the first 2D and 3D tutorials and the touch example in `input.h` name actions or positions, never a maker's buttons.

## v0.29.1 (2026-11-01)

### Fixed
- Terrain3D: a height-map normal pointing away from the eye caught specular light at a grazing angle and drew bright shards on steep walls. Such normals are now brought back to face the eye. Games pick this up when they regenerate their program tables.
- A paused scene moved: its tick was frozen, but the host's interpolation alpha kept cycling, so Water3D's waves and every node that interpolates between its last two ticks shifted from frame to frame for as long as the pause lasted. A paused tree now draws at its frozen tick. Pausing or resuming moves the picture by no more than one tick. New gate `water-pause`.
- Water3D's refraction bend could cross a shoreline into terrain clipped out of the refraction target and show dark slivers of its clear colour. Over a baked floor map the bend fades out from 3 m of water to 0.5 m, using the smaller of the depth at the rest plane and at the moving surface; a floor probe that hit nothing counts as open water. Water with no floor map is unchanged. The water's program changed, so a project's program tables need regenerating (`node tools/programs.mjs`).
- WebGPU: rendering twice on one embedder's encoder, detaching it between the renders, could overwrite instance and vertex data the first render's commands still had to read, since detaching an encoder does not submit it. three.c now keeps those buffers until the embedder says it submitted. On a game whose refraction draws instanced props this was visible: instance data from a later pass drew them through the water on WebGPU only.

## v0.29.0 (2026-10-31)

### Added
- Terrain3D `side_detile` (0 to 1, off by default): cliffs stop showing the rock layer's repeat as a grid. Each cell of a side projection reads the layer at a larger scale and its own offset, with the original scale as fine grain, joined along the rock's own cracks, and the rock takes colour over tens of metres and strata that follow height. Seven texture reads for two on a steep face where it is on. Terrain programs changed, so a project's program tables need regenerating (`node tools/programs.mjs`).

## v0.28.6 (2026-10-31)

### Fixed
- Water3D: the view from under the water and its caustics ignored the wave mask: in a bay a camera above the held-down swell could be judged under the waves of the open sea, and a teal sheet covered the screen. They now read the mask as the surface does.

## v0.28.5 (2026-10-31)

### Fixed
- Water3D draws as it did before v0.26.0 with none of the new options set. v0.26.0 said every new water option was off by default, but its open-sea change also moved where all water reads its floor map and ripple grid: at the rest position of a surface point, where the waves have not yet carried it, in place of where it is drawn. So a wake's foam, a splash and a shore line sat up to half a metre off, wobbled with the waves and read softer and creamier (1.7% to 2.1% of the pixels in Party Pack's raft game moved by more than 16 levels; none of the new options caused it). They are back where they were made, and the depth in the picture agrees with `cw_water_floor_depth_at` again. Water that used to turn black on a crest stays fixed: that is the only remaining difference from v0.25.4. A game tuned since v0.26.0 will see its wakes and foam change. New gate `water-default-look`: against a frame stored from v0.25.4, it fails before this release at 3.8%, with a control. The water's program changed, so a project's program tables need regenerating (`node tools/programs.mjs`).

## v0.28.4 (2026-10-31)

### Fixed
- `tools/programs.mjs --gates` could report "no missing states" when every run had failed. A failed run now stops the survey with exit 1, naming the reason, and no table changes; a failed control variant is only reported, since a control may be meant to break its run.
- `tools/programs.mjs --gates` from an SDK now works on a project: the SDK ships `tools/run-cart.mjs`, `--build <project>/build/native` names the project, gates, inputs and assets come from it, `--gates-file` (or `CW_GATES_FILE`) reads a project's gate files as `tests/gate.mjs` does, and WebGPU runs where the SDK has it.
- `tools/lib/wcnative.mjs` looks for wasmcart-native beside `CW_PROJECT_ROOT` too, so an engine in a project's `deps/` finds `wasmcart-run`.
- Image gates of a game on Auto could fail on Chromium and wasmcart-native. Those test hosts keep a real clock and are not deterministic runs, so Auto stepped by how fast the machine happened to run and the picture stopped matching the other hosts. `tools/run-cart.mjs` now sends a debug request on them, `test_run` (`quality lock` with `--warmup-spread`), that locks quality as a deterministic run does: Auto off, High, no saved choice, explicit preset requests still apply. A game no longer needs to pin its gates. A cart built on an older engine does not know the request, so a harness from this release runs it with a spread warm-up: rebuild carts with the SDK they are tested with.

## v0.28.3 (2026-10-31)

### Fixed
- The warm-up built only the programs of what the camera could see, and a scene whose camera later turned compiled the rest in play, a stall in the player's hands. The shader phase now draws with culling off. A game's loading bar may run a little longer, and its first turn no longer stalls.

## v0.28.2 (2026-10-31)

### Fixed
- Auto keeps the level it reached when Auto is the game's own default, as `quality.h` said. `cw_quality_saved` returned 0 unless the player had picked Auto, so a game starting on Auto began every run at High and a weak machine sat through a slow opening each time. It now returns the level once Auto has stepped down. The shell's save writes it by itself; a game that keeps the word itself writes it from `cw_quality_on_change`.
- A saved Auto level no longer lasts for good. A run timed by frame time (every cart) cannot tell how far under budget it is, so it never stepped back up, and one bad session stayed in the save. A run now starts one level above its saved level; if that holds a couple of seconds of play on budget it is the new saved level, and if not Auto steps back down and the save is unchanged. A machine that really cannot hold it pays those couple of seconds at the start of each run's play.
- `cw_quality_auto(false, ...)` turns Auto off. It set High and left Auto running.

## v0.28.1 (2026-10-30)

### Fixed
- Water3D `crest_light` hardly showed on clear water: it only tinted the body, which the refraction covers. It now lights the top of a wave over whatever the refraction shows and foams its very top, so a swell seen from a low camera reads as a crest. Only water that sets `crest_light` changes. The water's program changed, so a project's program tables need regenerating (`node tools/programs.mjs`).

## v0.28.0 (2026-10-30)

### Fixed
- The join screen answers Start. A pad with no seat pressing Start got no response at all; it now takes the first free seat and the match starts, or with every seat taken the seated players play, and on a join screen opened during a match it takes a free seat and play resumes. Start on the title accepts the highlighted item, so Start, Start from the title is playing. Enter plays from a keyboard in any seat, not only the first.
- A press on the join screen could be lost or seen twice. It read a frame's raw presses from the fixed tick, so on a display faster than the tick rate a press on a frame with no tick did nothing (58% of presses at 144 Hz, 50% at 120 Hz, 20% at 75 Hz), and a frame of two ticks saw one press twice (at 30 Hz, Enter on the title also seated the keyboard, and the next Enter started the match). Each press now counts once, on one tick. Taps on menu items had the same fault.
- A press to play is answered on its own frame: the select sound and "Starting..." on screen. The game's `start` hook runs after that picture is drawn, one frame later than before, so a long `start` no longer leaves a dead join screen. `cw_shell_start` still calls it at once. New debug field `shell.starting`. Sample `shell_join_slow`, gates `shell-start-title`, `shell-start-answer`, `shell-start-unseated`, `shell-start-second`, `shell-start-full`, `shell-start-midjoin`, `shell-start-enter`, `shell-start-144hz`, `shell-start-30hz`: all fail before this release, each with a control.
- Water3D: wave crests standing above the eye line could turn pure black: where the refraction depth lay in front of the surface, the caustic fade overflowed to infinity and multiplied by zero, and the resulting NaN reached the picture. The water's program changed, so a project's program tables need regenerating (`node tools/programs.mjs`).

### Added
- Water3D `crest_light`: how much lighter and greener the thin water at a wave's top is than the body under it (0, the default: as before).

## v0.27.0 (2026-10-30)

### Changed
- Full resolution is the default: the Low and Medium presets and Auto no longer lower render resolution. Auto's ladder
  is High, Medium, Low, each at 100%, so it gives up detail, never pixels. Low and Medium cost more than before on a weak
  GPU. The player can still pick a resolution on the graphics page, and a game that wants the old behaviour calls
  `cw_quality_full_resolution(false)` in init. A saved Auto level is read on the shorter ladder (a level past its end
  becomes Low).

## v0.26.1 (2026-10-30)

### Fixed
- Auto graphics never stepped down on a host that delivers a fixed time step and has no GPU timestamps (a cart on the
  libretro core, which passes 1000/60 ms every frame for its audio): it measured frame time on that clock, so every frame
  looked on time. It now reads the real clock.

## v0.26.0 (2026-10-30)

Water for an open sea: as large as you like, sheltered where you say, sharp under a chase camera. Every option is off by default. The water's program changed, so a project's program tables need regenerating (`node tools/programs.mjs --projects <dir>`).

Correction: the options are off by default, but this release also changed how water without them looks, by accident: see v0.28.5.

### Added
- Water3D `grid = VIEW`: the surface is drawn as rings around the camera out to `horizon_distance` (`subdivisions` quads around each ring, at least `grid_min_cell` metres between rings), so quads are about 30 cm under a chase camera on any size of sea, for about 130,000 triangles. Each wave fades out between five and eight of its wavelengths from the camera, on the drawn surface only.
- `cw_water_set_wave_mask` and Water3D `wave_shelter`: a map of how free the waves are, and how much it holds each wave down, so a swell is full height at sea and gone in a harbour while the chop carries on. The drawn surface, `cw_water_height_at`, `cw_water_sample_at` and Buoyancy3D read the same map. Sample `water_open_sea`, gate `water-open-sea-surface`: within 0.44 cm of the CPU on a software GL run over the transition, 48 to 97 cm for the height with the mask ignored (the control).
- `cw_water_ripple_follow`: a small, sharp ripple grid that follows a point by whole cells, the same bits on every host. Gate `water-open-sea`.
- `cw_water_refraction_hide`: leave a floating hull out of the refraction, where it drew a ghost on the water behind it.
- Water3D for water seen from close by: `foam_scale`, `foam_lace`, `foam_soft` (foam by thickness, thinning through soft patches with no cut-out edge), `foam_spread` (a wake's foam widens as it fades) and `swell_reflect` (a swell's tilt moves the reflection). See [Water](docs/guides/water.md).

## v0.25.4 (2026-10-30)

### Fixed
- The SDK workflow's link check stopped on Android, whose SDK ships no cwpack, so the v0.25.3 tag published no SDKs.
  This is the release with the macOS fix below: use v0.25.4, not v0.25.3.

## v0.25.3 (2026-10-30)

three.c v0.187.3.

### Fixed
- macOS: no game could link against the macOS SDK of v0.25.0, v0.25.1 or v0.25.2 (`Undefined symbols:
  _eglGetProcAddress`, from three.c). Move a macOS game to this release. Reversed depth on macOS is WebGPU's, as
  on Windows.

### Added
- The SDK workflow links a game against each native SDK (`scripts/sdk-link-check.sh`) before it publishes it.

## v0.25.2 (2026-10-30)

### Fixed
- `tools/run-cart.mjs --host chromium` from a games repository's copy of the engine source, which has no `deps/`,
  stopped on a missing-module error. It now names the command that fetches its host:
  `scripts/fetch-deps.sh --only wasmcart-wgpu` in that copy. `docs/guides/testing.md` says so too.

## v0.25.1 (2026-10-30)

### Fixed
- Baked meshes skipped their draws in a project on a table made before v0.25.0: lightmaps read through the
  second UV set, a different program. `tools/programs.mjs` now adds each `lmap` state's `c1lmap` state when it
  regenerates a table, so `--table` is enough. Regenerate every table with lightmaps.
- `tools/programs.mjs` in a prebuilt SDK no longer exits 1 after writing a table: the SDK carries no webgpu-node
  for the WGSL check, so it warns and goes on (`WEBGPU_NODE=<dir>` still runs the check). An engine checkout still
  requires it.
- `tools/programs.mjs --gates` reads the project's `tests/gates.json` (`CW_PROJECT_ROOT`), not the tool's.
- `tests/export.mjs` shuts down an Android emulator it started (it left one running, 3 GB, after every run).

### Added
- A program manifest can name a project's own extension modules: a line `# extend: <path>`, relative to the manifest.
  `ninja programs` and a bare `--table` then need no `--extend`.

## v0.25.0 (2026-10-30)

three.c v0.187.2: three.js r187. Every program table regenerated: a project's tables need
regenerating too (`node tools/programs.mjs --table <manifest>` for each, or `--projects <dir>` for a project
built with cwproject; an engine older than v0.25.1 misses lightmap states).

### Added
- A reversed depth buffer on WebGPU: `cw_app_desc.reversed_depth`. Depth runs from 1 at the near plane
  to 0 at the far plane in a 32-bit float buffer, so precision is spread evenly out to the horizon: far
  surfaces stop flickering through each other and the far plane can sit much farther away. The same
  picture otherwise (gate `reversed-depth`: 41 samples against forward depth; `samples/far_view` shows what
  it is for). Shadow maps stay forward and no program table grows. A GL run stays on forward depth: a
  cart's GL has no way to change it. A pass with its own WGSL against the scene's depth checks
  `cw_gpu_reversed_depth()`; its WGSL has `CW_REV` and `CW_FAR` declared.
- Mesh3D `diffuse_roughness`: rough diffuse (EON). Dusty, chalky surfaces that look soft and flat at grazing
  angles instead of plastic.
- glTF materials honour `texCoord` and KHR_texture_transform's: a map on the second UV set reads it.

### Changed
- Reflection probes and the sky's environment are r187's PMREM, a cube render target with a mip chain. They
  look better, and they cost more: r187's smallest is 256 pixels a face, with GGX filtering at 256 samples a
  texel on the sharp levels. On a Radeon 890M at 1280 x 720, `gi_room` at High goes from 1.4 to 2.0 ms for the
  gi pass and from 4.2 to 5.0 ms for the whole frame.
- r187's own shading changes arrive with the tables: specular intensity in direct light, the ACES Filmic fit,
  point light shadow seams, PCF radius on non-square shadow maps.
- PostProcess `depth_prepass` runs on WebGPU, and the viewmodel pass resolves the scene colour once
  (`cw.msaa_resolves`): the engine was ready and three.c now has both.

### Fixed
- Lightmaps read through their own second UV set: a bake's generated charts line up on any mesh, on GL and
  WebGPU. They lined up only where they happened to match uv0, which drew blocky patches on most meshes.
  `lightmap_uv = UV0` still lays a lightmap on a mesh's uv0.
- `samples/gi_probe_check` sets its walls' Node3D layers (Node3D has written them over since the viewmodel
  layers, and the capture saw no walls); `unit_scene` calls `cw__mesh3d_set_lightmap` with its real signature (a
  wasm trap); `fx_boom_water` reports the peak of the particles alive (it read them after the burst burnt out).
- Tests: `unit_terrain`'s scatter check waits for the job pool, `ik-determinism` runs on the hosts its gates have.

## v0.24.3 (2026-10-30)

### Fixed
- Terrain on steep ground at Medium and up: each triplanar side projection's detail normal is turned into its own
  plane (it was read as if it lay flat, tipping a cliff toward and away from the light once a repeat: bands down every
  cut bank), and the sides read their layer plainly (their stochastic cells showed as facets). High shades as Medium
  does, the two strongest layers weighted from the four control texels and height-blended once: blending each texel
  apart and mixing the four drew diamonds where layers met. Program tables regenerated (terrain_demo, open_world).

## v0.24.2 (2026-10-30)

### Fixed
- Terrain shading cost on steep ground: triplanar read both side projections and the top-down one for every layer of
  every control texel, 18 texture reads a layer, and a screen of canyon walls at High took 38 ms of scene time on the
  Radeon 890M (46 ms a frame). Now only the side projection a slope faces is read (both only across the band where they
  hand over), the top-down one is skipped where the sides carry it all, and a texel's second layer only where it has a
  share: 8 ms at High, 6 at Medium, for the same transitions. Program tables regenerated (terrain_demo, open_world).

## v0.24.1 (2026-10-29)

### Fixed
- Terrain scatter: a part with fewer LODs than part 0 keeps drawing its coarsest LOD instead of vanishing. A glTF tree's
  leaf cards rarely simplify (cwpack gives them one level where the trunk gets three), so every scattered tree lost its
  crown past the first `lod_distance` and stood as a bare trunk. unit-terrain `scatter_part_lods` (fails without the fix).

## v0.24.0 (2026-10-29)

Smoke that thins at the lens.

### Added
- GPUParticles3D `camera_fade`: particles fade out as they come within this distance of the camera (smoothly, to nothing at
  the lens), on GL and WebGPU and with every blend mode. A blast on the kart or player a chase camera follows puts its smoke
  and flash a few metres from the lens, where one billboard covered the whole view; set it to about the camera's distance
  from its target. Gate `fx-camera-fade`; [Explosions](docs/guides/explosions.md#smoke-near-the-camera).

## v0.23.1 (2026-10-29)

### Fixed
- The touch overlay (`CW_TOUCH_OVERLAY_AUTO`) now hides when a pad's stick or trigger is pushed past half way, not only on a
  pad button: a phone player who touched the screen once and then steered with a controller's stick alone kept the
  on-screen controls. The next touch brings them back, as before.

## v0.23.0 (2026-10-29)

One particle system for a pool of one-shot effects, and light probes for what moves.

### Added
- Particle burst slots: GPUParticles3D `bursts` (1 to 32) splits a system into slots that `cw_particles_burst(node, at, dir)`
  fires one at a time, each a one-shot of the system's settings at its own place and direction: a pool of one-shot
  effects (hits, muzzle flashes, splashes) is one simulation and one draw instead of a system each. A 2000-enemy
  late wave: 96 active particle systems to 50, the particles pass 0.73 to 0.42 ms of GPU time. Sample fx_bursts,
  gate `fx-bursts`.
- `cw_lightmap_probe_irradiance`: the bake's SH probe grid read on the CPU (trilinear, the cosine lobe applied), a
  light probe per moving object; lights in the bake only (realtime off) add their direct light to the probes.
- `cw_splats_set_texture`: a splat set's own falloff texture (a damp sheen that breaks into wet patches).

### Changed
- WebGPU particles: every system's simulation, step and draw uniforms go into one buffer per particles pass, read
  through dynamic offsets and written once (each system made three queue writes a frame, a host call each in a
  cart). The same pixels.
- Splat sets reuse the sines of a yaw equal to the last splat's (a crowd's blob shadows all point away from one sun).

## v0.22.0 (2026-10-29)

Lighting for weak GPUs (baked direct light and reflections, blob shadows and light pools, full-resolution quality), fewer GL calls and faster GL particles, and geometry the engine builds no longer leaks its vertex buffers.

### Added
Lighting for weak GPUs, all opt in (nothing changes for a scene that does not ask):
- Baked direct light: a Light3D with `bake_direct` puts its direct light, shadowed by the static geometry, into
  the lightmaps; LightmapGI `shadow_softness` and `direct_samples` make those shadows soft.
- Bake-only lights: Light3D `realtime` off keeps a light in the bake only; it lights nothing at run time and
  costs nothing a frame.
- LightmapGI `shading` BAKED: lightmapped meshes draw unlit from their lightmap (a Basic copy of their material:
  colour, map, vertex colours, AO map, transparency), so no real-time light reaches them and a pixel costs a few
  texture reads however many lights the scene has. `cw_lightmap_apply_shaded`.
- Instanced scenery in the bake: an instanced mesh under a STATIC MeshInstance3D (`cw_mesh3d_set_procedural`)
  occludes and bounces light (it gets no lightmap of its own).
- MeshInstance3D `lightmap_uv` UV0: the lightmap is laid out on the mesh's own uv0 (a ground plane, a terrain).
- A reflection cube traced through the bake (LightmapGI `reflection_size`, `reflection_origin`;
  `cw_lightmap_reflection`, `cw_lightmap_use_reflection`): wet patches reflect the lit scene for one texture read.
- `cw_lightmap_irradiance_below`: the baked light on the ground under a point, a light probe for what moves
  (a crowd walking through floodlight pools and wall shadows), and `cw_lightmap_gi_data`.
- Splats (cartwheel/splats.h): blob shadows and light pools, one instanced draw of ground discs each, the stand-ins
  for dynamic shadows and lights on baked ground; `cw_splats_add_lights` puts a pool under every lit, unbaked
  OmniLight3D.
- PostProcess `fuse_distortion`: heat haze and shockwaves bend the frame inside the tonemap pass instead of a
  full-frame pass of their own (bloom then glows from the unbent frame).
- `cw_quality_full_resolution`: presets keep Resolution at 100% and Auto's ladder drops its resolution steps.
- `cw_geometry_optimize_vertex_cache`: meshoptimizer's vertex cache order for an indexed geometry.
- Sample lightmap_yard and gate `lightmap-yard`.
### Changed
- GL particles: every system's simulation runs first, then every draw in the systems' order, as on WebGPU (a draw
  right after its own transform feedback waited for it). The same pixels; a 2000-enemy late wave at 1080p on the
  890M: the particles pass 1.07 to 0.75 ms of GPU time.
- Clustered lighting skips the froxel slices no light reaches (the same records, less work a frame).
- The .cwlm format is version 3 (the reflection cube); version 2 files still load.

### Fixed
- The lightmap header said materials read the baked SH probe grid; none does yet (the grid is baked and stored).
  It also says now that three.c reads a lightmap through uv0 (see `lightmap_uv`).

### Fixed
- Water3D, terrain chunks and grass tufts, cloth and rope geometry and
  the colours of a cloth node kept a second reference on every vertex
  attribute and index they made (`t3_geometry_set_attribute` and
  `t3_geometry_set_index` retain what they are given), so each rebuilt
  geometry leaked all its buffers. A game that reloads a scene with water
  every round grew by about 3 MB a round (14 MB in 18000 frames of a
  water mini-game); with the fix its memory stays flat.

### Tests
- `cloth.geometry_refs` (unit_cloth): the attributes and index of the
  geometry `cw_cloth_geometry_new` and `cw_rope_geometry_new` return hold
  one reference each. Before the fix it failed (two each).

### Changed
- GL: the engine's own passes and particle systems no longer send a uniform value the program already holds
  (samplers and constants were set again every frame), and a particle system's draw keeps one vertex array
  per state buffer instead of setting its attributes before every draw. In a cart every GL call crosses into
  the host: on a late wave of a 2000-enemy horde game that is about 4,600 fewer uniform calls and 1,000 fewer
  vertex-attribute calls a frame (Chromium GL: 14,710 calls a frame to 10,137 with the first, about 8,850 with both).
  The pixels are the same: the frames of every fx and post sample, GL and WebGPU, compared byte for byte at
  frames 90, 300 and 600, and the 45 fx and post gates.

## v0.21.1 (2026-10-28)

Water made under the camera draws on WebGPU, and a skipped draw names its real cause.

### Fixed
- A Water3D made while the camera is under its surface (a level that
  builds its pools around the player) draws on WebGPU. Its first frame
  took the under-the-water branch, which makes none of the WebGPU
  refraction colour and depth textures the surface samples, so three.c
  skipped every draw of it (`waterRefractionDepth` unset) until the
  camera came up, and for good with `refraction` off. The surface now
  gets cleared 1 x 1 stand-ins until a refraction is drawn.
- A draw skipped because a material extension left a texture unset no
  longer logs that the app's program table lacks a state: the error
  names the cause three.c gave (a state missing from the table, an
  extension that did not bind a texture, or another reason, which the
  warning before it spells out).
- `cw_touch_set_round_button` and `cw_touch_set_overlay` have their API
  comments (v0.21.0 shipped them without, so its API check failed).

### Tests
- `water-under-new` (GL and WebGPU): a second Water3D spawned under the
  beach scene's surface with refraction off must draw with no draw
  skipped. Before the fix its WebGPU leg failed (147 skipped draws on
  lavapipe). Control: without the second pool the frame must change.

## v0.21.0 (2026-10-28)

Touch controls that stay where they are drawn: a thumbstick with a fixed home
in the bottom left corner, round buttons, sizes that follow the screen, and an
overlay the engine draws; the older floating stick keeps a home too, so every
game that used one stops jumping without a code change.

### Added
- Thumbsticks and round buttons (`cw_touch_add_thumbstick`,
  `cw_touch_add_round_button`, descs `cw_touch_stick_desc` and
  `cw_touch_button_desc`): placed in touch units (1/540 of the shorter side
  of the touch area, `cw_touch_unit`) from a corner (bottom left for a
  stick, bottom right for a button by default), laid out every frame so they
  follow a resize or a rotation. A thumbstick's ring stays at its home: a
  touch landing anywhere in its zone (default 2.4 radii past the home) steers
  relative to the home. `floating` in the desc keeps the older feel. In an
  overlap a button wins over a stick's zone, the nearer centre between
  buttons; a button takes touches out to 1.25 times its radius.
- The touch overlay: the engine draws its thumbsticks (base, ring, knob) and
  round buttons (disc, label) over the frame, translucent, in window
  coordinates (`cw_touch_set_overlay`: AUTO shows it when
  `cw_platform_touch_primary` or once a touch lands and hides it on a pad
  press; ALWAYS; OFF), `hidden` per control for a game that draws its own,
  `cw_touch_overlay_visible`, debug field `cw.touch_overlay`.
- `cw_touch_set_thumbstick`, `cw_touch_set_round_button`,
  `cw_touch_set_radius`, `cw_touch_set_enabled`, `cw_touch_set_area` (a
  safe area or a split screen's rect), `cw_touch_home`, `cw_touch_radius`,
  `cw_touch_set_floating`.

### Changed
- A rect stick added with `floating` (`cw_touch_add_stick(..., true)`) keeps
  its ring at a home two radii in from its rect's bottom left corner (the
  middle of a smaller rect) and steers from it, instead of centring the ring
  where the thumb landed: every example game's stick jumped across half the
  screen. `cw_touch_set_floating(id, true)` brings the older feel back.
  Unit tests `thumbstick` and `rect_stick_home` (controls: a floating stick
  follows the thumb). The input demo uses a thumbstick and a round button.

## v0.20.1 (2026-10-28)

The tag v0.20.0 was made at the wrong commit by mistake and has no release:
do not use it. v0.20.1 is the release described here.

WebGPU antialiases HDR scenes like GL (core WebGPU wherever the GPU has
it), every app builds as the dual GL + WebGPU cart (no app can be GL only
any more), pixel reads and 3D-into-2D targets on both APIs, impostors on
WebGPU, clustered lighting's scene work once a frame instead of once a
split-screen view, and three.c v0.186.22.

### Added
- Core WebGPU where the adapter has it: natively the engine asks for a
  core adapter first and falls back to compatibility mode
  (`CW_WGPU_FEATURE_LEVEL=compat|core` forces one); a cart reads the
  level of the device its host gave it. `cw_gpu_adapter_info()->core`
  (new field `core`) and the debug field `host.gpu.core` say which a run
  got. The test harness's cart hosts (romdev, Chromium, wasmcart-native)
  ask for core too.
- MSAA on HDR scenes on WebGPU: on a core device the scene pass
  multisamples any scene, RGBA16F included, 4x (WebGPU's only count, for
  `msaa` 2 to 8), and the multisampled depth's first sample is resolved
  into the scene depth when the opaque phase ends, as GL's resolving blit
  does, so sky and effects passes, ambient occlusion and decals see the
  same depth. A compatibility-mode device keeps the old rule (RGBA8 scenes
  without depth readers only, a warning otherwise). Sample `msaa_hdr` and
  gate `msaa-hdr` (GL vs WebGPU 0.016% of pixels on the 890M; controls:
  single-sampled WebGPU, the depth resolve left out, a compatibility-mode
  device). Cost on the 890M at 1920 x 1080: 0.3 to 0.6 ms of GPU time on
  WebGPU at Low and Medium, 0.7 to 1.5 ms at High and Ultra (GL 0.25 to
  0.8 ms).
- Pixel reads on GL and WebGPU without GL calls (`cartwheel/gpu.h`):
  `cw_gpu_read_window` (a region of the picture the frame puts in the
  window, taken at the end of the frame), `cw_gpu_read_window_now` (what
  the window holds so far), `cw_gpu_read_rt` (a 3D pipeline target),
  `cw_gpu_read_result` (the top-down RGBA8 pixels once they land: GL from
  the next frame on, WebGPU a frame or more later), `cw_gpu_read_wait`
  (waits natively), `cw_gpu_read_drop`, and `cw_gpu_finish` (waits for the
  GPU natively on both APIs and in a cart on GL; a WebGPU cart cannot
  wait).
- 3D into 2D render targets on GL and WebGPU: `cw_target_rt` (a 2D target
  as a 3D pipeline output, for `cw_pipeline_set_output`) and
  `cw_render3d_texture_target` (an app's own three.c renderer draws into a
  2D target, which the 2D renderer then draws the right way up).
  `cw_target_fbo` stays GL only.
- `cw_anim_from_text`: one `[animation]` section, as a scene file writes
  it, into a stored animation (the inverse of `cw_anim_to_text`).
- Editor animation module: the commands `anim.new`, `anim.track_add`,
  `anim.track_set`, `anim.key_add` (undoable) and `anim.text`, which
  `tools/scene-to-ed.mjs` writes.
- Impostors on WebGPU: the albedo and normal atlases are baked on WebGPU
  (the same texels as GL, mips box filtered on the GPU) and impostors draw
  there as on GL; the mesh fading out under its impostor draws after the
  impostors on both. Measured on the 890M: a bake takes about 1 ms on GL
  and 2 to 3 ms on WebGPU; drawing 49 impostors 0.16 to 0.37 ms on GL and
  0.11 to 0.21 ms on WebGPU, Low to Ultra.

### Changed
- No app can opt out of the dual cart: the `GL_ONLY` option of
  `cw_add_app` is gone (unknown arguments are refused), a cart tree
  configured with `CW_WGPU=OFF` stops at configure,
  `tools/check-imports.mjs` refuses a cart checked without `--wgpu`, and
  `cwproject build <dir> editor` builds the project editor in the dual
  tree (`.cwbuild/cart-wgpu`; the `.cwbuild/editor-cart` GL tree is gone).
  The native test binary `unit_pipeline`, which reads GL framebuffers
  itself, is native only and has no cart target.
- Every sample and the editor draw through the engine and build as dual
  carts: window clears with `cw_gpu_clear_window`, panels with the 2D
  renderer, own three.c renderers through `cw_render3d_window_renderer` /
  `cw_render3d_window_target` / `cw_render3d_texture_target`, GPU waits
  with `cw_gpu_finish`, pixel checks with `cw_gpu_read_window(_now)`. The
  editor's 3D viewport renders into its 2D target through `cw_target_rt`
  and its previews read with `cw_gpu_read_rt` (a cart on WebGPU shows a
  preview when it lands).
- Anti-aliasing Off in the quality settings turns the scene's MSAA off
  too, on GL and WebGPU alike; the presets (FXAA, SMAA) keep the game's
  MSAA on both.
- Split-screen views reuse the WebGPU MSAA attachments and only retarget
  the resolve.
- Profiler: in split screen each view's run of a pass is its own entry in
  the trace's GPU lane (`ssao@v1`; the pass's stats still sum the views),
  and the pipeline's own GPU work between passes is timed as the steps
  `views` and `resolve`. On WebGPU a pass is timed whole, so three.c's
  shadow maps, G-buffers and the volumetric fog's shadow tiles count in the
  pass that drew them. A frame keeps up to 128 GPU entries (was 48).
- The debug field `cw.msaa_resolves` counts the scene colour's resolves a
  frame. The engine is ready for a single resolve when the viewmodel pass
  follows the scene pass on WebGPU, and for PostProcess `depth_prepass` on
  WebGPU; both need three.c support that is not in v0.186.22 (with v0.186.22
  WebGPU resolves as before and draws without the prepass, the same
  picture).
- Clustered lighting does its scene work once a frame, not once a
  split-screen view: the frame's first view builds an index of the scene's
  omni and spot lights and meshes in one walk (lights a game added with
  three.c directly included), takes the clustered lights out of three.c's
  list for the frame, updates world matrices once and marks lit materials
  (a mesh again only when its material slots or their extensions change,
  so a material swapped by a plain write is seen); each view only filters
  the lights by its camera layers and visibility, projects, sorts, bins
  and fills its textures. The cascaded sun's shadow casters key is computed
  once a frame too. Four players on a large racing track, GL: the lights
  pass went from 3.8 to 1.3 ms of CPU a frame, material marking from 1.27
  to 0.13 ms, the picture identical.
- The light and froxel textures only grow (on WebGPU a texture made again
  each view cost every bind group that sampled it).
- three.c v0.186.22: `t3_graph_version` (a counter that moves when a
  scene's structure changes), GLES re-uploads a same-size texture into its
  existing storage, extension uniform and texture lookups are cached by
  name, and GLES shadow maps drawn before a renderer's first render get
  their camera.

### Fixed
- Ambient occlusion and the normals debug view at the frame's left and
  bottom edges: the normal from depth took the difference toward the
  neighbour outside the frame, so it was zero and the normal NaN, and GL
  drew a dark band three pixels high along the bottom of the frame.
- Impostors were about 35% darker than their meshes on GL and WebGPU (the
  normal atlas held sRGB-converted packed normals, so normals decoded bent
  away from the camera); the normal atlas is now sRGB storage and the
  shaders pack what sampling decodes. Against the same trees drawn as
  meshes: 6.71% of pixels over 16 levels became 0.69%.
- Every impostor showed its views mirrored front to back on GL (the bake
  counted viewport rows from the bottom; three.js counts from the top).
- Split screen drew the cascaded sun in the first view only: later views
  drew the sun through three.c's own shadow map. The sun now stays the
  frame's and each view fits its own cascades.
- GL crash in split screen with a cascaded sun: a later view's cascade
  casters drew with another pass's vertex array (no index buffer). The
  lights pass now resets three.c's bindings before its shadow draws.
- A light whose layers a game set while the lights pass had it out kept
  the pass's value; the game's value is kept now.
- Shadow maps drawn on a pipeline's first frame are not kept (the first
  frame had no sun shadows on GL when casters drew before the first scene
  render; three.c v0.186.22 also fixes the cause).
- A frame of a whole number of fixed steps (a 60 Hz frame of a 120 Hz
  game) passes the same `dt` bit for bit on every host; `cw.frame_dt`
  differed in its last bit between native and the cart hosts.

### Tests
- `tests/no-gl-only-carts.mjs` (gate, `tests/all.mjs` and the CI carts
  job): every built cart imports GL and WebGPU, the configure and import
  refusals hold, the project editor cart is dual, no `GL_ONLY` marker is
  left in the build; controls: a GL-only cart made on the spot and a
  planted marker are caught.
- Gates `msaa-hdr` and `msaa-hdr-aa-off` (with Off, GL and WebGPU both
  draw single-sampled and match; control: FXAA keeps the MSAA).
- WebGPU legs on the converted apps' gates (input, audio, motion, physics,
  platformer2d, character3d, r2d, fx, the editor gates, vis-city-house,
  vis-city-check) and again on vis-impostor, vis-impostor-band and
  vis-city (control: no bake on WebGPU, `CW_TEST_IMPOSTOR_WGPU_OFF=1`);
  the cart legs of wcnative-pads, showcase-perf, editor-channel,
  editor-import, editor-play, editor-level and plugins are back.
  `tests/gate.mjs`: a WebGPU control may be told apart by named state
  fields.
- Chromium WebGPU test runs wait for the GPU after each frame, so a
  frame's readbacks land before the next as on native and romdev (after a
  heavy frame, occlusion query counts arrived a frame late in Chromium
  only).
- Gates `lighting-changes` (two views, a cascaded sun, lights added,
  reparented, hidden, moved to another layer and removed, a node freed, a
  material swapped by a plain write; control: the first index kept),
  `lighting-remark` (control: a swapped-in material gets no shading parts)
  and `profile-lighting` (1600 boxes, 64 lights and a cascaded sun traced
  in one view and in four on GL and WebGPU: the scene work runs once a
  frame and four views cost the pass under 2.5 times one; controls: the
  scene work each view, an impossible ratio). It times the CPU against the
  test GPU, so it runs locally, not in CI's software rendering.
- Gate `split-gpu-share`: the viewmodel and prepass checks and per-view
  pass timing (controls: two resolves, a squeezed prepass depth, a run
  without GPU profiling).
- `CW_TEST_WGPU_NO_MSAA`, `CW_TEST_WGPU_NO_DEPTH_RESOLVE`,
  `CW_TEST_IMPOSTOR_WGPU_OFF` and `CW_TEST_IMPOSTOR_BAKE_MS` test switches;
  `CW_TRAP_STACK=1` in `tests/wgpu-carts.mjs` prints a cart's wasm stack
  at a trap.

## v0.19.1 (2026-10-28)

The program-table check builds WebGPU pipelines with the vertex buffers
three.c binds, and three.c v0.186.21 (no GL call when a WebGPU renderer is
destroyed).

### Fixed
- The WebGPU program check (`tools/lib/wgsl-check.mjs`, run by
  `tools/programs.mjs` after each regeneration) gave every vertex attribute
  a buffer of its own, so the instance matrix counted four times: an
  `InstancedMesh` with vertex colours, a normal map and instance colours
  needed 9 vertex buffers there, over WebGPU's 8, and the check refused
  states three.c draws with 6 ("Vertex buffer count (9) exceeds the maximum
  number of vertex buffers (8)"), so their tables could not be regenerated.
  It now uses three.c's own layout (`vertexBufferLayout` in three.c's
  `tools/program-model.mjs`: the matrix in one buffer, the instance colour
  in its own).
- A program that needs more vertex buffers or vertex attributes than a
  WebGPU device allows is reported by the check as over the device limits,
  naming its attributes, before the table ships.

### Changed
- three.c v0.186.21: a WebGPU program over the device's vertex buffer limit
  does not build and is named (it was a pipeline validation error), the
  vertex buffer layout is a tool API, and destroying a WebGPU renderer makes
  no GL call (a dual cart running on WebGPU trapped on `glDeleteTextures(0)`
  when a scene tree was freed).

### Tests
- Sample `instanced_attributes` and gate `instanced-attributes`: one
  InstancedMesh of 20 boxes with every optional vertex attribute (two uv
  sets, vertex colours, tangents, instance colours) and colour, normal,
  ambient occlusion, emissive and roughness maps under a shadow-casting sun,
  on GL and WebGPU, GL vs WebGPU within 0.05% of pixels; the control makes
  every instance white.
- `tests/programs-wgsl.mjs`: an instanced program with every optional
  attribute is accepted (7 buffers); the control, nine geometry attributes,
  is reported as over the device limits.

## v0.19.0 (2026-10-28)

Rim light, navigation links (jumps, drops, jump pads, ladders) and
split-screen fixes for volumetric fog and the frame history.

### Added
- Rim light (`cartwheel/rim_light.h`): a coloured glow along a model's
  silhouette, added to its emissive light and fading in with distance from
  the camera, so team colours read at 30 m without painting over a figure at
  arm's length; set the strength each tick for a pulsing shimmer (spawn
  protection). It composes with clustered lights, the cascaded sun, skin
  shading and global illumination on GL and WebGPU. New API:
  `cw_rim_light_desc`, `cw_rim_light_default`, `cw_rim_light_apply`,
  `cw_rim_light_get`, `cw_rim_light_remove`, `cw_rim_light_apply_tree`,
  `cw_rim_light_remove_tree`, `cw_rim_light_count`. Sample `rim_light`, gate
  `rim-light` (control: no rims). Cost on the 890M: under the noise for one
  view, about 0.45 ms with four split-screen views on WebGPU.
- Navigation links (Detour's off-mesh connections): two points that walking
  cannot join, such as a jump up a ledge, a drop, a jump pad or a ladder.
  `cw_nav_geom_add_link` takes a `cw_nav_link` (start, end, one- or two-way,
  a cost in metres of walking, an area that filters can exclude or weigh, a
  game tag `CW_NAV_LINK_JUMP` / `DROP` / `PAD` / `LADDER` / `TELEPORT` /
  `USER`, a radius, and a crowd crossing's duration and arc height). Links
  are built into static and tile-cache navmeshes and are part of the
  navmesh's bytes, hash and saves. `cw_nav_link_count`, `cw_nav_link_get`,
  `cw_nav_link_connected` (an end that misses the navmesh is named in a
  warning, counted in `cw_navmesh_stats.links_connected` and drawn red by
  `CW_NAV_DRAW_LINKS`). `cw_nav_find_path_links` and `cw_nav_take_path_links`
  give each waypoint's link id, for games that move their own characters.
  Crowd agents cross a link when they reach its start (status
  `CW_CROWD_ON_LINK`, carried along the arc), with
  `cw_crowd_set_link_callback` (`cw_crowd_link_event`, `cw_crowd_link_fn`)
  called in agent order when a crossing begins and lands; with
  `manual_links` an agent waits at the start until `cw_crowd_finish_link`.
  `CW_NAV_LINKS` is defined, so a game can test for links when it also
  builds against an older engine.
- Node `NavigationLink3D`, baked with its `NavigationRegion3D`;
  `NavigationAgent3D` emits `link_entered` and `link_exited` and has
  `manual_links` and `finish_link`.
- Sample `nav_links` (eight agents over a two-way ledge jump, a one-way pad
  and a drop, from the scene file) and gate `nav-links` on GL and WebGPU,
  every host (control: the links removed, nobody reaches the ledge or the
  deck); `unit_nav` covers paths with link ids, cost and area filters,
  one-way links, save and load, an unconnected link, crowd crossings equal at
  pool sizes 0, 1, 3 and 7, manual links and a no-links control.
- Sample `fog_shafts_split` (the fog room from four cameras) and gate
  `fog-split` on GL and WebGPU, every host (control: the old shared grid).
- `unit-nav` and `nav-demo` have WebGPU legs (Chromium and wasmcart-native
  run them again; they had no cart legs off romdev since the GL cart tree
  went away).

### Changed
- Navmesh saves are format 2 (they carry links); format 1 saves still load.
  A navmesh without links hashes as before.

### Fixed
- Split screen: volumetric fog gets a grid per view, sized to the view's
  share of the screen's width, with its own history, uniforms and previous
  view-projection. Before, the views shared one full-size grid: each view's
  temporal blend took the previous view's grid (ghost shafts from another
  camera), and on WebGPU every view's grid was lit with the last view's
  uniforms. Four-way split at 1920 x 1080 on the 890M: the fog grid went from
  2.94 to 1.65 ms (GL High) and 7.64 to 2.79 ms (GL Ultra).
- Split screen: the pipeline keeps each view's previous view-projection, so
  motion vectors and reprojection no longer follow the view drawn before.
- Split screen: the probe grid and reflection probe captures run once per
  frame (on the first view), not once per view.
- The volumetric fog's uniform locations are looked up once (each lookup
  waited for Mesa's GL thread).
- A pad that connects and presses a button on the same frame (a test host
  plugging a pad in, a controller connected with a button held) now reports
  that press: the press event arrived before the pad had a slot, so a
  one-press join (`cw_shell_join_press`) or the join screen missed it on
  wasmcart hosts. Presses are now also taken from each pad's button state
  read up then down. The `shell-join` and `shell-join-press` gates pass on
  romdev again.
- A sub-emitter (`emission_shape` PARENT) on a WebGL host (romdev's GL
  path) spawned every particle at its own node instead of at the parent's
  particles: the simulation sampled the parent's state textures while they
  were still attached to the bound framebuffer, which WebGL refuses as a
  feedback loop. The `fx-sub-emitters` gate passes on romdev's GL leg again.

## v0.18.1 (2026-10-28)

Build and CI cleanup: one cart per app, the dual GL + WebGPU cart. The
GL-only cart tree and its SDK are gone; GL is tested by running the dual
cart on GL hosts. Games built against an SDK recompile when the SDK changes.

### Added
- `samples/decal_walls` and the gate `decal-walls`: about two hundred
  multiply decals on a cliff through HDR, ambient occlusion, bloom and tone
  mapping (the cooperative platformer's settings), drawn the same on GL and
  WebGPU (0.0009 percent of pixels apart on the 890M).

### Fixed
- A game built against a prebuilt SDK now recompiles when another SDK is
  unpacked in its place (an engine bump). The archive keeps each file's time,
  so headers could look older than the game's objects and an incremental
  build linked stale objects against the new libraries (a struct whose layout
  changed crashed at run time). The SDK's CMake package now re-runs the
  configure when its directory changes and puts the SDK's identity in every
  compile line (`tests/sdk-rebuild.mjs`, with the old package as the
  control). Games on an SDK up to v0.18.0: build from a clean tree after an
  SDK bump.
- `scripts/fetch-deps.sh`: a file created by a patch that was later dropped no
  longer stops the fetch (the files each patch creates are recorded and
  removed when it is unapplied), and untracked leftovers that the new pin
  tracks are cleaned on a pin move (`tests/deps-patches.mjs`, with a
  control).
- `tools/programs.mjs --carts` fails, naming the app and host, when a survey
  covered nothing (a failed run, no pipeline reply, no frame rendered, no
  state list) or found no carts, instead of reporting 0 states and success;
  `tests/programs-carts.mjs` surveys noise_demo as the covered control, with
  three cases that must fail.

### Changed
- `scripts/build.sh` builds `build/native` and `build/cart-wgpu` only (the
  dual cart, which renders with WebGPU on WebGPU hosts and with GL on GL
  hosts). `TARGETS=cart` is refused with that reason; `NINJA_JOBS=<n>` caps
  ninja's parallel jobs.
- Releases carry no `cartwheel-sdk-<v>-cart` SDK any more: eleven SDKs, 22
  files (v0.18.0 had 24). Games use `cartwheel-sdk-<v>-cart-wgpu` for carts.
- CI builds the dual carts only (the two GL cart jobs are gone); the SDK
  workflow runs on Node 24 and `actions/download-artifact@v8`.
- `tools/cwproject.mjs build <dir> cart` builds the dual cart into
  `.cwbuild/cart-wgpu/carts/<app>.wasc` (and writes that path as
  `game_cart`); the project editor cart (`... editor`, the editor draws with
  GL itself) is built on request into `.cwbuild/editor-cart/`.
- A cart export (`wasc`, `web`) of an app built `GL_ONLY` is refused with the
  reason instead of shipping a GL-only cart.
- The editor's Play finds a game's cart in `build/cart-wgpu/carts`, and
  romdev plays it on GL (`wgpu: false`), as it played the GL cart.
- Tests and tools run the dual cart on GL where they ran the GL cart:
  romdev with `wgpu: false`, Chromium through the WebGPU tier's host with
  `wgpu: false`, wasmcart-native with `WASMCART_NO_WGPU=1`, the libretro core
  as is (`run-cart.mjs`, `perf-frame.mjs`, `net`, `channel`, `a11y-channel`,
  `profile-cart`, `remote`, `host-resolution`,
  `editor-level`, `plugins`). `cart-audio-ring` uses the dual hello cart and
  `wcnative-pads` checks pad slots on it (input_demo is `GL_ONLY`).
  `editor-channel`, `editor-import` and `editor-play` lost their editor cart
  legs and `showcase-perf` its cart legs (the editor and showcase_perf are
  `GL_ONLY`, so they have no dual cart).

### Known issues
- A 3D scene with an HDR target (sky, effects or a pass that reads depth) is
  multisampled on GL but single-sampled on WebGPU: the engine's WebGPU tier is
  compatibility mode, which cannot multisample `rgba16float` or read a
  multisampled depth texture, so edges differ slightly (about 0.5 to 1 percent
  of pixels in the cooperative platformer). v0.18.0 named Decal3D as the
  cause; it is not: decals draw the same on both (`decal-walls`).

## v0.18.0 (2026-10-27)

Ragdolls, skin shading and morph targets by name for characters, depth of
field, interactive water (ripples, caustics, the view from under the water),
a Screen shake setting, threaded carts that no longer trap when the heap
grows, GL and WebGPU drawing the same textures and decals, and three.c
v0.186.20.

### Added
- Ragdolls (`cartwheel/ragdoll.h`): a skeleton pose turned into Box3D
  capsules with cone, twist and hinge limits measured from the rest pose,
  seeded from the current pose, written back and blended into animation
  (bones no clip writes get their values back); a part can hang from a named
  part (IK feet). `cw_ragdoll_default_def`, `cw_ragdoll_create`,
  `cw_ragdoll_destroy`, `cw_ragdoll_part_count`, `cw_ragdoll_find`,
  `cw_ragdoll_body`, `cw_ragdoll_part_transform`, `cw_ragdoll_axis`,
  `cw_ragdoll_set_velocity`, `cw_ragdoll_apply_impulse`,
  `cw_ragdoll_apply_force`, `cw_ragdoll_write_pose`, `cw_ragdoll_blend_pose`,
  `cw_ragdoll_resting`, `cw_ragdoll_max_speed`, `cw_ragdoll_joint_angle`,
  `cw_ragdoll_hash` (types `cw_ragdoll`, `cw_ragdoll_def`, `cw_ragdoll_part`,
  `cw_ragdoll_joint_kind`). See `samples/ragdoll` and the animation guide.
- Characters:
  - Skin shading (`cartwheel/skin_shading.h`): wrap lighting and
    translucency on a skin material, from glTF extras,
    `KHR_materials_diffuse_transmission` or code (`cw_skin_shading_default`,
    `cw_skin_shading_apply`, `cw_skin_shading_apply_named`,
    `cw_skin_shading_remove`, `cw_skin_shading_get`,
    `cw_skin_shading_count`, `cw_skin_shading_enabled`,
    `cw_skin_shading_desc`); on from the Medium quality preset (`skin` in
    `cw_quality_scale`), plain PBR on Low.
  - Morph targets by name (`cartwheel/morph.h`: `cw_morph_set`,
    `cw_morph_get`, `cw_morph_reset`, `cw_morph_names`), and a glTF
    animation's morph weight channels play as AnimationPlayer tracks.
  - glTF materials keep their names and the factors of
    `KHR_materials_sheen`, `clearcoat`, `specular`, `ior`, `transmission`,
    `volume`, `emissive_strength`, `iridescence` and `anisotropy`.
  - `samples/character_skin` (six instances of one skinned glTF: skin,
    sheen, clear coat, a talking jaw clip, smiles and blinks by name). Costs
    on the 890M are in the rendering guide (twenty characters 0.75 ms GL,
    0.63 ms WebGPU).
- Depth of field on PostProcess (`dof`, `dof_focus_distance`,
  `dof_focus_range`, `dof_blur`, `dof_near_blur`): a full resolution gather
  in the HDR image before bloom, the blur from each pixel's view depth, a
  sharp subject keeping its edge against a blurred background. GL and WebGPU;
  off on the Low effects preset.
- Water:
  - Interactive ripples: a height field of small ripples drawn as a bent
    normal and foam, written by splashes, wakes and rain, bit-identical on
    every host (`cw_water_splash`, `cw_water_wake`, `cw_water_ripple_at`,
    `cw_water_ripple_hash`; Water3D `ripple_cells`, `ripple_size`,
    `ripple_center`, `ripple_speed`, `ripple_damping`, `ripple_strength`,
    `foam_fade`, `rain`, `rain_size`, `rain_strength`, `splash_fx`,
    `splash_fx_min`, and a body's `splash` and `wake`).
  - Caustics on the floor (softer with depth, only on surfaces facing up
    under the water), the view from under the water (fog that loses red first,
    light shafts, the surface seen from below; the `underwater` stat), lace
    foam, crest scatter and sun glint (`scatter`, `glint`).
  - The refraction depth on WebGPU through an R32Float copy (compatibility
    mode).
- Shell: a Screen shake setting (Full, Reduced, Off) saved with the other
  settings: `cw_shell_screen_shake` is the factor a game multiplies its
  camera shake by, `cw_shell_shake_level` / `cw_shell_set_shake_level` read
  and set it (`cw_shell_shake`, `CW_SHELL_SHAKE_FULL`,
  `CW_SHELL_SHAKE_REDUCED`, `CW_SHELL_SHAKE_OFF`,
  `CW_SHELL_SHAKE_REDUCED_SCALE`); reduced motion caps it at Reduced.
- GL on a WebGPU run stops at the call site: in a build that can render with
  WebGPU every GL entry point is checked, and the engine names the GL
  function, file, line and the feature that was running
  (`cartwheel/gl.h`). `tests/wgpu-carts.mjs` runs every dual cart on WebGPU
  and on GL for its longest gate's frames, with a control.
- `samples/texture_filtering` (a grazing tiled floor and a wall of textures at
  anisotropy 8) and its gate, GL against WebGPU.
- `tools/programs.mjs`: every regenerated WebGPU program is compiled with
  Tint and a rejection fails the run naming the state; `--carts
  --webgpu-only` skips the GL host leg; `CW_PROJECT_ROOT` surveys a games
  repository's carts and gates.
- `tools/run-cart.mjs`: Chromium runs the dual cart told to render with GL
  (`--dual-gl`), as romdev does, when there is no GL-only cart.
- Tests: `tests/mem-grow.mjs`, `tests/jobs-stall.mjs`,
  `tests/romdev-load-args.mjs` (every romdev load passes `gpuPower`) and
  `tests/deps-patches.mjs`, each with a control that must fail.

### Changed
- three.c v0.186.20 (was v0.186.19 with three local patches): glTF material
  names and KHR_materials factors, morph target names, WebGPU blend modes,
  anisotropic WebGPU samplers, flip_y screen derivatives and one-morph-target
  meshes on WebGPU compatibility mode. The engine carries no three.c patches.
- The wasmcart and wasmcart-wgpu test hosts are v0.36.2 (0.34.3 read integer
  textures four times over); `scripts/fetch-deps.sh` reinstalls wasmcart's
  packages when its lockfile changes.
- The unit test suites are dual carts (they clear the window with
  `cw_gpu_clear_window`), so their romdev legs run the dual cart on GL;
  `unit_pipeline` reads GL framebuffers itself and stays `GL_ONLY` (native
  only when there is no GL-only cart tree, said by the gate runner).
- `tests/vfs.mjs` and `tests/water-surface.mjs` use the dual cart on a GL
  host instead of the GL-only cart.

### Fixed
- Threaded carts: a thread whose view of the shared memory lagged another
  thread's growth trapped in memset or memcpy although the address was in
  bounds (V8 checks `memory.fill` and `memory.copy` against a per-thread copy
  of the size, updated only at an interrupt check; a navmesh tile job trapped
  in `cw_calloc`). Every allocation refreshes the calling thread when the
  block lies past what it sees, and the job pool catches a lagging thread up
  before each chunk and after a wait.
- A cart's page thread stops with an error when a job makes no progress for
  30 seconds (a worker thread died mid-chunk) instead of spinning forever and
  wedging its host.
- GL and WebGPU draw the same: Decal3D and every material with a custom,
  subtractive or multiply blend (WebGPU drew them as normal blending),
  anisotropic textures (WebGPU sampled them at anisotropy 1), sampler settings
  changed after a texture's upload (GL kept the old ones), and normal maps on
  geometry without tangents in the pipeline's offscreen targets (WebGPU lit
  them from the wrong side). A mesh with one morph target draws on WebGPU.
- Volumetric fog heals from a broken cell (a NaN becomes 0, each cell holds
  at most 60000 of light and an extinction of 64, and the temporal blend
  takes in at most 8 times what a cell holds) instead of a black cloud that
  never cleared.
- `scripts/fetch-deps.sh` moves a checkout with patches applied to a new pin
  (the patched files restored and the files the patches made removed first),
  and skips a patch already applied.
- Gate runner: `--gpu webgpu` names each requested gate that has no WebGPU
  entry (SKIP) and fails when none has one, instead of passing a run that
  tested nothing; a host `--hosts` asked for that a gate leaves out is a
  WARN; test timeouts kill their whole process tree.
- The ragdoll body accessor `cw_ragdoll_body` is documented (the API check
  failed on it).

## v0.17.0 (2026-10-27)

Fighting, shooting and platforming controls (motion inputs, a framing camera,
aim curves, first person viewmodels, a 2D platformer controller), an
explosion kit with heat haze and shockwaves, shore and depth shading on water, animation events, joining a
match while it runs, quality scopes, and three.c v0.186.19.

### Added
- Motion inputs (`cartwheel/motion.h`): a per-player command buffer
  (`cw_cmd_push`, `cw_cmd_dir`, `cw_cmd_pressed_ago`, `cw_cmd_released_ago`,
  `cw_cmd_held_now`, `cw_cmd_consume`, `cw_cmd_clear`) and a motion matcher
  (`cw_motion_parse`, `cw_motion_match`, `cw_special_match`) with leniency,
  charges, exact steps (`!6!6`, so a dash is not read out of a quarter circle,
  and the last step of a motion is always exact) and buffered buttons. See the
  motion input guide and `samples/motion_demo`.
- A framing camera (`cartwheel/framing.h`): `cw_frame_fit` finds where a
  camera has to be to keep a set of points in view with a margin, and
  `cw_frame_follow` eases it there.
- Aim curves (`cartwheel/aim.h`): `cw_aim_step` turns a look stick into yaw
  and pitch with a dead zone, a response curve, turn rates, a boost that
  builds while the stick is held at its edge, and aim assist;
  `cw_aim_curve_default` gives the tuned defaults.
- Render layers and first person viewmodels: Node3D `layers`, and Camera3D
  `cull_layers`, `viewmodel_layers` and `viewmodel_fov`. The viewmodel layers
  are drawn after the scene with their own field of view, over the kept depth,
  so a weapon never clips into a wall (GL and WebGPU). See
  `samples/viewmodel_demo` and the render layers section of the 3D rendering
  guide. The viewmodel pass never draws the scene's background again (a
  ProceduralSky would cover the picture), and the gate reads the scene behind
  the gun to prove it.
- A 2D platformer controller (`cartwheel/platformer2d.h`:
  `cw_platformer2d_init`, `cw_platformer2d_step`, `cw_platformer2d_teleport`,
  `cw_platformer2d_default_def`): coyote time, jump buffer, variable jump,
  wall jump, dash and swimming, with corner correction and one-way platforms
  (`one_way_mask`) in the 2D mover. See `samples/platformer2d`.
- A distortion buffer and a copy of the scene colour: heat haze (GPUParticles3D
  blend `DISTORT`), refracting particles (`REFRACT`) and `Shockwave3D`
  (`cw_shockwave_fire`, `cw_shockwave_active`, `cw_shockwave_radius`), on GL
  and WebGPU, wired into the effects quality presets (`distortion`,
  `dispersion` and `flash_lights` in `cw_quality_scale`).
- An explosion kit (`cartwheel/explosions.h`, the explosions guide):
  - `Explosion3D` conducts a blast: a flash from a pooled light
    (`flash_energy`, `flash_color`, `flash_range`, `flash_duration`), a
    cooling scorch mark (`scorch_size`, `scorch_time`, `scorch_life`,
    `scorch_glow`, `scorch_depth`, `scorch_offset`; four baked shapes,
    each turned and stretched at random) and camera shake (`shake_amount`,
    `shake_radius`, `shake_time`), with `autostart`, `loop` and
    `duration`. `cw_explosion_fire`, `cw_explosion_playing`,
    `cw_explosion_shake`, `cw_shake_offset` and `cw_explosion_get_stats`
    (`cw_explosion_stats`). The engine pools the lights and decals under the
    tree's root (`ExplosionFlash`, up to 8 by quality; `ScorchDark` and
    `ScorchGlow`, 12 pairs).
  - GPUParticles3D sub-emitters (`emission_shape = PARENT`, `parent`,
    `inherit_velocity`) and motion-vector flipbooks (`motion_texture`,
    `motion_strength`); `tools/fx/bake-flipbooks.mjs` bakes fire and smoke
    sheets with their motion sheets.
  - Samples `fx_explosion` and `fx_sub_emitters`.
- Water: a baked floor depth map from the static physics shapes, a shallow to
  deep colour, shore foam and crest foam (`floor_map_size`, `floor_range`,
  `shallow_color`, `clarity`, `shore_foam`, `crest_foam`;
  `cw_water_floor_depth_at`, `cw_water_rebake_floor`).
- Animation events for gameplay (`cw_anim_add_event`,
  `cw_anim_player_on_event`, `cw_animtree_on_event`, `cw_anim_event_count`,
  `cw_anim_event_time`) and an update divisor for far characters
  (`cw_anim_player_set_update_divisor`, `cw_anim_player_update_divisor`,
  `cw_anim_lod_divisor`).
- Game shell: a `draw_background` hook draws the game's own picture behind
  the title, join, settings and pause screens, and `shared_screen` gives every
  player one shared view instead of a split screen. Players join and leave
  during play: `cw_shell_join_open` shows the join screen over the running
  match (seats keep their numbers), `cw_shell_join_press` seats a pad the
  moment it presses A, `cw_shell_join_requested` cues the game, an unplugged
  pad frees its seat, and `players_changed` tells the game. See
  `samples/shell_join`.
- Quality scopes: `cw_quality_scope_push` / `cw_quality_scope_pop` cap
  settings for one scene or mode (never raising what the player chose), and
  `cw_gfx_effective` gives the value in force.
- `cw_frame_dt()`: seconds since the previous rendered frame, the same value
  on every host (debug field `cw.frame_dt`).
- Handles cut to 32 bits are caught: every pool lookup and `cw_crowd_*` call
  reports one with an error naming the fix (`cw_handle_report_truncated`,
  `cw_handle_truncated_count`, `CW_HANDLE_IS_TRUNCATED`), and
  `cw_crowd_agent_slot` gives a small, safe index for a game's own arrays.
- Program tables: a draw whose program state no table has is loud: an error
  naming the command that adds it (`node tools/programs.mjs <app>`), a banner
  on the picture while any state is missing, and `CW_PROGRAMS_STRICT=1` stops
  a native run with status 4. `tools/programs.mjs --carts` surveys the dual
  cart on a GL host and a WebGPU host and merges the states it is asked for.
- `scripts/fetch-deps.sh --verify` lists dependencies that are off their pin,
  and the build stops before compiling when `deps/` is off its pins, naming
  the fix.
- `tools/programs.mjs --scenes NAME=a,b,c` surveys an app once per scene, so
  a game that switches scenes gets the union of their program states.
- Gate runner: `--cpu` runs state-only gates on the software renderer with
  no GPU suite lock, and a gate's `env` applies to every native run of it.
- The GPU suite lock has a hold limit (`CW_SUITE_MAX_MINUTES`, default 15).

### Changed
- three.c v0.186.19 (was c5f840b with a local patch): rgba vertex colours
  (a glTF exporter's default `COLOR_0`) draw with their alpha ignored instead
  of the draw being skipped, the WebGPU viewport depth range the viewmodel
  pass uses, and three.c's own GL program tables with every flipY flag of a
  texture sampled at several places filled.

### Fixed
- Romdev loads always pass the test GPU's power preference (`gpuPower`), GL
  loads included, so tests never land on a machine's display GPU.
- Navigation: a full obstacle queue is applied by the next add or remove
  instead of refusing it.
- Skipped draws say once, at error level, how to regenerate the program table.
- CI: open_world's long runs get the time llvmpipe needs, and the lit decals
  test runs only its native legs there.
- A WebGPU host that cannot multisample the scene (HDR, sky, effects) renders
  it single-sampled instead of asking GL for a multisampled framebuffer, which
  stopped every dual cart whose PostProcess set `msaa`.
- `alpha_to_coverage`, listed in v0.15.0 as softening alpha-tested foliage
  edges, does not do that yet: an opaque alpha-tested material draws the same
  picture with it on or off (see three.c v0.186.19's notes).

## v0.16.0 (2026-10-27)

Pad rumble: a game drives each player's pad motors, natively and in carts.

### Added
- `cw_input_rumble(player, low, high, ms)` runs a player's pad motors: `low`
  the heavy motor, `high` the light one (0 to 1), for up to 5000 ms, replacing
  the rumble running; `cw_input_rumble_stop` ends it and
  `cw_input_has_rumble` says whether the player's pad has motors. A player with
  no pad, a pad without motors or a host without hardware make these silent
  no-ops, so a game calls them unconditionally. Natively it is SDL's
  controller rumble; in a cart it is wasmcart's existing `wc_pad_rumble` (no
  new imports). `CW_HAVE_INPUT_RUMBLE` lets a game also build against an older
  SDK, and the debug field `cw.rumble` shows the last request to tests. See the
  input guide.
- The gate runner takes `--gates-file` / `CW_GATES_FILE` to name another gate
  file in the project's `tests/`, so a repository of several games keeps one
  file per game.

## v0.15.1 (2026-10-23)

Loading without the stalls: the loading screen's shader phase compiles one
program per material rather than one per mesh, terrain layer uploads cost
milliseconds instead of tens, and a game's own shading parts keep the engine's
shadows and lights.

### Changed
- The scene app's warm-up (the shader phase under the loading screen)
  reveals one object per distinct material, object kind and attribute set,
  then the rest at once: a game that builds every character and vehicle once
  at init so their programs compile under the loading screen (BikeMesa's
  seven bikes and three riders: a thousand meshes over thirty materials)
  costs thirty slices, not a thousand.
- `cw_terrain_set_layer_pixels` resamples a layer to the tile size on the job
  pool in fixed point and takes the layer's mean colour through a 256-entry
  table instead of a `powf` per texel: a 256-square layer cost 55 ms on one
  thread in a cart (BikeMesa's backdrop set three per track load), now about
  3 ms. The resampled pixels are the same.
- Shading parts a game registers (`cw_shading_part`) now compose with the
  engine's lighting: the sun's cascaded shadows and clustered lights are added
  to a material carrying a project part (before, only the engine's own part
  names composed and such a material lost its shadows). `cw_shading_part_known`
  asks whether a part is registered.
- Terrain3D keeps the shading parts a game added to its material across a
  quality switch (it swaps only its own surface part), so a project part on
  the terrain survives the graphics menu.

## v0.15.0 (2026-10-22)

Screens of other aspects: a game declares how it meets a 4:3 handheld or a
16:10 Steam Deck and gets the whole screen instead of bars. Retina windows
draw the whole window again.

### Added
- `cw_app_desc.fit` with `aspect_min` / `aspect_max` (cartwheel/platform.h):
  how a game meets a screen of another aspect. `CW_FIT_HEIGHT` keeps the
  design height and lets the logical width follow the host's preferred size
  (Hor+: a 960x540 game is 720x540 on a 640x480 handheld, 864x540 on a
  1280x800 Steam Deck, 1280x540 on 21:9) between the aspect bounds (default
  4:3 to 2.4), so the frame is the whole screen instead of bars; the 3D
  camera and a plain 2D canvas follow, as they already did natively on a
  window resize. `CW_FIT_WIDTH` is Vert+. `CW_FIT_LETTERBOX` (0) is the
  behaviour so far. `cw_design_size` is the declared size, for HUD scale
  factors; `cw_fit_logical_size` is the pure fit, for tests and tools.
  Natively `CW_HOST_PREF=WxH` behaves as a cart on a host preferring that
  frame, so a handheld's picture is one environment variable away.
- `CW_SCALE_EXPAND` (cartwheel/render2d.h; `EXPAND` in CanvasSettings):
  a virtual canvas at `FIT`'s scale over the whole window, so a pixel-art
  game shows more world on a wider screen instead of bars; Camera2D limits
  still hold.
- three.c c5f840b: `t3_material.alpha_to_coverage` (material.alphaToCoverage):
  on a multisampled scene pass (PostProcess `msaa`) an alpha-tested card's
  alpha becomes its sample coverage, so foliage edges are soft. GL only.

### Fixed
- three.c ba2dadc (after v0.186.18): an extension texture may be sampled up
  to 128 times in one program (was 64). The terrain extension's Medium and
  High tiers sample the layer-normals array 72 times, so every near terrain
  draw was skipped with "sampled too many times" in a game whose program
  table was generated from a fresh project (the samples' table hid it).
- HiDPI windows (macOS retina): the output is now sized in the window's
  drawable pixels, not its points. The render resolution setting below 100%,
  `pixel_scale` and the crisp-UI floor drew the scene into the lower-left
  quarter of the window (the viewport was in points on a 2x drawable) and the
  2D passes over it clipped. Mouse events (points) map through the ratio.
- ProceduralSky with `background` off no longer sets the scene's background
  texture to NULL every frame: it only lets go of its own cube, so an app can
  keep a background cube of its own (a skybox) while the physical sky lights
  the scene.

## v0.14.1 (2026-10-21)

Cart audio and controller fixes, safer visibility and terrain updates, and
smoother terrain, ocean and volumetric cloud rendering on GL and WebGPU.

### Added
- Water3D `horizon_distance` stretches the outer grid into one connected
  ocean surface while preserving dense sampling in the central `size`.
- `tools/programs.mjs --extend <module>` includes project shader extensions
  alongside engine extensions, including composed sun-shadow variants.

### Fixed
- Cart audio now reserves 16,384 stereo frames instead of 4,096. A valid
  100 ms host frame generates 4,800 samples at 48 kHz and previously overwrote
  unread samples in its own block. The maximum generated block remains
  8,192 frames; compile-time capacity and power-of-two checks protect it.
- Cart L3, R3 and Guide buttons reach the SDL input snapshot.
- Render-scale changes apply at the next frame boundary instead of resizing
  a render target while a frame is using it.
- Terrain height edits invalidate both height and normal textures, so edited
  slopes receive updated lighting on the GPU.
- VisibilityManager respects hidden raw three.c ancestors of procedural
  meshes and uses fixed InstancedMesh spheres for conservative cached bounds,
  independent of the active LOD subset.
- Volumetric noise wind uses world units per second regardless of noise scale.
- Project foliage shader extensions compose with directional and cascaded
  sun shadows while retaining their material/decal entry points.

### Changed
- Terrain uses smooth macro noise and stochastic triangular layer blending
  to reduce repeating surface patterns. Layer textures grow from 512 to
  1,024 pixels per side: four times the texel storage; anisotropic filtering
  is enabled for terrain layers.
- Medium volumetric fog grows from 96 × 48 to 128 columns and 64 depth slices;
  screen-height resolution also follows column count. At the same aspect
  ratio, storage and volume work grow by about 137%. Bicubic XY reconstruction on both
  backends smooths cloud silhouettes; the larger preset costs more memory
  and rendering time.
- Distant ocean wave normals fade toward a flat surface between 2 and 12 km
  to reduce subpixel glints toward the horizon.

## v0.14.0 (2026-10-21)

Box2D v3.2 under the 2D physics, with rollback that restores 2D worlds whole.

### Added
- **Large 2D worlds**: Box2D keeps world positions as doubles (about 1000 km
  of world instead of 16 km). `cw_pos2` and `cw_wxform2` carry body
  positions, ray and hit points, query origins, joint anchors and the
  character mover's feet; `cw_body2d_world_transform`,
  `cw_body2d_set_world_transform`, `cw_body2d_set_world_target` and
  `cw_body2d_position` read and write them, and `cw_qshape2d_at` gives a
  query shape an origin. The float calls still work. Scene nodes stay floats
  in pixels.
- **2D snapshots**: `cw_world2d_snapshot` / `cw_world2d_restore` save and put
  back a whole world, warm-start caches and sleeping islands included, and
  `cw_world2d_state_hash` is Box2D's host-stable hash of it.
- **2D recording and replay**: `cw_world2d_record_start` / `_stop`,
  `cw_recording2d_*` (save, load, validate) and `cw_replay2d_*` (open, step,
  seek, diverged, debug draw), plus the queries the game made each step
  (`cw_replay2d_query_count`, `_get_query`, `_get_hit`,
  `_debug_draw_queries`) and keyframe control and statistics for seeking
  backwards.
- **Mover and pogo joints** (2D only): `CW_JOINT_MOVER` commands a velocity
  on a dynamic body, limited by a force; `CW_JOINT_POGO` is a spring that
  holds a dynamic character off the ground. The `Joint2D` node has them as
  `MOVER` and `POGO` (`mover_velocity`, `mover_max_force`, `pogo_normal`,
  `pogo_tension`, `pogo_compression`).
- 2D world, body, shape, chain and joint controls from Box2D v3.2: maximum
  linear speed, contact recycle distance, contact tuning, restitution
  iterations and propagation, workers, capacity, bounds, a 4-wide solver
  switch; body sleep, contact recycling, safety factor, extents, bounds,
  centre and mass update; shape bounds, point test, closest point, ray cast,
  rounded boxes, loose chain segments and debug colour; per-segment chain
  materials; joint rest length, speed, motor and spring force, separations.
- 2D stats: `cw_world2d_profile_get` (the last step's milliseconds by phase),
  `cw_world2d_counters_get` (Box2D's counters, constraints per solver
  colour) and `cw_physics2d_memory_bytes`.
- 2D debug draw modes: `CW_PHYS_DRAW_JOINT_EXTRAS`, `_ANCHOR_A`,
  `_CHAIN_NORMALS`, `_CONTACT_FORCES`, `_FRICTION_FORCES`, `_ISLANDS` and
  `_GRAPH_COLORS`.
- `cw_font_preload_range` and `cw_font_preload_text` bake glyphs during
  loading instead of on first draw; the text call also prepares fallback and
  contextually shaped glyphs for localized strings.
- `cw_mesh3d_set_procedural` puts a `t3_mesh` built in code on a
  MeshInstance3D, so the VisibilityManager culls it like any other mesh.
- Profiler zones `r2d.flush`, `r2d.sort_batch`, `r2d.upload` (the end of a
  2D pass) and `text.glyph_bake`.

### Changed
- The 2D wrapper API takes and returns `cw_pos2` (double) wherever a world
  position goes: ray cast and overlap origins and bounds, hit and event
  points, force and impulse points, joint anchors and targets, and the
  `cw_mover2d` feet and positions; a query shape's points are now floats
  relative to its origin (`cw_qshape2d_at`). Code that held these in
  `cw_vec2` changes type; `cw_body2d_transform` and
  `cw_body2d_set_transform` still take floats.
- three.c v0.186.18 replaces v0.186.17: the prepass and bounds sorting below
  come from it, an InstancedMesh's changed instance data goes into new
  buffer storage on GLES (the upload no longer waits on the previous frame),
  and a new light never inherits a destroyed light's shadow map.
- Box2D v3.2.0 replaces the earlier v3.1 pin. The engine's patches are ported (WebAssembly
  SIMD in the shared 4-wide solver, relaxed spin polls, wasi threads); the
  8-wide AVX2 solver is picked at run time, so the `BOX2D_AVX2` compile flag
  is gone. Box2D task workers are capped at 32 (was 64). The
  `physics-determinism` gate checks upstream's v3.2 double-precision hashes.
- Rollback restores 2D physics worlds through Box2D snapshots: a tree
  snapshot carries each 2D world, so dynamic `RigidBody2D` piles and
  `Area2D` overlap signals re-simulate bit for bit, and the desync hash folds
  in Box2D's state hash. 3D is unchanged: Box3D has no snapshot, so 3D
  dynamic rigid bodies and Area3D signals still do not re-simulate exactly.
- Box2D's log lines go to the engine log as warnings, and a failed Box2D
  assertion is logged as an engine error.
- The depth prepass draws through three.c's `t3_renderer_render_prepass`:
  transparent and transmissive surfaces no longer write depth there (they
  hid what was behind them), while alpha-tested cutouts still discard.
- Opaque meshes sort front to back by the centre of their world bounds
  instead of their origin, which orders merged and instanced scenery
  correctly. `CW_SORT_ORIGINS=1` restores origin sorting for comparison.
- Clustered lighting's spot light cone test rejects cells along the axis
  before the square root, so binning is cheaper.
- `tools/run-cart.mjs` asks romdev for the requested backend explicitly, so a
  GL gate on a cart that can run both never lands on WebGPU.

### Fixed
- Split-screen views restore the VisibilityManager's culled meshes after
  each view, so one view's culling no longer hides meshes from the next
  view's shadows, GI or culling. The restore also runs on the first frame.
- Screen-space decals in split screen: each viewport uploads its decals into
  fresh buffer storage instead of overwriting what the previous view was
  still drawing from.
- A mesh decal created after the frame's 3D poses were updated stamps at
  the decal's real position instead of the origin.
- A GPUParticles3D whose `preprocess` (prewarm) reaches back before the
  scene started reports its live particles and keeps simulating once
  emission stops; its negative emission start read as never emitted.
- Clustered lighting no longer copies from an empty cell's storage.

## v0.13.0 (2026-10-17)

### Added
- Mesh decals are lit like the surface they sit on: a decal takes the same
  lights, sun cascades and shadows, GI and fog, in FORWARD and CLUSTERED
  lighting, on rigid and skinned meshes and on glass. Multiply and add decals,
  and decals on unlit surfaces, are drawn as before. A `CW_DECAL_UNLIT=1`
  debug variable forces the old unlit decal.

### Changed
- Changing a decal's `blend` rebuilds it, because a normal decal on a lit
  surface now carries a different material.
- An app whose lit decals use a program state missing from its table skips
  those draws, like any lit material: regenerate its table with
  `tools/programs.mjs`.

## v0.12.2 (2026-10-17)

### Fixed
- Mesh decals land on surfaces lit by clustered lights, cascades and GI.
  Decal3D mesh mode used to skip any mesh whose material carried a shading
  part, which is every lit material in CLUSTERED lighting. The decal itself is
  still drawn unlit, as in FORWARD lighting.
- Light3D energy runs to 100000 (it was clamped to 1000 with no sign), and a
  ranged property set outside its range now logs one warning per node and
  property.

## v0.12.1 (2026-10-17)

### Fixed
- The SDKs ship every module's generator extensions (`src/*/extensions`). The
  v0.12.0 SDK left out the water module's, so `tools/programs.mjs` could not
  capture Water3D program states against a prebuilt SDK.

### Changed
- CI runs the WebGPU tests in six shares, balanced by freshly measured test
  times (`tests/ci-times.json`); a run had grown to about an hour.

## v0.12.0 (2026-10-17)

### Added
- `cw_cloth_step_many`: steps a scene's cloths as one job each, and a cloth
  cost table in the physics guide.

### Changed
- GI is cheaper for the same picture: the G-buffer draws use a program of
  their own instead of the full lit one, and SSGI traces a half-resolution
  colour copy and a two-channel normal copy. On the 890M at 1280x720 (GL), a
  frame at Medium goes from 2.6 to 2.3 ms, at High from 4.5 to 4.2 ms, and at
  Ultra from 18.2 to 14.2 ms.
- The GPU guard test scales to the GPU it is pinned to, and the network test
  runs wasmcart-native players paced instead of uncapped.

### Fixed
- A reflection probe capture no longer leaves the sun's shadow maps drawn
  without the objects it hides from its capture: the GI pass redraws them
  after its renders, so a capture frame keeps every shadow.

## v0.11.1 (2026-10-16)

### Fixed
- The SDKs install `libcw_plmpeg`: the engine links the video decoder into
  every game, and v0.11.0's SDKs left it out, so game links failed with
  "cannot find -lcw_plmpeg".

## v0.11.0 (2026-10-16)

The largest release so far: lighting, global illumination, fog, water,
cloth, IK, world streaming and more.

### Added
- **Clustered lighting** (`cartwheel/lighting.h`, `cartwheel/froxel.h`):
  hundreds of omni and spot lights on GL and WebGPU, binned into r186
  ClusteredLighting's froxel cells on the job pool. Sample `night_street`
  (214 lights, four shadowed floodlights).
- **Cascaded sun shadows** and a **shadow atlas** for clustered lights.
  Sample `street_sun`. Clustered lights and cascades can keep
  auto-instancing (`LightingSettings.batching`).
- **Global illumination** (`cartwheel/gi.h`): reflection probes
  (`ReflectionProbe3D`), a light probe grid, and screen-space reflections and
  bounce light (PostProcess `ssr`, `ssgi`). Samples `gi_room`,
  `gi_probe_check`.
- **Volumetric fog**: a froxel grid for `HeightFog` (volumetric mode) and
  `FogVolume3D`, with light shafts through shadow tiles, on GL and WebGPU.
  Samples `fog_shafts`, `fog_valley`; per-preset costs in the 3D rendering
  guide.
- **Water** (`cartwheel/water.h`): `Water3D` with Gerstner waves, r186's
  planar reflection, refraction and flow, and `Buoyancy3D` for floating
  bodies. Sample `water_boat`; [water guide](docs/guides/water.md).
- **Decals on meshes**: `Decal3D` mesh mode clips decals onto meshes,
  skinned characters and glass. Sample `fx_mesh_decals`.
- **CSG block-out shapes** (`cartwheel/csg.h`): `CSGBox3D`, `CSGCylinder3D`,
  `CSGSphere3D` and `CSGCombiner3D`, baked by `cwcsg` with Manifold. Sample
  `csg_greybox`.
- **Cloth and ropes** (`cartwheel/cloth.h`): an XPBD solver beside Box3D,
  `Cloth3D` and `Rope3D` nodes, cloth that follows a bone. Sample
  `cloth_demo`.
- **Inverse kinematics** (`cartwheel/ik.h`): a pose layer between animation
  and skinning, deterministic solvers and skeleton modifier nodes; solves go
  to the job pool from 8 models up. Sample `anim_ik`.
- **World streaming** (`cartwheel/stream.h`): a world in cells that load and
  unload around the player, with terrain sets that stream with them. Sample
  `open_world` (a 16.4 km world); [streaming guide](docs/guides/streaming.md).
- **Background jobs** (`cw_job_done`); resource loads run as background jobs.
- **Resources**: lanes and priorities, background reads, non-blocking cancel,
  a residency cache, and packed resources compressed with zstd or lz4.
- **Video** (`cartwheel/video.h`): MPEG-1 cutscenes through pl_mpeg, YUV to
  RGB in a shader on GL and WebGPU, sound as a stream voice. Sample
  `video_cutscene`; [video guide](docs/guides/video.md).
- **Audio**: HRTF for headphones (KEMAR table, 64-tap SIMD FIR), a distance
  low-pass, and FDN reverb with reverb zones that follow the listener
  (`ReverbZone3D`).
- **Noise** (`cartwheel/noise.h`): FastNoiseLite as `cw_noise_*`,
  `gen://noise` textures and GLSL / WGSL ports checked against the CPU.
  Sample `noise_demo`; [noise guide](docs/guides/noise.md).
- **Shading parts**: several three.c generator extensions on one material.
- `cw_pass_texture_new` / `_free`: a CPU-made texture any pass program can
  sample.
- **Profiler**: zones on every engine phase, cloth steps and IK, with
  Chrome / Perfetto traces natively and from carts.
- Terrain under clustered lights and the sun's cascades.

### Changed
- A run that skips draws now fails (`render.skipped`, checked by
  `run-cart`): a missing program state can no longer pass a gate unnoticed.
- three.c v0.186.13 to v0.186.16.
- CI builds once and hands the native build to the test jobs; the gates are
  split over balanced jobs by measured time.

### Fixed
- Cart SDL2 builds copy `deps/sdl2` instead of linking it, so a worktree
  sharing a dependency checkout no longer applies the SDL patches to the
  shared tree.
- GI's SH projection writes all seven groups.
- Terrain3D's near patches draw again (three.c v0.186.16).

## v0.10.0 (2026-10-16)

### Added
- three.c v0.186.11: `PMREMGenerator.fromScene` options (size, position,
  render target), for reflection probes away from the origin.

### Fixed
- Android export gate: Enter is pressed once loading is done and the title
  takes input.

## v0.9.0 (2026-10-16)

### Added
- **Terrain** (`cartwheel/terrain.h`): heightmap data, CDLOD, Box3D
  collision, splat shading through one layer atlas, Low through Ultra
  quality, shadow casting, skirts at patch edges, and scatter layers with
  multi-part meshes. Sample `terrain_demo`;
  [terrain guide](docs/guides/terrain.md).
- Box3D height fields (`cw_heightfield3d`, `cw_shape3d_heightfield`).
- `tools/blender/export_terrain.py`: a Blender mesh to a Terrain3D heightmap
  and splat.
- The SDKs ship the engine's three.c generator extensions.

### Changed
- three.c v0.186.10: mipmapped array textures on WebGPU in compatibility
  mode.
- The build scripts and the exporter take a lock: one build of a tree at a
  time.

## v0.8.0 (2026-10-15)

### Added
- **Navigation** (`cartwheel/nav.h`): navmeshes, path queries, obstacles and
  crowds on Recast, Detour and DetourTileCache (pinned, with four
  determinism patches). Nodes `NavigationRegion3D`, `NavigationAgent3D`,
  `NavigationObstacle3D`. Samples `nav_demo`, `nav_perf`;
  [navigation guide](docs/guides/navigation.md).
- three.c v0.186.7 to v0.186.9: extension programs drawn at run time, shadow
  casters drawn with the material's extension, array and integer textures,
  and 16 textures per program on WebGPU.

### Fixed
- The WebGPU tonemap without a colour grade binds an empty LUT unit.

## v0.7.0 (2026-10-15)

### Added
- Graphics settings: render resolution, each setting on its own, and an Auto
  mode that holds a frame-time budget.

## v0.6.7 (2026-10-15)

### Fixed
- Runtime libraries (Dawn, ANGLE) are copied once per output directory before
  its apps link: two apps linking at once raced on the same files.

## v0.6.6 (2026-10-15)

### Fixed
- WebGPU windows ask SDL for no graphics API of their own (on macOS a
  flagless window was given GL).

## v0.6.5 (2026-10-15)

### Fixed
- WebGPU test runs on macOS: no Metal view on SDL's offscreen window.

## v0.6.3 (2026-10-15)

### Fixed
- Headless GL on macOS uses SDL's offscreen driver on EGL's default display
  when the driver cannot enumerate devices (ANGLE).

## v0.6.2 (2026-10-15)

### Fixed
- GL windows open without multisampling when the driver cannot make a
  multisampled surface.

## v0.6.1 (2026-10-15)

### Fixed
- macOS GL: SDL makes the GLES surface on a layer-backed view. Linux links
  GLES by its soname.

## v0.6.0 (2026-10-15)

### Added
- The game shell (`cartwheel/shell.h`): loading screen, title, player join,
  settings and pause around a game's play; [shipping guide](docs/shipping.md).

## v0.5.3 (2026-10-15)

### Added
- Dev carts that link in seconds, and a GPU-free `cwpack`.

### Changed
- SDKs are immutable: the release workflow refuses to replace an SDK a
  release already carries.

## v0.5.2 (2026-10-15)

### Fixed
- WebGPU on a window: an alpha mode the surface offers, and no start without
  a presentable surface format.

## v0.5.1 (2026-10-15)

### Fixed
- `bin/cwpack` in an SDK finds the SDK's Dawn, and `fetch-deps.sh` runs npm
  only in a wasmcart checkout.

## v0.5.0 (2026-10-15)

The first tagged release.

### Added
- A 2D and 3D game engine in C with native and wasmcart targets: scenes,
  nodes, 2D and 3D rendering (three.c, the three.js r186 API in C, on GLES 3
  and WebGPU), Box2D v3 and Box3D physics, one job pool, audio, input, text,
  UI, triggers, the debug channel and the cross-host gates.
- Prebuilt engine SDKs, one per target, built from a release tag.
- Split screen with shadow maps once a frame, an optional shared post chain
  and a hook before each view draws.
- GPU particles on WebGPU in one compute pass and one render pass for all
  systems.
- Post fusion on GL and WebGPU.
- Input scripts that drive pads 2 to 4; pads keep their players across
  hot-plug.
- `perf-frame` for another repository's apps (`CW_PROJECT_ROOT`).
- `tools/blender/render_views.py`: a model from six angles on one sheet,
  rendered headless.
- CI on Mesa's software renderers: native build, API and docs checks, GL and
  WebGPU gates, and carts.
