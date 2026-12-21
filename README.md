# Cartwheel Engine

[![CI](https://github.com/monteslu/cartwheel-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/monteslu/cartwheel-engine/actions/workflows/ci.yml)

An [MIT-licensed](LICENSE), open-source 2D and 3D game engine written in C for agent-first development. The same game source builds as a
native executable and as a [wasmcart](https://github.com/wasmcart/wasmcart)
cart (`.wasc`), a sandboxed WebAssembly game that runs in a browser, in Node,
in a native player and in RetroArch.

[Create a game on Windows, macOS or Linux](docs/sdk.md#create-a-game-with-a-desktop-sdk)
with a prebuilt SDK (v0.259.1 or later). Choose a 2D or 3D starter, run its first gameplay
test and package a WebAssembly cartridge.

[Porting from three.js to three.c for native games](docs/guides/threejs-to-native.md). Bring over a GLB, translate one interaction to C and replay it on a desktop build. Follow the Steam checklist to test a private beta.

[Explore Alpine Lake](docs/guides/water.md#explore-alpine-lake). Press Space to rise above the shallows and see how 1,700 procedural spruces reflect across the lake. Follow the guide to capture the six-second flight. [Read the sample](samples/alpine_lake/main.c).

[Compare metal finishes in Ribbon](docs/guides/rendering-3d.md#compare-metal-finishes), a rotating sculpture under procedural HDR lighting. [Read the sample](samples/ribbon/main.c) or run it with GL and WebGPU.

[Browse the documentation](docs/README.md) or [reproduce a missed jump](docs/guides/playtesting.md)
with a native CPU simulation. The same recording can drive a rendered game.

Use `./cw --help` or `./cw capabilities` to discover commands, schemas and performance targets.
For [one command](docs/guides/playtesting.md#look-up-one-command), run
`./cw test --help` or `./cw capabilities test` to get its options, defaults and plan fields.
Run `./cw capabilities test --schema` for JSON Schemas that check arguments and responses.
For a failed build, [review compiler edits](docs/guides/playtesting.md#review-compiler-edits)
in `diagnostics[].edits`. Use the [preview hashes and byte offsets](docs/guides/playtesting.md#verify-a-proposed-correction)
to check the files before saving a correction, then rerun the same command. On Linux,
[precompile common headers](docs/guides/playtesting.md#precompile-common-headers-for-edits)
to shorten the edit and verification cycle.
Use `./cw branch RUN FRAME INPUT.json --dry-run` to see the first changed
control and count affected frames before replaying a game.
When a command or flag is misspelled, check `suggestions` and follow `next.argv`
to open the relevant help before retrying.
When `./cw verify --all` fails, [find the first failed project test](docs/guides/playtesting.md#find-the-first-failed-project-test)
and diagnose its recording offline.
[Check command latency](docs/guides/playtesting.md#check-command-latency) with
`--elapsed-budget-ms 100` on a warm edit or each request in a persistent session.
The result keeps the recording even if the edit ran over budget.
When agents share a build directory, compare `compilation.lockMs` with
`compilation.ms` in the `cw dev` response to separate waiting from building.
Share [project defaults](docs/guides/playtesting.md#share-command-defaults-across-a-project) with `--config FILE` and check the configuration hash in each response.
An agent can build a game, play it with recorded input, explain a failure
and check a fix from the command line. [Start a project](#start-a-project),
[inspect a replay](#inspect-a-replay) or [compare agent workflows](#benchmark-agent-workflows).

## Start a project

[Start a standalone project](docs/guides/playtesting.md#create-and-verify-a-project)
with `./cw new ../launch-pad --template platformer_3d`. Run
`./cw test ../launch-pad/cw.json` to build it and verify a jump and pickup.
[Find a route](docs/guides/playtesting.md#search-a-new-project) with
`./cw explore ../launch-pad/explore.json --objective "jump and land" --minimize`.
Use `./cw verify --all ../launch-pad` for the suite and `./cw package ../launch-pad --all`
to build the configured exports. [Compare two builds](docs/guides/playtesting.md#package-and-check-a-build)
with `./cw verify out/second --against out/first` before publishing.

Using a [desktop SDK with the CLI](docs/sdk.md#playtest-an-sdk-game)?
Run `"$SDK/cw" capabilities` from your game directory to discover commands and the exact SDK revision.

[Run a quick CPU playtest](docs/guides/playtesting.md#test-a-gameplay-edit-quickly)
on Linux with `./cw dev cw.json`. [Linux SDKs](docs/sdk.md#playtest-an-sdk-game) include a prebuilt replay host, so only your game compiles. Add `--stdio` to test successive edits
through one driver. Standalone Linux x64 projects can also use
[`--tcc` for fast C edits](docs/guides/playtesting.md#try-tinycc-for-gameplay-edits).
On Linux x64 with GCC, both C replay modules can reuse the host’s C and math libraries to shorten each link.
With `--cases cases.json --jobs 4`, a single build
can run several seeds and input sequences in parallel. Check a recording
or a complete batch with `./cw verify RUN_DIR` for standalone parity.
For standalone source projects the CLI holds the native build lock through
the replay so a concurrent build cannot replace the game mid-test.

## Inspect a replay

[Check a replay plan](docs/guides/playtesting.md#validate-a-replay-plan) with
`./cw validate tests/playtests/jump.json`. See which inputs fit the frame
window and which axes the native player ignores before spending time on a build.

With a configured native build, run `./cw test tests/playtests/jump.json`.
If the game logs an error, [check the first diagnostic](docs/guides/playtesting.md#run-an-agent-playtest)
before interpreting the results.
Add [`--diagnose --minimize`](docs/guides/playtesting.md#diagnose-and-reduce-a-test-failure)
to get a failure trace and a verified smaller replay when inputs can be removed.
With a batch, [find a passing input change](docs/guides/playtesting.md#find-a-passing-input-change)
using `--repair-input --by-control` and replay the verified result.
The JSON result contains the recording directory. Use `./cw inspect DIR 168`
to examine a frame or `./cw capabilities` to discover the available commands.
[Follow a press through the game](docs/guides/playtesting.md#follow-input-through-one-frame)
with `./cw why DIR 168`. Check device events, UI handling, action bindings
and gameplay decisions alongside state changes.
[Follow the jump into the fall animation](docs/guides/playtesting.md#follow-a-decision-across-frames)
with `./cw why DIR 200 --from 168`. Check `held` to find when each
control took its current value, even before the selected range.
[Trace a delayed field change](docs/guides/playtesting.md#trace-a-delayed-field-change)
with `./cw why DIR 200 --field player.jumps --against OTHER_DIR`.
Agents can validate replies against `protocol.response` and use the
[failure recovery guide](docs/guides/playtesting.md#failure-recovery)
to select a diagnostic command or inspect the relevant evidence.
[Record and replay live edits](docs/guides/playtesting.md#record-and-replay-live-edits)
in a Linux source checkout. Save gameplay modules and scene edits, then
check the same commands and observations without rebuilding the game.
[Measure live edit latency](docs/guides/testing.md#cpu-simulation-and-c-iteration)
for the spinner and Platformer3D, including the swap and gameplay check.

[Diagnose a copied recording](docs/guides/playtesting.md#diagnose-a-recording-offline)
with `./cw diagnose FAILED_RUN --offline --against PASSING_RUN`. Find the first
different input, decision and gameplay field even after the original build is gone.
Long native recordings keep intervening decisions in a hashed
`decisions.jsonl` file. Copy the entire run directory to share the evidence.

[Check handler decisions](docs/guides/playtesting.md#verify-recorded-decisions)
with `./cw verify RUN --decisions`. Catch a click reaching a different widget
even when all observed fields still match.

[Reduce one failed recording](docs/guides/playtesting.md#isolate-controls-in-a-failed-recording)
with `./cw minimize FAILED_RUN --by-control`. Keep a reproducible failure
while removing unnecessary frames, buttons and axes from the input script.
On Linux, add `--timeline` to reuse unchanged frames between trials.
Two fresh runs confirm the smaller reproduction. Recordings from
`cw dev` and `cw dev --tcc` also support `minimize` and `explain` with
`--timeline` before the next rebuild.

[Explain a missed input](docs/guides/playtesting.md#explain-a-failure-with-a-passing-run)
with `./cw explain FAILED_RUN --against PASSING_RUN`. The result includes a
replayable plan and the first frame each observed field changed. Compare
`history.failed.atEdit` with `history.edited.atEdit` to see which widget
received a click, even when the assertion failed much later.
Use `--by-control` to isolate the relevant key, button or axis when several inputs change together.
Add `--save-removals` to replay each tested edit’s effect independently.
Use `--decisions` to verify that each replay follows the same handlers,
even when the recorded state alone would miss a routing change.
After editing the game, [retest the failed recording](docs/guides/playtesting.md#retest-a-repair)
with `./cw retest FAILED_RUN`. It checks the entire plan and repeats a passing run to confirm the result.
On Linux, use `./cw retest FAILED_RUN --dev` or send `{"retest":"FAILED_RUN"}`
to an open `cw dev --stdio` session. Run `./cw verify` on the result to check the standalone build.
For [multiple scenarios](docs/guides/playtesting.md#test-several-scenarios-per-edit),
use `./cw test PLAN --cases cases.json --jobs 4`. The CLI builds once and launches each CPU simulation
in a fresh game process. Pass the returned batch directory to `./cw retest` after a fix.

On Linux, `./cw timeline tests/playtests/jump.json` takes interactive JSON
requests for frame checkpoints and rewind. Use
[`advance`](docs/guides/playtesting.md#steer-a-live-game) to steer continuously
without forking a process for every input. Run a batch with
`./cw simulate tests/playtests/jump.json --cases tests/playtests/jump-cases.json --workers 2`.
[Preview the frame count](docs/guides/playtesting.md#budget-a-simulation-batch) with `--dry-run` or limit the work with `--max-frames 433`.
[Reuse simulation checkpoints](docs/guides/playtesting.md#reuse-simulation-checkpoints) across input batches with `--stdio` in place of `--cases FILE`.
[Inspect an early exit](docs/guides/playtesting.md#inspect-an-interrupted-simulation) offline or rerun the saved `failure.json` to reproduce it.
[Replay any branch](docs/guides/playtesting.md#replay-one-simulation-case) with `./cw replay BATCH --case 2` and inspect its full trace.
[Diagnose a failed branch](docs/guides/playtesting.md#diagnose-and-minimize-a-simulation-branch) with `cw diagnose BATCH --case 0 --offline --against-case 1` or reduce it with `cw minimize BATCH --case 0`.
[Find a passing input change](docs/guides/playtesting.md#find-and-verify-a-passing-input-change) with `cw explain BATCH --case 0 --by-control --save-removals`.
[Compare all branches across builds](docs/guides/playtesting.md#compare-simulation-branches-across-builds) with `cw verify` or confirm repairs with `cw retest`.
[Inspect saved branches offline](docs/guides/playtesting.md#inspect-a-simulation-batch-offline) or apply new rules to every branch with `cw check BATCH RULES.json`.

[Test a gameplay objective](docs/guides/playtesting.md#test-a-gameplay-objective)
with `cw test harbor --objective "press twice" --diagnose --minimize` after
`cw new harbor --template empty_3d`. The project supplies the available goals.
[Choose a named objective](docs/guides/playtesting.md#choose-a-named-objective)
with `./cw explore tests/explore/jump-objectives.json --objective "land a jump" --diagnose --minimize`.
A misspelled objective can return a validation command for a close match.
[Track a moving target](docs/guides/playtesting.md#track-a-moving-target)
with `equalsField` to search for routes where two live values stay within tolerance.
Correct the name and retry with the same output path.
The search records the inputs and checks eight consecutive frames on the ground.

[Discover controls](docs/guides/playtesting.md#read-controls-from-a-running-game)
with `./cw explore`. Read the bindings after menu setup and find a jump in one command.
[Try pairs](docs/guides/playtesting.md#discover-simultaneous-inputs) to
dive while swimming downstream in River Canyon.
[Check a suspected softlock](docs/guides/playtesting.md#inspect-an-action-at-a-stall)
with `./cw explore tests/explore/hidden-jump.json --diagnose`. Compare
the input decisions and state changes behind two apparently identical outcomes.
Add [`--refine-coverage`](docs/guides/playtesting.md#refine-coverage-after-a-stall)
to retry with narrower buckets wherever two controls produced different
values inside the same bucket.
[Catch stalled gameplay](docs/guides/playtesting.md#detect-stalled-gameplay) by setting a deadline for the next move, even while the clock keeps ticking.
[Validate generated positions](docs/guides/playtesting.md#validate-generated-positions)
with `./cw explore tests/explore/placements.json --jobs 4`. Check spawn
counts, bounds, spacing and obstacle clearance on each seed.
[Check routes to generated targets](docs/guides/playtesting.md#check-routes-to-generated-targets)
with `./cw explore tests/explore/arena-routes.json --jobs 4` or replay the
Tiles2D door closing with `./cw test tests/playtests/door-route.json`.
[Check for loops](docs/guides/playtesting.md#check-for-loops-between-states)
with `./cw explore tests/explore/cycle.json`. The search finds a two-state
loop and replays the longer input sequences that reach the goal.
[Search stalled routes in parallel](docs/guides/playtesting.md#search-for-a-way-out-of-a-stall)
with `./cw explore tests/explore/recovery.json --timeline --jobs 2`.
Inspect `recoveryWork` for skipped frames and fresh escape verification.
[Target one player](docs/guides/playtesting.md#target-a-player-in-an-array)
with `sim.hp[1]` in a search goal or replay assertion.
[Discover bindings and explore gameplay states](docs/guides/playtesting.md#discover-inputs-and-search-for-new-gameplay-states)
with `./cw actions` and `./cw explore`. Add `--by-control` to exploration to
simplify successful routes, recorded violations and [near misses](docs/guides/playtesting.md#simplify-a-near-miss). [Verify takeoff and a stable landing](docs/guides/playtesting.md#search-for-an-ordered-sequence)
with `./cw explore tests/explore/landing.json`. Each fresh candidate runs directly in
its own game process. The saved replay checks each stage. On Linux, add
`--timeline --jobs 3 --attempts 12` to [try actions in parallel](docs/guides/playtesting.md#try-actions-in-parallel)
with persistent CPU simulations. Use [`--diagnose --minimize`](docs/guides/playtesting.md#diagnose-a-search-in-one-command)
to get a reduced replay and see which goal conditions remain unmet.
[Check the search plan](docs/guides/playtesting.md#check-a-search-before-building)
with `./cw explore PLAN --validate --strict` before compiling.
[Search by numeric target](docs/guides/playtesting.md#guide-a-search-with-a-numeric-target)
with `./cw explore tests/explore/two-jumps.json`. The planner uses the
distance to the target range to break ties between routes.
[Compare near misses across builds](docs/guides/playtesting.md#compare-two-missed-goals) with `--against` on seeded searches.
Add [`--replay-baseline`](docs/guides/playtesting.md#replay-baseline-inputs-during-a-search) to catch a broken control even when the planner finds another way to win.
[Compare several goal fields](docs/guides/playtesting.md#compare-several-goal-fields)
with `./cw explore tests/explore/land-twice.json` to require a landing as well.
[Inspect a missed stage](docs/guides/playtesting.md#inspect-a-missed-stage)
to see unmet conditions, remaining frames and the closest observed approach.
[Compare search results](docs/guides/playtesting.md#compare-search-results-across-builds)
with `./cw explore PLAN.json --against out/before/report.json`. Track lost
and gained seeds, changed finish frames and different winning inputs.
[Locate a delayed or missing stage](docs/guides/playtesting.md#find-a-delayed-or-missing-stage)
even when the finish time stays the same.

[Reach the second platform](docs/guides/playtesting.md#reach-the-second-platform) with eight workers and replay the minimized inputs.
[Find a rocket start on five Jetski courses](docs/guides/testing.md#find-a-rocket-start-on-five-courses)
and compare the same race tick with idle and early throttle.
[Search generated layouts](docs/guides/playtesting.md#search-generated-layouts) in parallel with `./cw explore tests/explore/pickups.json --jobs 2`.
[Find where a multi-step search stalls](docs/guides/playtesting.md#find-the-stage-where-a-search-stalls)
with `./cw explore tests/explore/two-pickups.json --workers 4`.
[Guard intermediate deadlines](docs/guides/playtesting.md#fail-a-replay-that-catches-up-too-late)
on previous winning inputs with `--replay-baseline --max-stage-delay 1`
and limit extra time between successive objectives with `--max-segment-delay 1`.
[Check generated layouts across builds](docs/guides/playtesting.md#validate-generated-state-across-builds) with `--against`.
[Find routes on 2D grids and 3D navigation meshes](docs/guides/playtesting.md#find-a-path-using-scene-nodes)
by naming the character and a fixed or moving target in the search plan.
[Verify arrival](docs/guides/playtesting.md#verify-arrival-at-a-destination)
with `reach` and a required number of consecutive frames.
[Guide a search around a closed door](docs/guides/playtesting.md#guide-search-around-a-closed-door) with a navigation distance.
[Plan the return trip](docs/guides/playtesting.md#change-the-destination-after-each-stage)
with a different path distance for each stage and replay both arrivals.
For a missed numeric target, [replay the closest observed value](docs/guides/playtesting.md#replay-the-closest-observed-value).
On Linux, combine `--dev --timeline` to search with the gameplay module and
reuse checkpoints. [Verify the route in the standalone game](docs/guides/playtesting.md#search-after-a-gameplay-edit)
before testing on GL and WebGPU.
[Detect repeated rewards](docs/guides/playtesting.md#detect-repeated-rewards)
with `rewardLoops[].returnFields` to find recurring states and inspect each trip's gain.
[Group nearby positions](docs/guides/playtesting.md#distinguish-return-trips-from-forward-progress)
with `returnBuckets` to separate repeated visits from progress through a level.
[Catch repeated payouts during one visit](docs/guides/playtesting.md#detect-payouts-without-leaving-a-state)
with `"mode": "stay"` and limit the time between payouts with `within`.
[Subtract earned payments](docs/guides/playtesting.md#exclude-earned-payments)
with `rewardLoops[].flows` to flag only the unexplained surplus.
[Try new checks offline](docs/guides/playtesting.md#check-a-recording-against-new-rules)
with `./cw check RUN RULES.json` on an existing recording.
[Check gameplay over time](docs/guides/playtesting.md#check-gameplay-over-time) with deadlines, ordered steps, legal transitions, dwell times and cooldowns.
[Find timing violations during search](docs/guides/playtesting.md#find-timing-violations-during-search) and save a reduced input sequence for replay.
Use `cw check` or `cw simulate` with `--strict` to reject recordings that end with unfinished timing checks.
[Search for a way out of a suspected softlock](docs/guides/playtesting.md#search-for-a-way-out-of-a-stall)
and replay the exact inputs that worked. If the search runs out of trials, inspect the first untested continuation with `./cw test`. [Turn a search failure into a regression test](docs/guides/playtesting.md#retest-a-search-result)
with `./cw test out/search/failure/plan.json` after a fix.

Compare [bot difficulty and seeded routes](docs/guides/playtesting.md#compare-difficulty-across-seeds)
with `./cw balance`. Replay a loss from the saved plan.
[Measure a jump timing window](docs/guides/playtesting.md#measure-a-jump-timing-window)
with `./cw balance tests/playtests/jump-timing.json --jobs 4 --traces`.
Compare early and late inputs and replay both sides of each boundary.
[Run a bot tournament](docs/guides/playtesting.md#run-a-bot-tournament)
with `./cw balance tests/playtests/tournament.json --jobs 4`. Swap seats on
every seed and compare each strategy's wins with first-seat wins.
Try `tests/playtests/three-seats.json` to play every order at a three-player table.
[Find where players drop out](docs/guides/playtesting.md#find-where-players-drop-out)
with `./cw balance tests/playtests/stages.json --traces`. Compare stage times
on matched seeds and inspect a verified recording for each missed step.
[Find the first changed frame across seeds](docs/guides/playtesting.md#find-the-first-changed-frame-across-seeds)
with `--traces` on the baseline and `--against BASELINE/balance.json --strict`
on the next build, even if the winner stays the same.
[Rank changed fields](docs/guides/playtesting.md#rank-changed-fields-across-seeds)
and replay the start of the longest mismatch in each field.
[Check rewards and spending](docs/guides/playtesting.md#check-a-game-economy) against each frame’s balance change.

For standalone games, set `"project": "."` in a search plan or each balance variant plan beside `project.cwproj`. Both commands build the current game before testing.

[Check foot sliding](docs/guides/animation.md#measure-foot-sliding-in-a-recording) with `./cw stance RUN CONFIG`. [Measure lift and penetration](docs/guides/animation.md#check-feet-on-a-tilting-surface) relative to a tilting deck, even as it turns and moves.

## Inspect graphics and assets

[Explain subject visibility](docs/guides/playtesting.md#explain-subject-visibility)
with `./cw visibility CAPTURE /root/Room/Chrome`. Compare camera
obstruction, framing and outline contrast under different lighting.
[Locate a weak section of the outline](docs/guides/playtesting.md#locate-a-weak-section-of-the-outline)
with `--weak-gap 12` and see which lighting controls restore local contrast.
[Compare the same subject across GL and WebGPU](docs/guides/playtesting.md#compare-subject-visibility-across-backends)
with `--all --min-iou 0.99` to catch a disappearing or displaced mesh
at any sampled frame.
[Check visible area over time](docs/guides/playtesting.md#catch-a-subject-shrinking-or-disappearing)
with `--all --min-pixels 100 --max-pixel-drop 0.25`. This also works on
one backend and catches losses shared by both renderers.
[Diagnose a missing mesh](docs/guides/playtesting.md#diagnose-a-missing-mesh)
by checking the visibility flags on individual drawables and their parents.
[Identify adjacent objects](docs/guides/playtesting.md#find-which-object-blends-into-the-subject)
whose colors blend into a character or vehicle. Test a specific border
with `edgeAgainst`.
Use `minEdgeGapP10` to catch weak brightness contrast and
`minChannelGapP10` to check RGB separation along the same outline.

[Map GPU scene time by region](docs/guides/profiling.md#map-gpu-scene-time-by-region)
with `cw timing TRACE tiles --out DIR`. A native scan measures a stationary
view on GL or WebGPU and produces a labeled heatmap and JSON report.
Add `--against AFTER_TRACE` to [compare regions after an edit](docs/guides/profiling.md#compare-gpu-regions-after-an-edit)
using paired GPU measurements and a one-pixel control in each sweep.

[Explain a slow frame](docs/guides/profiling.md#explain-a-slow-frame) with
`./cw timing trace.json worst --budget-ms 16.7`. Add `--against after.json`
to check the same frame after an edit. [Compare stalls over the whole replay](docs/guides/profiling.md#compare-stalls-over-a-replay)
with `./cw timing trace.json stalls --against after.json`. Inspect `comparison.work`
to find the CPU zones and GPU passes that changed on late frames.
[Explain dynamic resolution changes](docs/guides/profiling.md#explain-dynamic-resolution-changes)
from the measured GPU cost, prior estimate and controller budget.

[Replay the native GL pacing benchmark](benchmarks/gl-pacing/README.md).
On a Radeon 780M, River Canyon's worst p99 across three offscreen runs
fell from 20.88 ms to 5.86 ms with identical captures.

[Profile a hardware target](docs/guides/playtesting.md#check-a-hardware-target) with `cw optimize --target rx7600`. Check the measured GPU, output resolution, quality and frame budget.
[Apply p95 and p99 limits to every run](docs/guides/playtesting.md#check-every-run-against-a-percentile-budget)
with `maxRunP95Ms` and `maxRunP99Ms`.
[Choose one build across GPUs](docs/guides/playtesting.md#choose-one-build-across-gpus)
with `./cw optimize matrix.json --matrix --against baseline`. Compare the same
binaries at each device's resolution and identify the tightest frame budget.
Set `requiredEvidence` in the matrix to require ordered timings, memory
measurements or visual checks across every build and device.
[Catch isolated stalls](docs/guides/playtesting.md#reject-isolated-stalls)
with `peakFrameMs` and `maxConsecutiveOverBudget` limits.
[Check frame pacing across runs](docs/guides/playtesting.md#check-frame-pacing-across-runs) for recurring hitches, excess time, sudden swings, regressions and browser delays.
[Explain the slowest measured frame](docs/guides/playtesting.md#explain-the-slowest-measured-frame)
with its phase times, render work and browser scheduling gaps.
[Limit render target memory](docs/guides/playtesting.md#limit-render-target-memory)
in the same measurement window with `peakTargetBytes`. Use
[`peakAssetBytes`](docs/guides/playtesting.md#limit-texture-and-geometry-memory)
to [find the largest textures and models](docs/guides/playtesting.md#find-the-largest-assets-at-a-memory-peak)
at the peak, even if the scene has since unloaded them.

[Import a reconstructed scan](docs/guides/resources.md#import-a-reconstructed-scan)
with `./cw scan model.ply --out out/scan`. Preserve vertex colors or an
atlas, normalize units, then audit the GLB or bake collision geometry.

[Track asset sources and licenses](docs/guides/resources.md#track-asset-sources-and-licenses)
with `./cw assets roots.txt --provenance provenance.json`. Check source
files, packed hashes and notices together during `./cw verify --all`
by passing the same flag.

[Inspect glTF texture mappings](docs/guides/resources.md#inspect-texture-mappings)
with `cw assets`. Check for unsupported material maps, missing UV channels,
zero texture scales and normal maps assigned to occlusion or metallic-roughness slots.
[Check material opacity](docs/guides/resources.md#check-material-opacity) to find
primitives hidden by their imported alpha settings.
Budget extra uploads when several slots sample different parts of an atlas.
Clearcoat normals can use UV1 independently of the base color on GLES and WebGPU.

[Expand glTF instance transforms](docs/guides/resources.md#expand-gltf-instance-transforms)
with `mesh.expand_instances` to share placements across rendering, height
fitting, collision and geometry streaming.

[Explore Wind Arch](docs/guides/streaming.md#stream-a-density-field).
Run `scripts/build.sh wind_arch` to build a sandstone arch in a mountain basin.
Track nearby detail as the camera moves through a 720-tick orbit.
Compare predictive terrain sampling and lighting with on-demand work using
`node tests/gate.mjs wind-arch-orbit --gpu both`. Then
[measure replacement costs](docs/guides/streaming.md#measure-replacement-costs)
across six matched orbits. [Compare frame intervals across three GPUs](docs/guides/streaming.md#wind-arch-timing-results).

[Inspect visible detail levels](docs/guides/playtesting.md#inspect-visible-detail-levels)
with `cw capture --views lod`. Set a maximum level per scene subtree and
probe a visible pixel on a mesh that exceeds it.

[Measure triangle rejection](docs/guides/playtesting.md#measure-triangle-rejection)
with `./cw capture --culling`. Compare the triangles that survive WebGPU
culling at matching frames while checking the images for missing geometry.

[Budget placed geometry](docs/guides/resources.md#budget-placed-geometry)
with `sceneTriangles` and `scenePrimitives`. Identify the mesh and node
behind an overrun and check the result on a rendered turntable.
[Compare costs at matching angles](docs/guides/resources.md#compare-rendering-costs-by-angle)
to catch extra draws even when every pixel matches.

[Audit the packed assets](docs/guides/resources.md#audit-a-game-pack) with
`./cw assets samples/gltf_scene/project/roots.txt`. Use [`--optimize`](docs/guides/resources.md#choose-a-smaller-verified-pack) to compare archive and mesh compression while verifying decoded model data and respecting size budgets. Add [`--turntable MODEL`](docs/guides/resources.md#inspect-a-model-from-every-side) for 12 full-resolution views, draw statistics and GPU timings on supported GL and WebGPU devices. Set preview limits for loaded resource bytes, draw calls, triangles, blank or clipped views and the slowest angle’s median GPU time. Use `meshBytes` to budget decoded geometry and `repairs` to see the largest contributors. Check collapsed UVs, zero-area triangles and mixed tangent signs at each LOD, plus normals, notices, texture dimensions, color space and size budgets. [Repair skewed tangents](docs/guides/resources.md#check-tangent-frames-for-normal-maps) during packing. [Generate missing UVs](docs/guides/resources.md#generate-missing-uvs) with xatlas. [Remove unused material resources](docs/guides/resources.md#remove-unused-material-resources) with `mesh.prune_unused` and compare all 12 views against a baseline using `--against DIR`. [Merge duplicate materials](docs/guides/resources.md#merge-duplicate-materials) and enforce a material budget. [Scale and ground static models](docs/guides/resources.md#fit-a-static-model-to-scene-units) with `mesh.height` and `mesh.ground`. [Bake static collision meshes](docs/guides/resources.md#bake-a-static-collision-mesh) from packed glTF levels and inspect their wireframe thumbnails. [Inspect animation clips](docs/guides/resources.md#inspect-animation-clips) for skipped tracks, invalid rotations and decoded keyframe costs. [Reduce linear keyframes](docs/guides/resources.md#reduce-linear-keyframes) with per-axis limits for translation and scale and an angular limit for rotations. [Check skin weights](docs/guides/resources.md#check-and-reduce-skin-weights) and optionally keep the four strongest joints per vertex with `mesh.reduce_skin`. [Check the 256-joint renderer limit and compact unused palette slots](docs/guides/resources.md#compact-joint-palettes) with `mesh.compact_skin`. [Fit editable ragdolls](docs/guides/animation.md#fit-capsules-from-a-skinned-model) to skinned characters with `--ragdoll MODEL --parts N` in source builds and [desktop SDKs with cwfit](docs/sdk.md#fit-a-ragdoll-in-a-desktop-sdk).

[Budget WebGPU texture memory](docs/guides/resources.md#budget-webgpu-texture-memory)
before rendering. Check BC7 and RGBA8 estimates, identify KTX2 fallback
reasons and measure texture and geometry costs separately on a turntable.

Core WebGPU now keeps eligible KTX2 material maps in BC7 on supported hardware. Compare loaded bytes with `CW_KTX2_TARGET=rgba8` on the same model and device.

[Reconstruct at display resolution](docs/guides/rendering-3d.md#temporal-upscaling) with motion vectors and full-size history while shading a smaller scene.

[Budget render targets](docs/guides/rendering-3d.md#render-target-budgets) and use `./cw budget` to find the first frame above the limit.

[Reject stale depth history](docs/guides/rendering-3d.md#reject-stale-depth-history) when a stationary object disappears between frames. [Reduce trails behind glass](docs/guides/rendering-3d.md#reduce-transparent-trails) with reactive masks.

[Inspect geometry detail](docs/guides/rendering-3d.md#visibility-culling-lod-and-impostors)
with `cw_visibility_get_stats`. The engine and three.c share the same per-view pixel scale. Find the mesh, chunk and level with the largest projected error in pixels. Pin silhouette edges and attachment points with `cw_procedural_lod_desc.vertex_locks`.

[Weather a surface](docs/guides/rendering-3d.md#weather-a-surface) with edge wear, dirt and rain. The [weathering sample](samples/weathering) blends grain across tile boundaries and fills low spots as rain builds.

[Set film thickness and glass absorption](docs/guides/rendering-3d.md#set-thin-film-and-glass-absorption) on mesh primitives. The [optics sample](samples/optics) shows how a coating shifts colour and how glass filters transmitted light.

[Shade hair cards](docs/guides/rendering-3d.md#shade-anisotropic-hair) with strand flow, a narrow glint and a softer dyed reflection.

[Brush fabric and velvet](docs/guides/rendering-3d.md#brush-fabric-and-velvet) with directional pile, sheen and painted fiber flow.

[Control subsurface scattering](docs/guides/rendering-3d.md#control-subsurface-scattering-by-thickness) with material thickness and RGB scatter distances from C or glTF.

[Blend material layers](docs/guides/rendering-3d.md#blend-material-layers) with `LayeredSurface3D`. Paint a second finish over a mesh and add fine normal detail under the same mask. Its alpha channel supplies [parallax occlusion](docs/guides/rendering-3d.md#recess-details-with-parallax-occlusion) for recessed details. Use [variation](docs/guides/rendering-3d.md#hide-repeats-in-a-material-layer) to break up repeating color and detail normals on large surfaces.

[Place reflection probes automatically](docs/guides/rendering-3d.md#place-reflection-probes-automatically) in a room or corridor. Track moving objects with `LightProbeRegion3D.reflections` and [cap the capture work per frame](docs/guides/rendering-3d.md#refresh-reflections-near-moving-objects). A scene edit replaces unfinished probe work while the last complete reflection stays visible.

[Reduce reflection light in tight corners](docs/guides/rendering-3d.md#reduce-reflection-light-in-tight-corners) with depth-aware specular occlusion.
[Reflect offscreen objects on a flat surface](docs/guides/rendering-3d.md#reflect-offscreen-objects-on-a-flat-surface) with a mirrored camera, screen-space hits and the existing probe lighting.
[Roughness filtering](docs/guides/rendering-3d.md#keep-reflections-on-the-same-finish) keeps reflections from bleeding across polished and matte floor panels.
[Temporal reflection filtering](docs/guides/rendering-3d.md#stabilize-reflections-during-camera-motion) reduces shimmer during slow camera pans. Set `PostProcess.ssr_history` to `0.8` to try it. Enable `ssr_object_motion` to track moving reflective surfaces.
[Hierarchical screen-space reflections](docs/guides/rendering-3d.md#hierarchical-screen-space-reflections) can accelerate long, densely sampled rays on GL and WebGPU.

[Fade reflections near each camera’s edge](docs/guides/rendering-3d.md#fade-reflections-at-the-edge-of-a-view) with `ssr_edge_fade`. Split-screen reflections sample their own view on GL and WebGPU.

[Mix probe capture resolutions](docs/guides/rendering-3d.md#mix-probe-capture-resolutions)
without recreating targets when lighting updates switch between grids.
Inspect `cw_gi_stats.grid_face_allocations` to catch unexpected churn.

[Reduce bounce light through walls](docs/guides/rendering-3d.md#reduce-bounce-light-through-walls).
Enable `depth_visibility` when a single probe grid spans two rooms.

[Blend bounce light at a doorway](docs/guides/rendering-3d.md#blend-bounce-light-at-a-doorway).
Set `blend_distance` on a bounded grid so each part of a moving character
picks up outdoor light as it crosses the threshold.

[Follow the camera with bounce light](docs/guides/rendering-3d.md#follow-the-camera-with-bounce-light).
Nested probe grids reuse overlapping illumination on the GPU and refresh
only the exposed strips as the camera travels. Those strips keep the
previous edge lighting until their captures arrive. Set
`follow_hysteresis` to keep camera bob from refreshing the same strip
on alternating frames.

[Track emissive materials](docs/guides/rendering-3d.md#track-emissive-materials) with
`LightProbeRegion3D`. A stationary neon sign can change the bounce light
on a wall and its reflection in a window when it switches off.

[Refresh local bounce lighting](docs/guides/rendering-3d.md#update-bounce-light-near-a-change) around moving lights. Attach `LightProbeRegion3D` to a door or glowing prop to update the places it leaves and enters. Prioritize the closest changed probe and [share a capture budget across rooms](docs/guides/rendering-3d.md#share-a-bounce-lighting-budget-across-rooms) with `cw_gi_set_grid_budget`.

On a graphics test host, [capture diagnostic images](docs/guides/playtesting.md#inspect-a-rendered-frame)
with `./cw capture`. [Identify a visible mesh and check its screen coverage](docs/guides/playtesting.md#identify-the-object-at-a-pixel) with `--views object_id`, including unlit geometry in River Canyon. Use `--views overdraw` to [find overlapping opaque geometry](docs/guides/playtesting.md#find-opaque-overdraw) and limit it with `maxOverdraw`. Use `--views light_count` to [inspect clustered lights per pixel](docs/guides/playtesting.md#inspect-clustered-lighting).
Use `--at 3,12,23` to inspect several frames in one playback per view and backend. Add `--limits FILE` to catch geometry spikes, shadow redraws and [dropped lights between screenshots](docs/guides/playtesting.md#catch-a-dropped-light-between-screenshots).
Use `--at violations` with limits to [save the first and worst frames automatically](docs/guides/playtesting.md#save-the-frames-that-exceed-a-budget).
[Verify triangle savings offline](docs/guides/playtesting.md#verify-triangle-savings-offline)
with `./cw budget CURRENT --against BASELINE --culling --min-gain 5`. Check
each sampled image for changed pixels and each GPU readback for regressions.

Compare rendering work offline with `./cw budget CURRENT --against BASELINE` to find the largest and longest changes in either direction.
Recheck saved frames offline with `./cw budget CAPTURE --limits FILE` to find the first breach, peak and number of frames over budget.
Combine `object_id` with either `overdraw` or `light_count` to [rank visible meshes and find the busiest 64 by 64 pixel region](docs/guides/playtesting.md#rank-visible-meshes-by-screen-work) with `./cw hotspots CAPTURE`. Compare a pixel with its surroundings using `./cw probe CAPTURE X Y`.
[Check surface color after reprojection](docs/guides/playtesting.md#check-color-after-reprojection) with `maxReprojectedChange`.
[Check motion vectors against visible objects](docs/guides/playtesting.md#check-motion-vectors-against-visible-objects) with `maxVelocityMismatch`.
For fast turns, [capture full-screen motion](docs/guides/playtesting.md#fast-motion-and-coverage) with `velocity_packed` and require `minVelocityCoverage`.
[Measure silhouette and color changes at LOD switches](docs/guides/playtesting.md#measure-lod-popping) with `maxLodPop`.
Check consecutive object masks for [alternating visible surfaces](docs/guides/playtesting.md#find-alternating-surfaces) with `maxObjectFlicker`.
Use [`flickerHold`](docs/guides/playtesting.md#find-shimmer-and-clipped-tones) to catch changes in color or object ID across repeated frames. Follow the four pixel probes to see which surfaces alternated.
Combine `object_id,material_id` to [identify a material slot and check visible texture bindings](docs/guides/playtesting.md#identify-the-material-at-a-pixel).
Use `--occluder PATH --views occluder_off` to [measure how much of a subject the foreground hides](docs/guides/playtesting.md#measure-camera-obstruction).
Use `--views bloom_off` to [measure glow and lost detail on individual materials](docs/guides/playtesting.md#measure-bloom-spread-and-lost-detail).
Use `--caster PATH --views caster_off` to [measure a mesh’s shadow gap on a named floor](docs/guides/playtesting.md#check-shadow-contact).
Use `--light PATH --views light_off,shadow_off,ssgi_off` to [measure how lighting affects the displayed image](docs/guides/playtesting.md#measure-lighting-at-a-pixel).
Use `./cw probe` to inspect a pixel offline, including roughness, metalness and diffuse color.
[Isolate text over detailed backgrounds](docs/guides/playtesting.md#isolate-text-over-detailed-backgrounds)
with `./cw capture PLAN --gpu both --labels FILE`. Check the actual lettering
even when the map underneath has sharp edges. Use [`strokeCheck`](docs/guides/playtesting.md#find-a-faint-digit-in-a-bright-score)
to locate a faint digit in an otherwise readable score. Compare with an
approved frame using [`glyphCheck`](docs/guides/playtesting.md#find-missing-or-clipped-lettering)
to spot clipped letters on 3D signs or a missing digit in the HUD.

[Check for disappearing subjects](docs/guides/playtesting.md#check-a-subject-against-a-moving-background)
in ordinary screenshots with `./cw visual` and a colour threshold per region.
Use [`./cw visual`](docs/guides/playtesting.md#check-screenshot-quality-and-motion) to catch [softened labels and covered markers](docs/guides/playtesting.md#check-labels-and-map-markers), motion trails, [shimmer and clipped highlights](docs/guides/playtesting.md#find-shimmer-and-clipped-tones) and [repeating scenery](docs/guides/playtesting.md#find-repeating-scenery) across the frame, including near the edges. The tiling checks also flag [small checkerboard patches](docs/guides/playtesting.md#find-small-checkerboard-patches) in stills and motion. Use `motifScales: [1, 2, 3, 4]` to compare repeated details at different sizes in stills and motion. Set `tilingWindows: [256, 512, 1024]` to look for widely spaced repeats near the edges of large captures. Use `tilingPlane` to [check a road or water surface in perspective](docs/guides/playtesting.md#check-tiling-in-perspective). Use [tracked corners](docs/guides/playtesting.md#follow-a-surface-through-camera-motion) to detect repeated motion as the camera pans. Scan a sequence in one invocation to reuse the FFT plans. [Follow a moving subject](docs/guides/playtesting.md#check-a-moving-subject) to check framing, contrast, saturation and sharpness. [Check mesh scale](docs/guides/playtesting.md#check-mesh-scale) in world units or relative to another visible mesh, even when the camera moves. [Trace findings to scene pixels](docs/guides/playtesting.md#trace-a-visual-issue-to-scene-pixels) with object and material IDs. Use `seams` to [locate texture cracks at different angles](docs/guides/playtesting.md#locate-texture-seams). Use `motifs` to find copies of a detailed patch at irregular intervals, including mirrored and quarter-turned copies. Use `motionTiling` for a repeating wave grid and `motionMotifs` for synchronized effects at irregular intervals. Both compare adjacent captures without a reference image.
[Check marker pixels](docs/guides/playtesting.md#check-marker-pixels) to catch missing city dots, obscured rims and incorrect team colors at the final display size.
[Very Low terrain](docs/guides/terrain.md) now varies ground detail without extra texture reads.
Compare [interleaved performance runs](docs/guides/playtesting.md#compare-build-performance) with `./cw optimize` and optional frame budgets. [Require matching visuals and a repeatable speedup](docs/guides/playtesting.md#require-a-visible-match-and-a-repeatable-speedup) with `--visual` and `--min-gain`. Use `--visual-at` and `--match-state` in the native profiler to check gameplay state at key frames.
Check [frame spikes](docs/guides/debug-channel.md) with `perf slow 120` and
compare [WebGPU meshlet culling](docs/guides/rendering-3d.md#webgpu-meshlet-culling)
with the default on the same recording. In static scenes, enable
`meshlet_occlusion` with `meshlet_culling` and `occlusion_cull` to test
hidden sections of large meshes against the depth pyramid.

## Benchmark agent workflows

[Verify a published report](docs/guides/testing.md#verify-a-published-benchmark-report)
with `node tools/agent-benchmark.mjs verify STUDY PROTOCOL REPORT.json`.
Recompute the scores and check the evidence for successes and failures offline.

[Prepare all 12 benchmark tasks](docs/guides/testing.md#freeze-benchmark-inputs)
with `node tools/agent-starters.mjs blanks bundle/starters cartwheel godot three bevy`.
Supply clean blank projects for the six build tasks. The command generates
the other six projects for each engine.

[Run the native forest benchmark](docs/guides/testing.md#run-the-native-forest)
on GL or WebGPU. Compare separate draws, default automatic instancing and
explicit instancing in the same 10,661-piece scene. Recompute all six
paired results offline with `node benchmarks/forest/check.mjs`.
[Run the same route in Godot](docs/guides/testing.md#run-the-godot-forest)
to check MultiMesh batching against individual mesh instances.
[Compare the four control runs](docs/guides/testing.md#reproduce-four-forest-controls) and inspect the raw frame times.

[Measure edit latency and test the same pickup bug](docs/guides/testing.md#compare-free-engine-workflows)
in Cartwheel Engine and Godot using the included CPU replay fixtures. For paired edits against Bevy or direct Three.js, pass `--bevy` or `--three` to `tools/agent-edit.mjs`. Paired reports separate time to the first
verified tick from total process time and include 95% bootstrap intervals. Check `complete` before using a report. Failed measurements retain the observed tick and exit status when available.

[Run Bevy gameplay controls](docs/guides/testing.md#compare-bevy-gameplay) across all twelve benchmark tasks, including [WebAssembly deployment](docs/guides/testing.md#grade-a-web-port), [forest optimization](docs/guides/testing.md#run-the-bevy-forest), [1080p rendering repairs](docs/guides/testing.md#grade-a-rendering-repair), a GPU-rendered race and a [live multiplayer match](docs/guides/testing.md#grade-a-multiplayer-arena) with Cartwheel Engine, Godot and Three.js.

[Compare direct Three.js](docs/guides/testing.md#compare-direct-threejs) with Cartwheel Engine and Godot on double jumps, eight-driver races, swimming, tabletop rules, procedural dungeons, projectile collisions, undo and replay repairs. Check a flickering sign at two distances, replay a web port after reload and test reconnects in a shared multiplayer match. [Measure a forest optimization](docs/guides/testing.md#run-the-threejs-forest) with five paired runs and separate 1080p captures.

[Compare the v0.266.0 Linux SDK and source checkout](benchmarks/edit-0.266.0/).
The SDK reached the first verified tick in under 100 ms on all 120 fresh-process edits.
The checkout did so on 57 of 60. Keeping the SDK session open brought the median to 34 ms.

[Inspect 60 paired edits against Godot 4.4, Godot 4.8 and Three.js](benchmarks/edit-0.241.0/).
[Inspect both 60-pair Bevy runs](benchmarks/edit-0.242.0/).
The v0.241.0 Linux SDK reached the first verified tick in under 100 ms on all
180 fresh-process edits in this test. Three.js had the lowest fresh-process
median. [See the earlier v0.180.0 timings](benchmarks/edit-0.180.0/) or
[prepare paired trials](docs/guides/testing.md#prepare-a-paired-agent-suite).
[Audit one attempt](docs/guides/testing.md#audit-one-attempt) with
`node tools/agent-suite.mjs audit GRADER_DIR` and
[verify the full suite](docs/guides/testing.md#verify-trial-evidence) before publishing results.

[Count matched trials that save both time and tokens](docs/guides/testing.md#compare-time-and-tokens-on-the-same-trial).
[Schedule 12 tasks across two to seven engines](docs/guides/testing.md#run-the-extended-agent-benchmark).
[Freeze benchmark inputs](docs/guides/testing.md#freeze-benchmark-inputs)
and stage only the assigned project and prompt in each agent workspace.
[Estimate session time, tokens and tool calls](docs/guides/testing.md#budget-a-benchmark-study)
before scheduling 3 to 100 trials per task.
[Review captures without engine labels](docs/guides/testing.md#review-captures-without-engine-labels) and check the grades against the original evidence.
[Review motion offline](docs/guides/testing.md#review-motion-offline) with a frame slider, full-resolution playback and checks for frozen frames.
[Require motion in specific regions](docs/guides/testing.md#require-movement-inside-the-playfield)
so an animated HUD cannot hide a frozen playfield. Set `maxReturnPixels`
to catch a scene that alternates between two images.
[Check a distinctive colour on every frame](docs/guides/testing.md#check-that-a-subject-stays-visible)
with `presence` to find missing subjects even when the background moves.
[Check tabletop readability](docs/guides/testing.md#grade-a-tabletop-game)
by comparing occupied cells against empty boards and matching both blind readings to the replay.
[Count time and tokens spent on failures](docs/guides/testing.md#count-the-cost-of-unsuccessful-attempts)
and inspect paired intervals for acceptance rates, scores and cost per success.
[Check whether one task decides the result](docs/guides/testing.md#check-whether-one-task-decides-the-result)
by comparing scores with each task omitted in turn. Use `byTask` to find missed checks,
budget overruns and the IDs of failed attempts. The scorer
checks the saved observations for each accepted attempt. If evidence fails
validation, the scorer exits with status 1 and writes the reason to stderr.

| Task | Evidence |
| --- | --- |
| [Double jump](docs/guides/testing.md#grade-a-double-jump) and [racing](docs/guides/testing.md#grade-a-one-lap-race) | Extra jump attempts and eight stuck-driver controls |
| [Rendering repair](docs/guides/testing.md#grade-a-rendering-repair) | Compare a flickering station sign at two distances in Cartwheel Engine and Godot |
| [Multiplayer arena](docs/guides/testing.md#grade-a-multiplayer-arena) | Four players, one spectator and a forced reconnect, including mixed C and Godot clients |
| [Browser port](docs/guides/testing.md#grade-a-web-port) | Native gameplay, keyboard input, layout and reload behavior |
| [Swimming](docs/guides/testing.md#grade-a-swimming-course) | Moving waves, submerged gate and dry-land control |
| [Optimization](docs/guides/testing.md#grade-an-optimization) | Five paired runs, raw frame intervals, matched gameplay and images |
| [Replay repair](docs/guides/testing.md#grade-a-replay-repair) | A known-good recording and two held-out routes |
| [Collision](docs/guides/testing.md#grade-a-collision-repair) | Thin walls, contact position and grazing shots |
| [Undo](docs/guides/testing.md#grade-an-undo-feature) | Independent player histories and two legacy saves |
| [Tabletop](docs/guides/testing.md#grade-a-tabletop-game) | All 28 winning lines for each player and two camera angles |
| [Dungeon](docs/guides/testing.md#grade-an-autonomous-dungeon-run) | Replay the bot's moves on unseen maps and try to escape without a key |

## Engine features

- SDL2 for windows, input and audio (wasmcart-sdl2 inside carts).
- [three.c](https://github.com/monteslu/three.c), the three.js r187 API in C,
  for 3D rendering on GLES 3.0 / WebGL 2 and on WebGPU.
- [Box2D v3](https://github.com/erincatto/box2d) and
  [Box3D](https://github.com/erincatto/box3d) for physics.
- One job pool for physics, culling, animation, particles and asset decoding:
  pthreads natively, wasi-threads in a cart.
- stb_truetype and kb_text_shape for text, shaping and bidi.

What it does, beyond the basics of scenes, nodes, input, audio, text and UI
(each in a guide under `docs/guides/`):

- 3D lighting: hundreds of clustered omni and spot lights, a shadow atlas,
  [cutout shadows](docs/guides/rendering-3d.md#cutout-shadows) for leaves and fences,
  [fractional shadows](docs/guides/rendering-3d.md#fractional-shadows) for translucent and fading meshes,
  shadows that follow wind and [bending grass](docs/guides/terrain.md),
  [stabilized sun cascades](docs/guides/rendering-3d.md#stabilize-cascades-during-camera-motion) with [contact hardening and adjustable filter quality](docs/guides/rendering-3d.md#contact-hardening-sun-shadows), [screen-space contact shadows](docs/guides/rendering-3d.md#screen-space-contact-shadows), lightmaps.
- Global illumination with reflection probes,
  [room-sized and fallback bounce light grids](docs/guides/rendering-3d.md#separate-bounce-light-between-rooms)
  and screen-space reflections and [bounce light that preserves thin foreground details](docs/guides/rendering-3d.md#preserve-thin-foreground-details).
- [Moving weather fronts](docs/guides/rendering-3d.md#moving-weather-fronts) with rain, snow, hail, lightning, humidity-driven fog and ground wetness.
- [Volumetric clouds and moving shadows](docs/guides/rendering-3d.md#volumetric-clouds), volumetric fog and light shafts, height fog, [date-driven sun and moon](docs/guides/rendering-3d.md#date-driven-sun-and-moon), post effects, GPU
  particles, decals on surfaces and meshes.
- Terrain (CDLOD, splat layers, [procedural forests](docs/guides/terrain.md#procedural-forests), [branch motion](docs/guides/terrain.md#branch-motion), [seasonal foliage and wind](docs/guides/terrain.md#seasons-and-wind), [GPU foliage placement](docs/guides/terrain.md#webgpu-placement), collision), [water with seeded FFT oceans](docs/guides/water.md#spectral-oceans),
  reflection, [refraction on lower presets](docs/guides/water.md#keeping-submerged-objects-visible), [depth-aware ripples](docs/guides/water.md#shallow-ripples-and-breakers),
  [moving river obstacles with overlapping hulls](docs/guides/water.md#moving-river-obstacles), [waterfall spray and mist](docs/guides/water.md#waterfall-spray-and-mist), [propeller wash](docs/guides/water.md#propeller-wash) and [directional hull drag](docs/guides/water.md#directional-hull-drag) with current-relative wakes, [dynamic world partitions](docs/guides/streaming.md#dynamic-world-partitions),
  [predictive loading](docs/guides/streaming.md#predictive-loading),
  [spectator cameras that load scenery without activating gameplay](docs/guides/streaming.md#load-scenery-for-a-spectator),
  [paged static meshes](docs/guides/streaming.md#stream-a-static-mesh),
  [shared geometry for static GLB scenes](docs/guides/streaming.md#stream-a-static-glb-scene),
  [spatial batching for repeated models](docs/guides/streaming.md#batch-nearby-copies),
  [shared camera budgets and preloading before cuts](docs/guides/streaming.md#share-mesh-pages-across-cameras) and
  [virtual textures](docs/guides/streaming.md#stream-a-color-texture) with a [shared atlas for zooms and camera pans](docs/guides/streaming.md#share-a-texture-atlas-across-views).
  [Plan large texture packs](docs/guides/streaming.md#plan-and-pack-large-virtual-textures) with `cw texture` to check file sizes before writing tiles.
  [Check a geometry budget](docs/guides/streaming.md#check-a-geometry-budget) with `cw geometry` to size coarse meshes and detail pages before packing a GLB scene. Try [boundary splits](docs/guides/streaming.md#reduce-locked-borders) when locked vertices keep the coarse mesh large.
  [Measure stream traversal](docs/guides/streaming.md#traverse-a-large-mesh) on 100 or 200 million unique triangles with and without detail loading.
  [Separate GPU time from streaming](docs/guides/streaming.md#separate-gpu-work-from-streaming) with frame-matched timer results.
  [Count selected triangles](docs/guides/streaming.md#count-selected-triangles) across all placements in constant time.
  [Reduce repeated mesh loads](docs/guides/streaming.md#keep-detail-near-a-threshold)
  when a moving camera repeatedly crosses a detail threshold.
- Animation with skinning, tweens, inverse kinematics, cloth, ropes and
  [motion vectors for morph targets and changing instance pools](docs/guides/rendering-3d.md#motion-vectors).
  [Track CPU vertex animation](docs/guides/rendering-3d.md#track-cpu-vertex-animation)
  for cloth, ropes and groups of instances that share a changing shape.
- Navigation: navmeshes, paths, obstacles and crowds (Recast and Detour).
- [Shader warmup budgets](docs/guides/rendering-3d.md#shader-warmup-budgets) spread compilation across loading frames on GL and WebGPU.
- [Native GL program caching](docs/guides/rendering-3d.md#native-gl-program-cache) lets agents reuse compiled materials and post effects across runs.
- CSG block-out shapes for greyboxing levels.
- 3D audio with HRTF and reverb zones; MPEG-1 video cutscenes.
- Noise on the CPU and GPU, background jobs and streamed, compressed
  resources.
- [Select a regional relay](docs/guides/networking.md#deploy-and-select-a-regional-relay) by deployment, mode, capacity and response time. Drain an instance while active games finish.
- [Run the spatial relay from any SDK](docs/sdk.md#run-a-spatial-relay). Request [compact groups](docs/guides/networking.md#compact-groups) with `?batch=2` to share headers across same-size updates.
- [Check authoritative simulation latency](docs/guides/networking.md#check-authoritative-simulation-latency)
  across three 512-player trials. Limit p99 state age, rule time and delivery on each run.
- [Check arena tail latency](docs/guides/networking.md#check-arena-tail-latency) with recorded 32, 128, 512 and 1,024-player games.
- [Budget relay CPU and p99 latency](docs/guides/networking.md#budget-relay-cpu-and-tail-latency) with three recorded 5,000-client loopback trials.
- [Multiplayer load tests](docs/guides/networking.md#measure-delivery-latency) report delivery latency, bandwidth and CPU use in a shared world with up to 5,000 scripted clients on loopback. [Compare batched updates](docs/guides/networking.md#measure-crowded-cells) in a crowded cell.
- [Measure authoritative state age](docs/guides/networking.md#measure-authoritative-input-under-sustained-load) with paced input. Check delivery to every player and set limits for stale state and superseded commands.
- [Test rollback over local UDP](docs/guides/networking.md#run-rollback-over-local-udp) with one process per player. Check every connection and budget real elapsed time until all players confirm an input.
- [Tune rollback delay and prediction](docs/guides/networking.md#tune-rollback-delay-and-prediction) with `./cw netbench PLAN --tune 0/16,0/24,2/16`. Choose the lowest input delay that passes your stall, CPU and memory limits.
- [Measure eight-player rollback](docs/guides/networking.md#measure-rollback-cost-and-input-delay) with `./cw netbench`. Compare input delay, correction cost and bandwidth under [seeded latency, jitter, loss and duplication](docs/guides/networking.md#simulate-network-conditions). Check each confirmed tick against local play.
- [Run multiplayer checks from a plan](docs/guides/networking.md#run-multiplayer-checks-from-a-plan) with `./cw netbench`. Compare live trials and recheck stored results offline with new budgets.
- [Check movement and scoring under load](docs/guides/networking.md#check-movement-and-scoring-under-load) with `node tools/bench-arena.mjs 32 24`. Verify every player's view after each move. [Set limits on move latency, simulation time and relay memory](docs/guides/networking.md#limit-pickup-race-costs).
- [Split simulated clients across threads](docs/guides/networking.md#split-simulated-clients-across-threads) in one authoritative room. Compare state age, CPU and memory use with up to 1,024 clients on loopback.
- [Share authoritative updates in dense cells](docs/guides/networking.md#share-authoritative-updates-in-dense-cells) and compare relay and client CPU costs with 512 players.
- [WebTransport experiment](docs/guides/networking.md#test-webtransport-packet-sizes) checks browser datagram limits, stream fallback and recovery after a dropped packet.
- [Find the first rollback difference](docs/guides/networking.md#find-the-first-rollback-difference) with `./cw desync LEFT.jsonl RIGHT.jsonl`. Compare confirmed inputs, predictions and individual node properties offline. [Replay the session](docs/guides/networking.md#replay-a-multiplayer-session-offline) from a compact recording with `cw netreplay`. [Seek and branch a replay](docs/guides/networking.md#seek-and-branch-a-multiplayer-replay) to test another decision by one player. [Search alternative inputs](docs/guides/networking.md#search-alternative-multiplayer-inputs) with `cw netsearch`, [check intermediate match states](docs/guides/networking.md#check-intermediate-match-states) and verify the best outcome from tick zero.
- [Reliable transfers](docs/guides/networking.md#large-game-messages) send up to 1 MiB per message. Keep a level change in order with game events or [stream a snapshot in the background](docs/guides/networking.md#background-transfers) while gameplay continues. [Pace snapshots on a slow uplink](docs/guides/networking.md#pace-snapshots-on-a-slow-uplink) and measure congestion with a bounded upload queue. [Resume a partial transfer](docs/guides/networking.md#resume-a-partial-transfer) after reconnecting.
- [Orbital Dispatch](docs/guides/networking.md#orbital-dispatch) demonstrates host-controlled ownership, RPCs and scene replication over a simulated lossy link. Run `./cw test tests/playtests/dispatch.json` after building `net_dispatch`. Use [`./cw drift RUN host.owner pilot.owner`](docs/guides/playtesting.md#measure-disagreement-in-a-recording) to see how long each ownership transfer can take. The replay limits consecutive mismatches and checks exact agreement at home.
- [Rollback networking](docs/guides/networking.md) with 2D and 3D rigid body snapshots, [ticket-based match recovery after a dropped connection](docs/guides/networking.md#reconnect-a-rollback-player), native and wasmcart players in one WebSocket room, [matchmaking and ready checks](docs/guides/networking.md#matchmaking-and-ready-checks), transferable ownership of spawned nodes, [server-authoritative gameplay](docs/guides/networking.md#server-authoritative-worlds), spatial filtering, [grouped updates](docs/guides/networking.md#group-spatial-updates), snapshot deltas, reconnects and [read-only spectators](docs/guides/networking.md#watch-a-spatial-world) for large multiplayer worlds, localization and accessibility, a profiler with
  Perfetto traces, [dynamic resolution](docs/guides/rendering-3d.md#dynamic-resolution), graphics presets with an Auto mode that holds a budget,
  and a game shell (title, player join, settings, pause).
- Button prompts: a game names the action (`"{jump}: hop a gap"`) and the
  engine draws the button, key or touch control of the device each player
  holds, as vector glyphs with no maker's letters or colours; a check
  (`tools/check-prompts.mjs`, shipped in the SDK) fails text that names
  buttons.

What changed in each release is in [CHANGELOG.md](CHANGELOG.md).

Games are written in C against the headers in `include/cartwheel/`, which
double as the API documentation. Scenes, project settings, input maps and
themes are plain text files.

## Example games

Two small games live here: `games/platformer3d`, a 3D platformer built
from scene files, and `games/action2d`, a top-down 2D action game. The full
games are in
[cartwheel-examples](https://github.com/monteslu/cartwheel-examples):
BikeMesa (downhill bikes), BomberDude (an arena bomber), derby (a demolition
derby), pugball (soccer with jet-pack pugs) and spout (a spider climbing a
rain spout). They build against a pinned version of this engine and have
their own gates.

cartwheel is MIT licensed (see [LICENSE](LICENSE)). Dependencies keep their
own licenses; fonts and models used by the samples and games are listed with
their licenses next to them (`CREDITS`, `CREDITS.txt`, `*-OFL.txt`).

## Targets

| Target | How it is built | State |
|---|---|---|
| Linux x64 | `scripts/build.sh`, or the `linux-x64` export (tarball and AppImage) | built and run |
| Linux arm64 | the `linux-arm64` export, natively on an arm64 machine or cross-compiled | built and run (CI, arm64 runner) |
| Windows x64 | the `windows-x64` export, cross-compiled from Linux with llvm-mingw | built; run in CI on a Windows runner |
| macOS arm64 | the `macos` export, on a Mac with Xcode's clang | built; run in CI on a macOS runner; signed ad hoc, not notarized |
| macOS x64 | the `macos-x64` SDK (development on an Intel Mac); packages for Intel Macs are not exported yet | built and run by the SDK workflow on an Intel macOS runner |
| Android arm64 | the `android-arm64` export (NDK, Gradle) | built; run on the Android emulator |
| Web | the `web` export: a static site around the wasmcart web player | built and run in Chromium |
| wasmcart | `scripts/build.sh` (see below) | built and run on the wasmcart hosts listed below |

Native builds render with WebGPU through Dawn
([native-dawn](https://github.com/monteslu/native-dawn): Vulkan on Linux and
Android, Direct3D 12 on Windows, Metal on macOS) and fall back to OpenGL ES
3.0 when WebGPU does not start: the system's GLES on Linux and Android, ANGLE
on Windows (Direct3D 11) and macOS (Metal), from
[native-gles](https://github.com/monteslu/native-gles)' releases. An exported
game picks WebGPU itself; a development build renders with GL unless
`CW_GPU=webgpu`. iOS is an Xcode project kit, not built yet. Exports are
covered in [docs/export.md](docs/export.md).

Each release also carries prebuilt SDKs, one per target: a game builds
against the SDK and compiles only its own code
([docs/sdk.md](docs/sdk.md)). A game is developed with them (built and run
natively, built as a cart, checked) on Linux x64, Linux arm64, macOS on Apple
silicon, macOS on Intel and Windows x64 (in Git Bash), and every one of those
hosts builds the same `.wasc`, byte for byte ([docs/sdk.md](docs/sdk.md),
"Development hosts"). The engine itself builds from source on Linux. [docs/shipping.md](docs/shipping.md) goes
from a game repository to published builds for every platform, and
[cartwheel-starter](https://github.com/monteslu/cartwheel-starter) is a
template repository with all of it set up.

Before tagging a visual update, [compare the packaged launcher art](docs/shipping.md#compare-launcher-art-before-tagging)
with `./cw art out/game.wasc --against previous/game.wasc --require-new screenshots`.
The report identifies reused images even when the filenames change.

## Repository layout

| Path | Contents |
|---|---|
| `include/cartwheel/*.h` | the public API, one header per module; the header comments are the reference |
| `src/<module>/` | the engine; `src/platform/` is the only code that touches SDL or wasmcart |
| `samples/<name>/` | small apps, one feature each; each one has gates |
| `games/<name>/` | two small games, platformer3d and action2d, each with its own gates (larger games are in [cartwheel-examples](https://github.com/monteslu/cartwheel-examples)) |
| `editor/` | the editor, itself a cartwheel app (work on it is paused; its API is unstable) |
| `editor/templates/` | project skeletons: empty 2D and 3D projects and two small platformers |
| `tests/` | `gates.json` (every gate), `gate.mjs` (the gate runner), `unit/` (unit suites), scripted gates (`*.mjs`), input scripts (`*.json`) |
| `tools/` | `run-cart.mjs` (run any app on any host), `cwproject.mjs` (build a project), `cwexport.mjs` (exports), `cwpack` (asset packer), `cwhot` (C hot reload), `cwbake` (lightmaps), `programs.mjs` (three.c program tables), `gen-api.mjs` and `gen-docs.mjs` |
| `docs/` | guides, tutorials, `CONVENTIONS.md`, and the generated `api.json`, `nodes.json` and `editor_api.json` |
| `cmake/` | the cart toolchain, dependency setup, program tables, export toolchains |
| `scripts/` | `deps.lock` (every dependency, pinned), `fetch-deps.sh`, `build.sh` |
| `patches/<dep>/` | patches applied to a dependency after it is fetched |
| `deps/`, `build/`, `out/` | fetched dependencies, build trees and test output (all gitignored) |

## Build

Requirements (Linux): cmake, ninja, a C17 compiler, SDL2, EGL and GLESv2
development packages, Node.js, curl and unzip.

```sh
scripts/fetch-deps.sh    # every dependency in scripts/deps.lock, into deps/ (WASI_SDK=... reuses an existing wasi-sdk)
scripts/build.sh         # build/native and build/cart-wgpu
```

`TARGETS="native"` (or `cart-wgpu`) builds one tree, `BUILD_TYPE=Debug`
makes a debug build and `NINJA_JOBS=4` caps ninja's parallel jobs. The script runs cmake and ninja; to
build one target, run ninja yourself:

```sh
ninja -C build/native hello              # one native app: build/native/samples/hello
ninja -C build/cart-wgpu hello           # one cart: build/cart-wgpu/carts/hello.wasc
```

Native apps land in `build/native/samples/<app>`, `build/native/games/<app>`,
`build/native/tests/unit/<app>` and `build/native/editor/<app>`.

## Building wasmcart carts

Every app (sample, game, unit suite) is also a cart: one cart, the dual
GL + WebGPU one, `build/cart-wgpu/carts/<app>.wasc`, built with wasi-sdk. It
imports both APIs and renders with WebGPU where the host offers it, GL
otherwise, so the same cart tests both backends: run it on a GL host (romdev
`wgpu:false`, a browser without WebGPU, wasmcart-native with
`WASMCART_NO_WGPU=1`, wasmcart-libretro) for GL. Every cart is this one. The
cart build needs `deps/wasmcart-wgpu` and `deps/emdawnwebgpu` (`fetch-deps.sh`
fetches both) and packs assets with the native tree's
`build/native/tools/cwpack/cwpack`, so build native first. Every app, the
editor included, draws through the engine and gets the dual cart; no app can
opt out.

```sh
scripts/build.sh
npx wasmcart build/cart-wgpu/carts/showcase.wasc
```

The SDK uses wasmcart 0.47.3. The packer flags missing launcher metadata
and art. [Check the packed cart](docs/shipping.md#check-the-cart-before-release)
before publishing.

Hosts that run them:

- [wasmcart](https://github.com/wasmcart/wasmcart): the web player and the
  Node player (`npx wasmcart <cart>.wasc`).
- [wasmcart-native](https://github.com/wasmcart/wasmcart-native): a native
  player (`wasmcart-run`).
- [wasmcart-libretro](https://github.com/wasmcart/wasmcart-libretro): a
  libretro core for RetroArch. On Linux a dual cart runs on WebGPU there, on
  a core device from v0.15.0 on; elsewhere it runs the GL path.

## Running and testing

[Measure cart startup in Chromium](docs/guides/testing.md#measure-browser-startup-and-first-gameplay-response)
with `node tools/bench-startup.mjs --app hello --input tests/hello-startup.json --field x --out hello-start.json`.
The benchmark checks when a control changes gameplay, even if a loading screen appears first.
Add `--profile-calls` to identify browser graphics calls that hold up the busiest startup frame.
For [captures at the same gameplay tick](docs/guides/testing.md#capture-a-gameplay-tick-after-loading), run Chromium with `--until-tick 24 --frames 90`.

Run any app on any host with the same frame count and input script:

```sh
node tools/run-cart.mjs --host native --app hello --frames 120 --shot out/hello.png --state out/hello.json
node tools/run-cart.mjs --host chromium --app hello --frames 120 --input tests/hello-input.json
```

Hosts: `native` (the native build), `chromium` (the cart in wasmcart's web
player in headless Chromium), `wcnative` (wasmcart-native's player, built
beside this checkout or named by `CW_WCNATIVE`), `romdev` (a
[romdev](https://github.com/monteslu/romdev) server on 127.0.0.1:7331).
Use romdev v0.163.0 or newer for [isolated test saves](docs/guides/testing.md#on-romdev-alone).
A previous play session's settings can otherwise change a replay.

A **gate** runs an app on every host and checks that each one matches the
native run: frames within a pixel bound, and named debug state exactly. Each
gate also runs a control that must fail. Gates are listed in
`tests/gates.json`; unit suites (`tests/unit/test_*.c`) are apps with gates
named `unit-*`.

```sh
node tests/gate.mjs unit-core unit-scene --hosts native   # some gates, native only
node tests/gate.mjs                                       # every gate on every host
node tests/gate.mjs --gpu webgpu                          # the WebGPU gates
node tests/all.mjs                                        # everything, including the scripted gates
```

Local hardware rendering tests are pinned to one GPU and run without access to the desktop. Before
the first run, name the test GPU in `~/.config/cartwheel/chromium-gpu` (its
PCI address, from `lspci -D`) and a word of its name in
`~/.config/cartwheel/wgpu-adapter`; the sandbox needs bubblewrap (`bwrap`).
Pull requests run CPU simulation, unit gates and selected graphics checks.
`CW_TEST_GPU=software node tests/ci.mjs` runs the full nightly set of
native gates on Mesa's software renderers. Use `--list` to inspect it first.
[docs/guides/testing.md](docs/guides/testing.md) has the details.

## Docs and API reference

[Search the offline manual](docs/guides/playtesting.md#look-up-a-working-example)
with `./cw docs 'search:waterfall spray'`. Use `./cw docs node:Water3D.position`
to see the property type, default and declaring node. Follow `next.argv`
for more search results or inspect `suggestions` after a spelling error.

- `include/cartwheel/*.h`: the API reference. Every public function says what
  it does, what it costs and who owns what.
- `docs/api.json`, `docs/nodes.json`, `docs/editor_api.json`: the headers and
  node types as data (`node tools/gen-api.mjs` regenerates them;
  `node tools/gen-api.mjs --check` fails on an undocumented function).
- `docs/guides/` and `docs/tutorials/`: start with
  [overview](docs/guides/overview.md) and
  [getting started](docs/guides/getting-started.md).
  `node tools/gen-docs.mjs` builds them into a static site in `build/docs`.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md): the rules for changing the engine.

## Code conventions

The full list is in [docs/CONVENTIONS.md](docs/CONVENTIONS.md). The short version:

- C17. `cw_` prefix for functions and types, `CW_` for macros and enum values.
- Every public function is documented in its header; nobody should need the
  `.c` file to use an API.
- Memory through `cw_alloc` / `cw_free` with a tag; per-frame scratch with
  `cw_frame_alloc`; objects a user holds are pool handles, not pointers.
- Simulation code is deterministic on every host: randomness from `cw_rng`,
  time from the fixed `dt`, trig and exp from `cartwheel/math.h` (never libm),
  reductions in index order. `-ffp-contract=off` everywhere; no fast-math.
- Parallel work goes through the job pool (`cw_parallel_for`); never spawn
  threads.
- State a test checks is published by name (`cw_debug_f32("player.x", &x)`)
  with `.debug = true` in the app description.
- A feature is done when it runs natively and as a cart and a gate proves
  both agree.

## Adding a sample or a game

A sample:

1. Write `samples/<name>/main.c`: `cw_main` returns a `cw_app_desc` with the
   app's callbacks (or `cw_scene_app` for a scene tree). Put its files in
   `samples/<name>/assets/`.
2. Add `cw_add_app(<name> SOURCES <name>/main.c ASSETS ${CMAKE_CURRENT_SOURCE_DIR}/<name>/assets)`
   to `samples/CMakeLists.txt`. Draw through the engine (the 2D renderer, the
   UI, the 3D pipeline, `cw_gpu_clear_window`, `cw_gpu_read_window`), never
   with GL calls: every app is a dual GL + WebGPU cart.
3. Add a gate to `tests/gates.json`: `name`, `app`, `frames`, optionally an
   `input` script, the named `fields` that must agree, and a control.
4. If it draws 3D materials, run `node tools/programs.mjs <name> --gates` to
   add the three.c programs it needs to the samples' table
   (`samples/programs/cw_samples.txt`), and commit the generated files.
   [Regenerate the table after an engine upgrade](docs/guides/rendering-3d.md)
   to pick up masked shadow shaders for cutouts such as leaves and hair.
5. `node tests/gate.mjs <gate>` must pass on every host.

A game is the same under `games/<name>/`, with `cw_add_app` in
`games/CMakeLists.txt`, usually a packed asset tree (`PACK
<name>/assets/roots.txt`), its own program table (`programs/<name>.txt`) and
a `<name>_auto` build that plays its gate's input script itself for hosts
that take no input. Generated art, audio and levels come from scripts in the
game's `tools/`, committed next to their output.

A game outside this repository can be built the way
[cartwheel-examples](https://github.com/monteslu/cartwheel-examples) builds
its games: the engine pinned in its `scripts/deps.lock`, its own
`CMakeLists.txt` of `cw_add_app` calls configured as the engine's project
(`-DCW_PROJECT_DIR`), and its gates run by this repository's
`tests/gate.mjs` with `CW_PROJECT_ROOT` set to it
([docs/guides/testing.md](docs/guides/testing.md)). Or start from a template:

```sh
cp -r editor/templates/empty_3d ~/games/mygame
node tools/cwproject.mjs build ~/games/mygame all
```

See [docs/guides/templates.md](docs/guides/templates.md).
