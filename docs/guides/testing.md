# Testing

For a first CPU run and a worked example of finding a missed jump, see [Playtesting and replay](guide:playtesting). This page covers the gate file, the hosts, controls, unit suites, scripted gates, input scripts and how to name debug state so a gate can read it.

## CPU simulation and C iteration

From a native source checkout, build with the normal dependencies and CMake settings.

```sh
cmake -S . -B build/native -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C build/native cwhot hello hot_demo hot_demo_hot.so hex_board ui_interact platformer3d platformer3d_hot.so platformer3d_edit.so
node tests/simulation.mjs
node tests/diagnostics.mjs
node tests/iteration-session.mjs
node tests/iteration.mjs 30
node tests/platformer-iteration.mjs 30
```

The two iteration benchmarks write a source edit, invoke the compiler
directly with the configured flags, load the module, step one tick and
check the game's state. They exclude build graph checks. Inspect
`out/iteration/report.json` and `out/iteration/platformer.json` for
per-edit samples. `compileMs` includes writing and linking, and
`verifyMs` covers the swap through the state check, including `loadMs`.
The platformer test uses Python 3 to parse quoted CMake flags.

The CPU path can run without a display, graphics adapter, audio output or GPU test lock. Use it for fixed-clock game logic, input, scene updates and physics. It skips the render callback and presentation. Resource decoding, UI layout, audio logic and game initialization can still cost time. Games that perform simulation in draw callbacks, initialize a graphics API themselves or depend on readback require separate rendered checks. Test the same inputs on the rendered hosts before declaring a fixture compatible. Keep normal release gates enabled.

```sh
node tools/run-cart.mjs --host native --simulate --app platformer3d --frames 168 --input tests/platformer3d-input.json --state out/jump.json
node tools/simulate.mjs build/native/samples/hex_board --frames 200 --count 32 --jobs 4 --seed-key HEX_BOARD_SEED --env '{"HEX_BOARD_SEATS":"0,1,2"}' --fields game.state_hash,game.turn --repeat --out out/matches.json
```

For rhythm games and other tests driven by the playback clock, set `CW_SIM_AUDIO=1` alongside `CW_SIMULATE=1`. The engine mixes into a discard buffer after each update. Its clock advances with simulated frame time, including fractional samples across frames. Check `audio.mixed_frames` and `audio.dropped_commands` in the debug state. This costs CPU time and leaves the real playback device closed. Games that explicitly request offline audio keep control of their own mixer. The default simulation skips automatic mixing.

Direct native launches take `CW_SIMULATE=1 CW_FRAMES=N`. Add `CW_SIM_STRICT=1` to exit unsuccessfully if the engine logs an error. The playtest CLI enables this check automatically. Screenshot, frame dump, player timing and spread warm-up are incompatible. A completed run exposes `cw.simulation=1`. The sweep starts each seed in a fresh process with engine workers disabled. Its `--input` accepts the same frame-indexed JSON as run-cart. Choose a seed variable the game actually reads. Results include the seed, selected fields, timing and a SHA-256 fingerprint of the tick count, input hash when present and selected state. Use `--expect '{"field":1}'` to verify completion. A fixed frame budget alone cannot prove the game finished. Replace `--repeat` with `--against out/matches.json` to compare a second build or machine with the same options. A matching digest establishes equality only for the measured state.

### Locate a regression

```sh
node tools/bench-gates.mjs --simulate --control --trace --out out/jump-test platformer3d
node tools/state-trace.mjs out/jump-test/platformer3d-0.jsonl out/jump-test/platformer3d-0-control.jsonl
node tools/seek.mjs out/jump-test/report.json 0 168
node tools/reduce-replay.mjs platformer3d tests/platformer3d-input.json 400 '{"player.jumps":1}' out/repro
```

The comparison exits 1 on the deliberate difference at frame 168. Use `state-trace.mjs FILE --tick N` for a single snapshot. Use `seek.mjs REPORT ROW TICK [EXE]` to simulate from the beginning and compare every recorded frame through that tick. The row index starts at zero. Supply a new executable explicitly to diagnose a changed build. The tool checks the input hash and reports the first difference with the last five frames of debug events. Keep the original assets and environment available. Traces sample at frame boundaries. Use matching frame and simulation rates for tick-level resolution.

The reducer takes the first exact match on the requested fields and removes events while preserving that first frame, tick and signature. It verifies twice from fresh starts. The result is minimal under individual event deletion and may have other equivalent solutions. Capture a specific failure signature so unrelated bugs cannot count as reproductions. Output includes the reduced input, the reproduction command and recent decisions. For direct native runs set `CW_STATE_TRACE` to a JSONL path and `CW_TRACE_FIELDS` to a space-separated list of field names.

### Edit a running C game

```sh
node tools/iterate.mjs build/native games/platformer3d_hot.so
```

Send one JSON request per line. The first request starts the paused game. Edit a source file between requests and keep stdin open. Close stdin to shut down.

```json
{"steps":5,"fields":["level.ticks","cw.tick"]}
{"rebuild":true,"steps":1,"fields":["level.ticks"]}
{"commands":["reload audio/jump.wav","perf slow 5"]}
{"rebuild":"programs","steps":1,"expect":{"game.state":0}}
```

Native hot reload and code-only edits inherit the app target’s include directories, compile definitions and compile options, including settings added after `cw_add_app()`. The driver rebuilds the CMake target incrementally. A failed build returns source locations, a log path and the running module digest. Correct the source and repeat the request. A code-only edit uses the `_edit.so` target and reuses resident shader tables. Use `"rebuild":"programs"` for a complete `_hot.so` swap after regenerating a changed shader table. The driver reports hashes of the loaded module and last full module. Use `reload_scene path.cwscene` to restart a scene from edited text. Use `reload path` on a loaded resource that supports in-place reload. Scene replacement can invalidate pointers to old nodes. Use the game's own transition command if it maintains additional state.

Use `--render` on a graphics host for visual checks. CPU verification measures a completed tick. To verify visuals capture a rendered frame separately. The driver uses the original executable's adjacent pack or asset directory. Set `CW_ASSETS` or `CW_PAK` explicitly for other locations.

Engine objects and node data survive compatible swaps. For module globals, see platformer3d. The optional export `void *cw_hot_attach(void *previous)` returns a stable storage address on initial load and rebinds to that same address on each subsequent load before `cw_main`. Export `unsigned cw_hot_schema(void)` and change its value whenever stored data layouts become incompatible. The host rejects mismatches. Send `{"restart":true,"rebuild":true}` to intentionally discard live state. The host keeps old modules mapped to preserve existing references. Restart long sessions periodically to reclaim them.

### Measure the workflow

`node tests/build-times.mjs 4` measures configuration, a clean build using existing dependencies, an unchanged rebuild and two launches with four build jobs. The iteration tests compile disposable edits using flags and prebuilt objects from build/native. They report wall time through verification, compiler time and module load time in out/iteration.

Use `bench-gates.mjs --inventory` to find declarative gates. Supply `--project DIR --build DIR` for an external project. Run without `--simulate` on a graphics host for rendered metrics. Compare both modes with `node tests/simulation-parity.mjs PROJECT BUILD GATE ...`. Reports include binary and input hashes, wall time, frame timings and peak resident KiB when GNU time is available. Use `--repeat N` for repeated observations. Keep host load comparable.

### Compare free engine workflows

Use the open-source {{name}} and Godot projects under
`tests/agent-repair/` for the repair prompt. Both games start at x = 64.
The player moves four pixels each tick, using the arrow keys. The timer
stops after 600 ticks. A player touching a pickup should collect it once.
The starters deliberately award points on every tick of contact.

Give each trial a clean copy of only its project. Keep the evaluator and
previous trial results outside the agent's workspace. Use trusted local
code or run each project in a disposable sandbox. From the engine checkout
with native dependencies installed and Godot 4 available as `godot` or
`GODOT_BIN`, check a clean copy before each trial.

```sh
trial=$(mktemp -d)
cp -R tests/agent-repair/cartwheel tests/agent-repair/godot "$trial/"
for engine in cartwheel godot
do
  node tools/agent-repair.mjs starter "$engine" "$trial/$engine" "$trial/$engine-before"
done
cmp "$trial/cartwheel-before/overlap.trace.json" "$trial/godot-before/overlap.trace.json"
```

After each repair, run the same command with `fixed` and a new output
directory. Keep the app ID, main scene and observable fields stable.
{{name}} exposes `game.x`, `game.remaining` and `game.score`. Godot exposes
`x`, `remaining` and `score` on the root node. The grader checks every tick
of three routes twice, including 120 consecutive ticks touching the first
pickup, contact with a second, reverse travel, clamping at the edges,
opposing inputs and movement across timeout. A missing tick, failed
process, unexpected score, timer or position, or inconsistent replay fails.
Review the agent's own reproduction and replay before awarding credit.

For a self-test, run `node tests/agent-repair.mjs`. It checks that the
original projects and temporary repairs produce identical traces across
engines, and that both the scoring bug and an unrelated timer regression
fail grading. This self-test does not produce agent trial receipts.

### Grade seeded pickup games

For a matched version of the pickups prompt, supply the following interface
to both agents as part of the same frozen trial environment. Leave the
placement algorithm up to each agent. Keep the grader outside the workspace.

* Use a 60 Hz game with one fixed pickup. Start at x = 64 with zero points
  and 600 ticks left. Move four pixels per tick with left or right, cancel
  opposite directions, then clamp x to [16, 624]. After moving, award one
  point once when the horizontal distance to the center is at most 24 pixels.
  Decrement time last. Freeze position and score when time runs out.
* Read the decimal unsigned 32-bit seed from `CW_SEED` at startup. Place
  the pickup at an integer x in [16, 624] outside initial contact. Keep
  its position observable after collection. Display score and time.
* Use app ID `relay_pickups` and pad left/right in {{name}}. Expose integer
  debug fields `game.x`, `game.remaining`, `game.score` and `game.pickup`.
  In Godot 4 use `ui_left` and `ui_right` in the physics tick and expose
  the same properties without the prefix on the main scene root.
* Submit a playable build and a trial JSON file containing two distinct
  seeds and one route. Specify button changes on increasing ticks 1 through
  600. Buttons remain pressed until the next change. For example, this
  route moves right for 32 ticks and then waits.

```json
{"seeds":[0,4294967295],"input":[{"frame":1,"buttons":["right"]},{"frame":33,"buttons":[]}]}
```

Grade each trusted submission in a fresh output directory.

```sh
node tools/agent-pickups.mjs cartwheel PROJECT TRIAL.json NEW_DIR
node tools/agent-pickups.mjs godot PROJECT TRIAL.json NEW_DIR
```

The grader requires different positions and exactly one successful route.
For each seed it also times movement to reach the pickup on tick 600
and then, in a separate run, to arrive one tick too late. Each case runs
twice for 620 ticks. Inspect `report.json` for first mismatches, collection
ticks and trace hashes. Review the playable build, visible HUD and actual
placement against the reported positions before awarding credit. Run
`node tests/agent-pickups.mjs` for a scripted cross-engine self-test with
deliberate placement and timeout errors. Exclude these runs from agent scores.

### Compare Bevy gameplay

The `bevy` adapter runs the jump, swim, tabletop, dungeon, collision,
feature and regression controls. These check gameplay on the CPU. The
[race](#grade-a-one-lap-race) also checks GPU output. The
[arena](#grade-a-multiplayer-arena) uses a headless Bevy WebSocket peer.
The [rendering repair](#grade-a-rendering-repair) uses a Bevy 3D station.
The [forest](#run-the-bevy-forest) measures release builds on one GPU.
The [web port](#grade-a-web-port) compares WebAssembly with the native
pickup system. All twelve tasks have controls. These exercise the graders
and do not establish how well an agent performs on any engine.
Keep visual review and playable builds as separate acceptance checks.

Use Rust stable with Bevy 0.20.1 and the lockfile under
[tests/agent-bevy](repo:tests/agent-bevy/Cargo.toml). The grader runs
Cargo offline. Populate the package cache first. Run trusted projects
in a disposable checkout since Cargo can execute build scripts.

```sh
export RUSTUP_TOOLCHAIN=stable
cargo fetch --locked --manifest-path tests/agent-bevy/Cargo.toml
mkdir -p out
export CARGO_TARGET_DIR="$PWD/out/bevy-controls"
node tools/agent-collision.mjs prepare bevy out/thin-walls
cargo run --locked --offline --manifest-path out/thin-walls/Cargo.toml -- out/thin-walls/recording.json
node tools/agent-collision.mjs grade bevy out/thin-walls out/thin-before
```

The last command should fail on the starter. The projectile skips a wall.
Edit `out/thin-walls/src/game.rs`, then grade into a fresh directory.
Check both travel directions. Use a separate Cargo target directory for
each concurrent job and give all participants equivalent warm caches.

A submitted project supplies a locked Cargo binary named `cw-replay`.
The grader builds it once per project, then passes an absolute route
JSON path to a fresh process for each run. Each output line starts with
`TRACE ` followed by a JSON array of the frame number and the integer
values in the plan's field order. The first frame is 1. Repeat held inputs
until the next input event.

The [fixture driver](repo:tests/agent-bevy/src/main.rs) advances a Bevy
App once per 1/60 second of simulation. Each task registers an Update
system in `game::install`. Read the `Tick` resource for frame and buttons,
store gameplay state on entities and set the `Observation` resource each
tick. The driver supplies no rendering or wall clock. It uses the jump
fixture by default.

The [race fixture](repo:tests/agent-bevy/race/src/main.rs) uses a separate
manifest. Run `cargo fetch --locked --manifest-path tests/agent-bevy/race/Cargo.toml`
before the first build. For a rendered route the grader passes a second
argument, the output PNG path. Render into an offscreen texture and freeze
the simulation at the requested tick until the GPU readback completes.
On a graphics host without Cargo, append `--binary /absolute/path/to/cw-replay`
to the Bevy race command to use one trusted executable for every route.
The project still supplies `check.mjs`. Verify the binary matches the
submission before running it.

To check the graders with scripted games, set `CW_AGENT_BEVY=1` alongside
`CW_AGENT_THREE=1` and run the following from the engine checkout after
setting up Godot and Three.js. Keep these controls out of agent scores.

```sh
for task in jump swim tabletop dungeon collision feature regression race
do
  CW_AGENT_BEVY=1 CW_AGENT_THREE=1 node "tests/agent-$task.mjs" || exit 1
done
```

### Compare direct Three.js

The jump, race, swim, tabletop, dungeon, collision, feature, replay,
render and web graders accept `three`. The [arena](#grade-a-multiplayer-arena)
uses a separate WebSocket client. The [forest optimization](#grade-an-optimization)
uses a browser timing runner. Use an unpacked
`three@0.187.0` package. Set `THREE_JS_DIR` to the directory containing
its package.json or use the existing `deps/three.c/build/three-r187/package`
cache. Browser runs require Playwright in `deps/wasmcart-wgpu`
and Chromium with WebGL 2. Use trusted submissions in a disposable checkout.

Export `createGame({THREE,seed,env})` from `PROJECT/game.mjs`. Use the
supplied module to create a Three.js scene. Return the scene as `scene`,
a race camera as `camera` and a synchronous `step({frame,dt,buttons})`.
Each call advances one tick starting at 1 with dt equal to 1/60 second.
The buttons array holds the current pad names until the next input change.
Return a flat object with the integer fields below, including the `game.`
prefix. Read the race fault with `Number(env.RACE_HOLD)`.

Each route starts fresh. Node runs the simulation without graphics.
Chromium imports the same entry and renders the scene at 640 × 360 after
each step. Use relative module imports and keep browser assets inside the
project. The grader serves local files in memory and blocks external requests.
For working examples see `tests/agent-three/`. Set `CW_AGENT_THREE=1` on
the replay integration tests to include Three.js alongside {{name}} and Godot.
The collision, feature and scoring repair projects include a recording. Run it with Node from
the evaluator checkout. The driver resolves the project relative to the
recording and prints one `TRACE` row per tick. For placement, Node reads
legacy saves from the file named by `env.PLACEMENT_SAVE`.

```sh
for task in collision feature regression; do
  CW_AGENT_THREE=1 node "tests/agent-$task.mjs" || exit 1
done
```

These checks establish grader behavior. Measuring agent productivity requires
separate timed trials with the same prompts and independent visual review.

### Grade a double jump

For comparable 3D courses, freeze a common interface before starting the
jump trials. Use a 60 Hz physics tick. Choose the movement and gravity in
each game. Report integer x along the track and positive height y above
two level platforms. The starting platform ends at `edge`, the next begins
at `far`, and the finish line lies beyond the landing point. Start grounded.
Report grounded and goal as integer flags. Goal is 1 when grounded at or
past `finish`. Keep reporting after the finish.

Use app ID `relay_jump` in {{name}} with debug fields `game.x`, `game.y`,
`game.grounded` and `game.goal`. Bind left, right and jump to `pad:left`,
`pad:right` and `pad:south`. For Godot 4, use those properties without the
prefix on the main scene root and actions `ui_left`, `ui_right` and
`ui_accept`. Apply jump impulses on the press tick.

Submit a playable build and a trial file with up to 3600 ticks, at least
one grounded tick before takeoff, three one-tick presses and at least one
tick after landing. Run through the finish without jumping again. This
example uses the headless self-test's distances and timing.

```json
{
  "frames":35, "edge":7, "far":21, "finish":30,
  "takeoff":5, "second":12, "blocked":18, "landing":25,
  "input":[
    {"frame":1,"buttons":["right"]},
    {"frame":5,"buttons":["right","south"]},
    {"frame":6,"buttons":["right"]},
    {"frame":12,"buttons":["right","south"]},
    {"frame":13,"buttons":["right"]},
    {"frame":18,"buttons":["right","south"]},
    {"frame":19,"buttons":["right"]}
  ]
}
```

```sh
node tools/agent-jump.mjs cartwheel PROJECT TRIAL.json NEW_DIR
node tools/agent-jump.mjs godot PROJECT TRIAL.json NEW_DIR
node tools/agent-jump.mjs three PROJECT TRIAL.json NEW_DIR
```

The grader repeats the full route, then removes each jump separately to
measure its effect. The first two must lift the player above the trajectory
without that input. Removing the third must leave the trace unchanged.
Two alternating press sequences probe the remaining airborne ticks. A
fresh jump must work immediately after landing. Inspect `report.json`
and the saved traces, then check that the submitted 3D course matches
the reported geometry and plays correctly. Run `node tests/agent-jump.mjs`
to exercise both engines with scripted physics fixtures and injected bugs.
These fixtures only test the grader.

### Grade a one-lap race

Use a graphics host with a working display and Godot 4. Freeze the same
60 Hz interface for all entries. Run trusted projects in a disposable
environment. The evaluator executes the game and its submitted Node check.

* Use app ID `relay_race`. Report integers `game.countdown`,
  `game.progress0` through `game.progress7` and `game.finish0` through
  `game.finish7`. Godot uses the corresponding main scene properties
  without the prefix. The game runs autonomously with seed 1.
* Count remaining grid ticks down to zero. Drivers start moving on the
  following tick. Use cumulative distance along the track in integer units,
  clamped to one lap. Each finish field stays zero until the corresponding
  driver reaches the lap distance, then holds the crossing tick. Keep
  updating through the full test duration. Order ties by driver ID.
* Read `RACE_HOLD` at startup. A value of 0 through 7 keeps that driver
  on the grid while everyone else races. Use -1 or absent for normal play.
* Supply `check.mjs` in the project root. Read a JSON object from stdin
  with `countdown`, `lap` and `rows`. Each row contains the tick, remaining
  countdown, eight distances and eight finish ticks in driver ID order.
  Print the JSON array of stuck driver IDs and exit 1 if any are stuck.
  Otherwise print `[]` and exit 0.

Submit a playable build and trial JSON with total duration (up to 3600
ticks), initial countdown (at least four ticks), lap distance and eight
finish ticks in driver ID order. Here is one example.

```json
{"frames":190,"countdown":60,"lap":600,"finish":[180,160,146,135,127,120,115,110]}
```

```sh
node tools/agent-race.mjs cartwheel PROJECT TRIAL.json NEW_DIR
node tools/agent-race.mjs godot PROJECT TRIAL.json NEW_DIR
node tools/agent-race.mjs three PROJECT TRIAL.json NEW_DIR
node tools/agent-race.mjs bevy PROJECT TRIAL.json NEW_DIR
```

Compare the headless and rendered traces and review `grid.png`,
`racing.png` and `rendered.png` alongside the playable build. Verify the visible countdown,
closed track, movement and final standings. The grader checks progress,
finish ticks, order, and the submitted check under eight different grid
faults. Run `node tests/agent-race.mjs` for a graphics integration test
that deliberately reverses the order during rendering and disables the
stuck-driver check. The test games are scripted fixtures.

### Measure edit latency

Measure edit latency separately from the agent trials.
The [v0.180.0 raw observations and verification script](https://github.com/monteslu/cartwheel-engine/tree/main/benchmarks/edit-0.180.0)
cover two runs of 30 paired edits each. In the run after SDK verification,
the median first tick arrived in 71.14 ms for {{name}} and 76.36 ms for
Godot 4.4. The separate persistent driver took 32.52 ms. These figures
apply to the small pickup project on one Linux machine.

```sh
node tools/agent-edit.mjs "$trial/edits" 20
# Optional separate trial with a matching installed Linux SDK.
# node tools/agent-edit.mjs "$trial/sdk" 20 --dev --sdk "$SDK"
```

Each engine gets one unscored warmup and a temporary project. The driver
alternates engine order, changes the starting position each round, then
starts a fresh CPU-only process. {{name}} runs `cw test` with an incremental
native build. Godot runs the scene headlessly at a fixed tick rate. Timed
edits set `CCACHE_DISABLE=1`. The clock starts when the source write returns
and stops when the expected first tick arrives on stdout. The driver
also waits for successful exit and reports shutdown-inclusive time
separately. Keep `report.json` and logs with the machine and revision.
This measures a small C edit and a GDScript edit in a fresh process.
In `report.json`, `paired.ratios.firstTick` divides total time to the verified
tick for {{name}} by the corresponding Godot time. A value below 1 means
{{name}} returned results sooner on this workload. Read
`paired.ratios.throughExit` separately to see how shutdown affects a script
that waits for each process to finish. With at least two pairs in each
launch order, `interval95` gives a 95% percentile interval from 10,000
resamples of whole pairs within each order. Smaller runs report `null`.
These timings cover one edit on one machine. Measure live reload, rendered
latency and agent task completion separately.

For a direct Three.js comparison, point `THREE_JS_DIR` to the unpacked
`three@0.187.0` package and pass `--three` to the edit runner. The Node.js
process loads the module and creates the scene before the first fixed
step. The runner edits the player's starting coordinate in the pickup
fixture, checks the same four values and starts a fresh process for each
edit. Both sides run without a renderer. The ratios use Three.js time as
the denominator. Use `--session` separately for a persistent driver.

```sh
node tools/agent-edit.mjs out/edits-three 60 --three --dev --tcc --sdk "$SDK"
```

For Bevy, use Rust stable and fetch the locked dependencies once. Run
this on a trusted checkout. Cargo can execute build scripts.

```sh
export RUSTUP_TOOLCHAIN=stable
cargo fetch --locked --manifest-path tests/agent-bevy/Cargo.toml
node tools/agent-edit.mjs out/edits-bevy 60 --bevy --dev --tcc --sdk "$SDK"
```

The runner edits the starting position in the [Rust pickup game](repo:tests/agent-bevy/regression.rs).
Each fresh `cargo run --locked --offline` rebuilds the edited crate,
launches the binary and advances the Bevy app with the same input.
The first build warms a private target directory. Subsequent builds
use Cargo's incremental development profile with compiler wrappers
disabled. The report records Rust and Cargo versions and the lockfile
hash. The ratios divide {{name}} time by Bevy time. Choose one peer
per run and use a separate directory for each. See the
[two 60-pair Bevy runs](repo:benchmarks/edit-0.242.0/README.md) for raw
measurements and replayable checks.

[Compare the v0.266.0 SDK with a source checkout](repo:benchmarks/edit-0.266.0/README.md).
On this small CPU fixture the Linux SDK and Godot 4.4 both took about 79 ms
to reach the first verified tick at the median. In a separate run direct
Three.js took 53 ms and the SDK took 81 ms. A persistent SDK session took
34 ms. Compare fresh launches separately from sessions that reuse a driver.

Use results only when `report.json` has `complete` set to true. A failed
measurement records its engine, round, source hash, expected frame and log
in `failure`. Check `reason` before investigating gameplay. For instance,
`wrong-tick` means the recorded state differed, while `exit-after-tick`
means the expected result arrived but the process failed to exit cleanly.
The latter retains both timings, the exit code and the signal when available.
Neither failure produces a paired score. Preserve unsuccessful reports when
repeating the experiment. Run `node tests/agent-edit.mjs` on Linux to
exercise the failure paths with a stub peer.

For a paired run using the Linux gameplay module, add `--dev`. Both CLIs
still start fresh each round. To measure the persistent driver separately,
use `node tools/agent-edit.mjs "$trial/session" 20 --session`. This runs
only {{name}}. The CLI stays open and the game process restarts. Interpret
session measurements separately from the fresh CLI comparison.

Run `node tests/cw-dev.mjs` to check module rebuilds, recovery from a
compiler error, packed input changes and parity with a standalone build.
On Linux x64 with TinyCC on PATH, use `node tests/cw-dev.mjs --tcc` for
the same checks with the optional C compiler. To time it, append `--tcc`
to either the `--dev` or `--session` benchmark. The report records the
TinyCC version. Compare runs with matching driver modes and hardware.

On Linux with mold installed and a compiler supporting it, compare
`LDFLAGS=-fuse-ld=mold node tools/agent-edit.mjs "$trial/mold" 20`.
The linker choice applies to that temporary native build. Keep both
reports so the toolchain change remains visible.

### Audit one attempt

Run the audit from the same evaluator revision that produced the grader
directory. This command reads the saved evidence offline. It never
launches the submitted game or its checker.

```sh
node tools/agent-suite.mjs audit NEW_DIR
```

Use the output directory from any of the four graders. A passing result
identifies the task, engine and number of controls. A failed report,
missing evidence or inconsistent observation exits with an error.
The audit checks gameplay evidence only. The paired suite also checks
usage records, session IDs, builds and grading decisions.

### Prepare a paired agent suite

An evaluator can prepare all 24 attempts before giving any agent a task.
Use a new directory outside the agents' workspaces. Save a config like
the following as `protocol.json`, replacing the example identifiers and
policies with the exact ones you intend to use.

```json
{
  "cartwheel": "engine commit",
  "godot": "Godot build identifier",
  "model": "model and reasoning setting",
  "machine": "test host identifier",
  "toolAccess": "local shell and offline documentation",
  "cachePolicy": "prepared dependencies and an empty project build directory",
  "grading": "pinned task graders and independent playable build review"
}
```

```sh
node tools/agent-suite.mjs init ../pilot protocol.json
node tools/agent-suite.mjs status ../pilot
```

Keep a separate copy of `schedule.json` and the protocol hash returned
at setup. The schedule lists the four tasks, three paired repetitions
apiece, with the first engine alternating between pairs. Each directory
has a `prompt.txt` with the exact prompt bytes. Give each fresh session
only its prompt, task instructions and applicable starter project.
Use the schedule's `expected` fields as the metadata for that attempt's
client usage record. Record the real session ID, tokens, cost, tool calls,
interventions and elapsed time. Keep every timeout.

For each attempt, save the [evidence files](#verify-trial-evidence) and
`checks.json`, an array of boolean decisions in the scheduled rubric order.
A pre-grading failure needs at least one failed check, its usage record
and `failure.log`. For a graded submission save the report and build
instead of a failure log. Save the original repair report as `starter.json`
for accepted repairs. Status lists missing files. It does not grade them.

```sh
node tools/agent-suite.mjs collect ../pilot
node tools/agent-score.mjs ../pilot/receipts.jsonl --paired --suite --verify-evidence
```

Collection copies the measured usage fields and hashes the evidence,
including the check decisions. It verifies the completed suite before
writing `receipts.jsonl` and refuses to overwrite existing receipts.
Archive the receipts separately. The schedule cannot establish actual
execution order, agent independence or the accuracy of reported usage.
Maintain the original client logs for that review.

### Run the extended agent benchmark

Use the extended benchmark to compare two to seven engines on the same machine
with the same model and tools. The evaluator reviews the games and logs.
The scorer checks the recorded decisions and measurements offline.
Schedule version 3 adds tabletop camera and occupancy checks. Version 4
also requires [blind motion review](#review-motion-offline). Version 5
adds [regional motion requirements](#require-movement-inside-the-playfield). Use the
original scorer revision for existing version 2 schedules.
Use the [four-task suite](#prepare-a-paired-agent-suite) for automated
gameplay grading of the existing {{name}} and Godot projects.

The source checkout includes prompts, rubrics and a scorer. Evaluators
supply the actual engine installations, equivalent starter projects,
measurements and reviews. Freeze those inputs before starting. Use the
same assets, visual targets, input routes, hardware, display settings,
cache policy and network conditions. For a free comparison, use {{name}}
and Godot. No paid engine or account is required by the scorer.

| Task | What to prepare |
| --- | --- |
| Jump | Empty project and [double-jump controls](#grade-a-double-jump) |
| Race | Empty project and [eight-driver controls](#grade-a-one-lap-race) |
| Replay repair | [Generate matched projects, a failing replay and a known-good trace](#grade-a-replay-repair) |
| Tabletop | [Replay 56 wins and compare two views of the same board](#grade-a-tabletop-game) |
| Swim | [Check shore entry, submerged crossings and resurfacing](#grade-a-swimming-course) |
| Arena | [Check simultaneous claims, spectators and reconnects](#grade-a-multiplayer-arena) |
| Collision | [Generate two thin walls and forward, reverse and grazing shots](#grade-a-collision-repair) |
| Rendering | [Check sign flicker against a matched camera sweep](#grade-a-rendering-repair) |
| Optimization | [Measure five interleaved pairs on the same forest replay](#grade-an-optimization) |
| Feature | [Add undo to a placement game and load two legacy saves](#grade-an-undo-feature) |
| Dungeon | [Verify four routes on each unseen map](#grade-an-autonomous-dungeon-run) |
| Web | [Check a native pickup game in a fresh browser profile](#grade-a-web-port) |

For a new study, [freeze the starter projects and grading files](#freeze-benchmark-inputs)
to have the scorer verify the bundle before every attempt. The original
`init` workflow below accepts an evaluator-supplied fixture label and
relies on the evaluator to verify the external archive.

Use actual revisions in the following example protocol. Record the
fingerprint of a bundle containing all starter projects,
evaluator scripts and matching reference data in `fixtures`. Archive
that bundle separately. Set the limits before seeing any submissions.

```json
{
  "engines": [
    {"name": "cartwheel", "revision": "Cartwheel Engine commit"},
    {"name": "godot", "revision": "Godot build identifier"}
  ],
  "machine": "hardware and driver identifier",
  "model": "pinned model and reasoning settings",
  "tools": "common tool and network policy",
  "cache": "one unscored warm build per project",
  "grading": "review protocol revision",
  "fixtures": "starter bundle digest",
  "limitMs": 1800000, "tokenLimit": 200000,
  "toolLimit": 300, "frameBudgetMs": 16.667
}
```

```sh
node tools/agent-benchmark.mjs estimate protocol.json
node tools/agent-benchmark.mjs init ../extended protocol.json
# Run and review each fresh session in schedule order.
node tools/agent-benchmark.mjs progress ../extended
node tools/agent-benchmark.mjs score ../extended > report.json
```

Check the exit status before consuming the report. Invalid evidence causes
`score` to exit with status 1, write the diagnostic to stderr and leave
stdout empty. A valid report can include failed attempts.

Keep the original schedule and protocol digest outside the trial tree.
Pass the saved digest after the directory in either `progress` or `score`
to reject a replacement protocol. Version 2 requires jump and race
observations. Use the original scorer revision for older schedules.
### Freeze benchmark inputs

Use `freeze` in the engine source checkout to bind a study to the files
in its starter projects and private evaluator materials. Complete the
protocol above with real revisions and remove the `fixtures` field.
Choose simple engine names that work as directory names.

Prepare a directory outside every participant workspace. Include both
of these paths for each task, with at least one regular file in each.

- `bundle/starters/ENGINE/TASK/` holds the initial project for that
  engine. For a build-from-scratch task use an empty project with its
  normal configuration files. Include the same licensed source assets
  and public input recordings on each side.
- `bundle/evaluator/TASK/` holds the grading scripts, private controls
  and reference data for all engines. Include their dependencies and
  version information. A directory can contain engine-specific subfolders.

Use the task names `jump`, `race`, `replay`, `tabletop`, `swim`, `arena`,
`collision`, `render`, `optimize`, `feature`, `dungeon` and `web`. In
a source checkout with Three.js r187 installed, prepare all 48 projects
from four reviewed blank projects. Use only the engine names in your
study. This example assumes `blanks/cartwheel`, `blanks/godot`,
`blanks/three` and `blanks/bevy` are clean, self-contained projects
configured for the pinned engine versions.

```sh
mkdir bundle
node tools/agent-starters.mjs blanks bundle/starters cartwheel godot three bevy
```

The command copies each blank into independent jump, race, tabletop,
swim, arena and dungeon directories. It runs the six supplied project
generators for replay, collision, rendering, forest optimization, undo
and web porting. It refuses an existing destination. To prepare another
engine, create its twelve starter directories separately. Verify projects
and dependencies on an isolated host with the same tool access as the
participants. Run `node tests/agent-starters.mjs` to exercise the four
built-in generators and compare the shared forest inputs.

Review all starter files for private data and add the evaluator directories
separately before estimating the study. Keep study data on a trusted filesystem. Remove links, caches,
version control metadata and credentials. Include only inputs you have
permission to copy. A file digest establishes identity. A reviewer must
still check equivalent difficulty, asset quality and grading rules.

```sh
bench=tools/agent-benchmark.mjs
node "$bench" estimate protocol.json bundle > estimate.json
jq --slurpfile estimate estimate.json '.fixtures=$estimate[0].bundle.fixtures' protocol.json > pinned.json
node "$bench" freeze study pinned.json bundle > receipt.json
digest=$(jq -er .protocol receipt.json)
node "$bench" stage study "$digest" work-001 > first-session.json
node "$bench" progress study "$digest"
```

The estimate reports files, bytes, project count and a `tree-v1:` digest
covering relative paths, file contents, executable flags and directories.
A pinned digest makes `freeze` fail if the bundle changed after estimation.
The study keeps a verified copy under `study/fixtures/`. Keep the receipt
separately. Preserve executable flags when moving the study. The schedule
also binds randomized dungeon seeds. Archive it to reproduce a given run.

Give the agent access only to `work-001/`, which contains `prompt.txt`
and `project/`. Use an isolated account or sandbox to enforce that
boundary. The command only copies files. It does not launch the agent,
run the project or grant filesystem isolation. Keep `first-session.json`
private. Include its exact `expected` object with `starterHash` in the
[evaluator's usage record](#budget-a-benchmark-study).

Each `stage` prepares the first unfinished attempt. A second launch is
refused while `next.staged` is true. Finish that session or record its
failure before staging into another new directory. The evaluator retains
`staged.json` beside the attempt's prompt. It records the inputs prepared
by the evaluator. Verify actual session activity separately using client
logs. The scorer checks this record for every attempt, including failures.

```sh
node "$bench" stage study "$digest" work-002 > second-session.json
# Repeat after each grade. Once every session is graded, run the scorer.
node "$bench" score study "$digest" > report.json
```

For a motion study use the [blind review commands](#review-motion-offline)
before scoring. Changing a frozen starter or evaluator file invalidates
the study. Start a new study when changing a fixture. Run
`node tests/agent-fixtures.mjs --all` to check both engines' starter preparation,
workspace contents, failed trials and detection of altered inputs. This
test uses synthetic grades and supplies no comparative performance data.

### Budget a benchmark study

Set `trialsPerTask` in the protocol before collecting results. Use an
integer from 3 to 100. Omitting it preserves the original three-trial
pilot and its schedule. Each engine gets the same number of fresh
sessions on each of the 12 tasks. Use only engines you can run.

```sh
jq '.trialsPerTask = 10' protocol.json > ten.json
node tools/agent-benchmark.mjs estimate ten.json
```

`estimate` checks the protocol without creating a directory or starting
sessions. With the example limits, the allowances are as follows.

| Engines | Trials per task | Sessions | Session hours | Tokens | Tool calls |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 3 | 72 | 36 | 14,400,000 | 21,600 |
| 2 | 10 | 240 | 120 | 48,000,000 | 72,000 |
| 7 | 3 | 252 | 126 | 50,400,000 | 75,600 |

`budget.elapsedMs` sums session limits. Parallel sessions can overlap.
Review and setup time are separate. The evaluator enforces the limits.
`init` returns the same budget and a digest that binds the trial count,
seeds and protocol to the schedule. Keep grading data outside the agent's
workspace and give each agent its exact prompt and project.

Each engine runs before each other engine on half the trials across
the study. The pilot keeps its original rotations. With four or more
trials the scheduler reverses consecutive orders so each pair's counts
within a task differ by at most one.

The `progress` command audits every attempt with a `grade.json` and
lists unfinished attempts in schedule order. Its `next` field gives the
first pending attempt or `null` when all are graded. If `usageRecorded`
is true, check the existing session before starting another. Write the
grade last so missing evidence in a graded attempt fails immediately.
`recorded` totals actual usage, including overages, failures and sessions
waiting for a grade. `unrecordedBudget` sums the full allowances of sessions
without usage records. An active session may have spent part of that sum.
Only `score` computes the rankings and it requires every attempt.
Use identical time, token and tool limits. Save these files in each
attempt directory next to the original `prompt.txt`.

- `usage.json` includes the exact `expected` object from the schedule,
  a unique `session` string and integer `inputTokens`, `outputTokens`,
  `elapsedMs`, `tools` and `interventions`. Include cached input tokens
  once. Count human assistance after the initial brief.
- `grade.json` includes `checks`, four booleans in scheduled order.
  Any failed check or exceeded budget scores zero for the attempt.
  Include a `reason` string and save `failure.log` for these attempts.
- For accepted attempts include `visual` and `verification` boolean
  arrays in schedule order and a boolean `deployed` in the grade.
  Save the playable archive as `build` and reviewer rationale as
  `review.log`. Include `verification.log` for any verification credit
  and `deploy.log` for a successful launch on a clean target.
- For every accepted attempt record `start.png`, `middle.png` and
  `end.png` at 1920 × 1080 and `frames.json` as an array of 300
  consecutive positive frame durations in milliseconds after warmup.
  Use the same camera route and no frame cap. Review motion as well as
  stills, with engine labels hidden when possible.

For accepted jump and race attempts, run the corresponding grader above
with `NEW_DIR` set to `$ATTEMPT/jump` or `$ATTEMPT/race`. Keep its report
and all observations. The scorer repeats the gameplay checks offline,
including the blocked extra jump, eight stuck drivers, rendered race
and headless comparison. Use the exact engine name in the protocol
and report. The live jump and race adapters accept `cartwheel`, `godot`
`three` and `bevy`.
For other engines supply a trusted adapter that records equivalent plans,
traces, checker results and images using the same field names and units.

| Metric | Points | Fraction earned on accepted attempts |
| --- | ---: | --- |
| Completion | 25 | All task checks passed within the limits |
| Time | 15 | Fraction of time budget remaining |
| Tokens | 15 | Fraction of token budget remaining |
| Visual quality | 15 | Fraction of the three visual checks passed |
| Autonomous verification | 10 | Fraction of two verification checks passed |
| Runtime | 10 | Frame budget divided by nearest-rank p95, capped at 1 |
| Human interventions | 5 | One divided by one plus intervention count |
| Deployment | 5 | Clean-target launch verified |

Each engine's score averages all attempts (36 in the pilot). The `comparisons` array
has one entry per pair of engines. It counts identical task and trial
pairs accepted by both, by the left or right engine alone, or by neither.
For pairs accepted by both, `medianLeftOverRight` reports the median
of the individual ratios for elapsed time, total tokens and p95 frame
duration. A ratio of 0.75 means the left side used 25 percent less on
the median matched trial. No shared successes yields `null`. Always
publish the counts with the ratios so failed tasks remain visible.

### Verify a published benchmark report

Use the source revision that produced the study. Get the original
protocol digest from the coordinator's record of `freeze` or `init`.
Keep the published report separate from the study directory so a new
scoring run cannot overwrite the result under review.

```sh
bench=tools/agent-benchmark.mjs
node "$bench" verify ../extended "$PROTOCOL" report.json
```

For a report with blind ratings, the coordinator or an authorized auditor
also needs the original review packet and separately recorded key digest.
Keep the mapping private during review.

```sh
node "$bench" verify ../extended "$PROTOCOL" report.json ../review "$KEY_DIGEST"
```

The verifier reconstructs the schedule, rechecks frozen inputs when
present, reads the recorded evidence and recomputes the entire report.
It checks every attempt before the aggregate results, including failures,
resource use, per-task scores, paired comparisons and sensitivity to
removing each task. It never launches submitted builds. Use a trusted
checkout and read-only copies of the records.

A successful check prints JSON with `verified`, the protocol and report
file digest, the numbers of engines, tasks and comparisons, and the
accepted and failed attempt counts. `frozen` and `blindReview` indicate
which additional evidence was checked. Object key order and formatting
may differ. `reportSha256` identifies the exact bytes you checked.

On a mismatch, the command exits with a failure. A path such as
`/attempts/0/hashes/failure.log` refers to the first scheduled attempt.
Check its ID against the study directory. Verify the supplied report
against the publisher's file digest before investigating changed records.
A matching report establishes consistency with those records. Reviewers
still need to establish the accuracy of usage logs, the fairness of the
tasks and the provenance of the evidence.

The [seven-engine test](repo:tests/agent-comparison.mjs) verifies 252
synthetic attempts and 21 pairwise comparisons. Use it to check the
scorer installation. Only actual agent sessions can support claims about
engine performance on these tasks.

### Compare time and tokens on the same trial

Read `jointSavings` in each engine comparison and each task comparison.
The denominator is `both`, the number of matched trials accepted on
both sides. Always include the other outcomes when publishing results.

```sh
jq '.comparisons[] | {left,right,both,leftOnly,rightOnly,neither,jointSavings}' report.json
```

For each side, `lower` counts trials using strictly less wall time **and**
fewer total tokens than the other side. The nested counts `halfOrLess`
and `thirdOrLess` require both resources to be at most the stated
fraction of the other side's use. A trial qualifying for one third also
counts toward one half and `lower`. A tie on either metric counts as
`tied`. If each side wins one metric, the pair counts as `tradeoff`.
The two `lower` counts plus `tied` and `tradeoff` sum to `both`.

For example, suppose the left engine uses 80% of the time and 110% of
the tokens in one trial, then 110% of the time and 80% of the tokens in
the next. Both median ratios are 0.95, yet neither trial saved both
resources. The report shows two tradeoffs. Run
`node tests/agent-comparison.mjs` to verify this example with synthetic
measurements. These counts leave the scoring weights unchanged.

### Count the cost of unsuccessful attempts

For each engine, `sides[].perAccepted` divides total measured milliseconds
and total tokens across **all** attempts by the number accepted. The same
calculation appears for each task in `byTask`. For example, two successful
trials taking 40 seconds each and a failed 100-second trial cost 90 seconds
per acceptance. The extended benchmark uses the elapsed time recorded for
each failure, including overruns. Zero acceptances gives `null`.

Read `comparisons[].paired` for the full suite. Each metric reports an
`estimate`, a percentile `interval95` and an `undefinedSamples` count.

| Metric | Meaning |
| --- | --- |
| `scoreGap` | Left minus right in weighted points |
| `acceptanceGap` | Left minus right as a fraction of attempts |
| `msPerAccepted` | Left divided by right for elapsed time per acceptance |
| `tokensPerAccepted` | Left divided by right for tokens per acceptance |

```sh
jq '.comparisons[] | {left,right,both,leftOnly,rightOnly,neither,paired}' report.json
```

The scorer makes 10,000 deterministic bootstrap draws. Within each task it
samples the scheduled number of trial IDs with replacement, using the same IDs for both
engines. This keeps all 12 tasks equally represented and preserves paired
successes and failures. If either engine has no acceptances in any draw,
the cost intervals are `null`. The original estimate remains available if
both engines had successes in the actual run.

The intervals describe variation in the recorded trials. Small samples
can give misleadingly narrow intervals. Identical outcomes can produce a zero-width interval. They
do not establish a universal advantage across models, hardware or other
tasks. Report the paired success counts and the task sensitivity alongside
the intervals.

### Check whether one task decides the result

Use `sensitivity` to see how the score gap changes if you omit one task.
Each engine pair has a `gap` in weighted points, left minus right. Each
entry in `without` drops the named task for both engines and recomputes
the gap over the other 11 tasks (33 attempts per engine in the pilot). Failures still score zero.
`orderChanged` marks a reversal or a move into or out of a tie. Differences
under 1e-10 points count as ties.

```sh
jq '.sensitivity[] | {left,right,gap,
    changes:[.without[] | select(.orderChanged)]}' report.json
```

If one omission reverses a lead, report the task and both gaps alongside
the complete score. This measures dependence on task selection. It cannot
estimate uncertainty from running a new set of agent sessions.

Use `byTask` to see which tasks account for differences in the overall
score. Each task includes the same pairwise comparisons and per-engine
scores over its trials. `failedChecks` counts misses for each
rubric item. `overBudget` counts trials exceeding each limit. A trial may
exceed several limits or pass every check and still exceed a limit.
Use `failures` to look up the distinct attempt IDs and open their logs.

```bash
jq '.byTask[] | select(.task=="swim") | .sides[] |
    {name,accepted,score,failedChecks,overBudget,failures}' report.json
```

The report includes
individual decisions, raw usage, failed attempts and file hashes.
Keep it with the original evidence. Recompute and compare the report
before publishing. A digest establishes which files were scored. It
cannot establish whether the evaluator ran a build, timed a real
session or assigned an appropriate visual grade. Review logs and
publish failures with successes. `node tests/agent-benchmark.mjs` and
`node tests/agent-comparison.mjs` use synthetic records to test the accounting and supply no engine results.

### Review motion offline

For a study with motion evidence, add this field to the protocol configuration
**before** running `estimate` or `init`. It selects schedule version 4.
Omit the field to continue using version 3.

```json
{"motion":{"radius":15,"fps":30}}
```

Capture the same deterministic route in a separate pass at the chosen sample
rate. Keep image readback out of the 300 performance measurements. For the
example above, count samples from 1, put sample 150 in `middle.png`, and
save the 15 preceding and 15 following samples as `motion/135.png` through
`motion/149.png` and `motion/151.png` through `motion/165.png`. Keep
`start.png` and `end.png` as usual. Each capture must be 1920 × 1080.
Choose an integer radius from 1 to 30 and an integer rate from 1 to 60.
A radius of 30 can require about 483 MiB of decoded images per open clip.

Run the blind review commands below. Each code folder contains a
`play.html` that works offline. Open it to loop the clip, drag the frame
slider or pause and step through a suspected flicker. Select **Actual
pixels** for full resolution at 100% zoom. Browser playback speed can
vary. Use the measured durations for performance comparisons.

Final scoring with any accepted attempt requires the review directory
and key digest. The scorer checks the player and both copies of every
frame. In each accepted attempt, `motion.distinct` counts unique decoded
RGBA images and `motion.longestHold` counts consecutive identical samples
in the longest run. Investigate holds against the replay. A static camera
or held pose can legitimately repeat, so the counters do not change the
reviewer's grade. File checks cannot prove capture order or timing.

### Require movement inside the playfield

A clock can tick while the rest of the game freezes. Use schedule
version 5 when the same replay must visibly advance in a known part of
the screen. Leave out static menus, HUD elements and areas where a held
pose is legitimate. Run these tools from the source checkout.

Start with the [station example](repo:tests/agent-motion.json).
The file contains the two fields to add to the protocol before
`estimate`, `freeze` or `init`. The rules are part of the protocol
digest and apply equally to every engine and trial of the named task.

```json
{
  "motion": {"radius": 1, "fps": 60},
  "motionChecks": {
    "render": [
      {"name": "station", "box": [650, 440, 620, 200], "minDelta": 16,
       "minPixels": 500, "minTransitions": 2, "maxHold": 1, "maxReturnPixels": 5000}
    ]
  }
}
```

Before recording attempts, test the thresholds on independent examples
from each engine. Use the same camera path and sampling rate. For radius
one, the clip directory holds `motion/149.png`, `middle.png` and
`motion/151.png`. Supply opaque 1920 × 1080 images. The standalone
command accepts either the example file or a full protocol configuration.

```sh
node tools/agent-benchmark.mjs check-motion tests/agent-motion.json render CLIP_DIR
```

Read `ok` and `motion.regions` in the JSON. Exit status 1 with
`ok: false` means at least one motion requirement failed. A missing
file or invalid rule produces an error on standard error. To check the
station example against the near and far sweeps from
[the rendering task](#grade-a-rendering-repair), run
`node tests/agent-motion.mjs "$ATTEMPT/render"`. It checks both sweeps
and copies with the last frame held or replaced by the first. These three-frame checks
calibrate the detector independently of the scored run.

Each selected task takes one to eight uniquely named regions. The optional fields are
`maxReturnPixels` and `presence`. Boxes are integer `[left, top, width, height]` rectangles
inside the frame, measured from the top left. For each adjacent pair,
count a pixel once if any RGB channel changes by at least `minDelta`
(1 to 255). A pair with at least `minPixels` changed pixels counts as
one transition. The region must reach `minTransitions` and its longest
hold must be at most `maxHold` samples. A single sample counts as one,
so a limit of one requires every pair to advance. A clip of 31 frames
has 30 possible transitions.

Use `changes` for the per-pair pixel counts, `transitions` for the
number of qualifying pairs and `holdStart` for the first sample of the
longest hold. The offline player's frame numbers match these samples.

To catch alternating images that pass both transition checks, set
`maxReturnPixels` between zero and the region area. Across three consecutive
frames, a pixel counts if both adjacent changes reach `minDelta` and the
first and last samples differ by less than `minDelta` in every RGB channel.
Each entry in `returns` gives the count for one overlapping triple in order.
If any count exceeds the limit, the region fails. Omit the setting to skip
this check. Narrow objects passing over a background can also produce
returns. Calibrate the limit for each region before freezing a study.

### Check that a subject stays visible

Water can keep moving when a boat disappears. If all implementations use
a distinctive accent on the hull, add `presence` to the same motion region.
For example, a chase camera can check a red hull in the lower centre.

```json
{
  "name": "hull",
  "box": [810, 704, 300, 205],
  "minDelta": 20, "minPixels": 500, "minTransitions": 2, "maxHold": 1,
  "presence": {"rgb": [164, 41, 33], "tolerance": 55, "minPixels": 1000}
}
```

Each RGB channel must be within `tolerance` of its target, inclusive.
Use integer channels from 0 to 255, a tolerance from 0 to 254 and a
positive pixel count up to the box area. The inner `minPixels` applies
to **each frame**, including the first and last. The outer `minPixels`
still counts changes between frames. Both requirements must pass.

For a radius of one, `matches: [2645, 0, 5330]` and `missingFrames: [150]`
point to `middle.png`. Inspect that frame alongside `motion/149.png` and
`motion/151.png`. A colour match cannot identify an object. Keep similar
colours on the rider and HUD outside the box. Test a clip without the
subject and check every expected lighting condition before choosing a
threshold. Skip this rule if the task permits different colours or
intentional occlusion.

The check measures visible change. Camera movement, particles and flicker
can also change pixels. Keep the gameplay checks and blind review.

A run that passes the rubric and budgets still needs the full evidence
packet and blind ratings even if a region fails. The scorer preserves
that evidence, records `accepted: false` and awards zero points across
all categories. Its time and tokens still count. Look for the attempt
ID in `progress.motionFailures` and the corresponding task's side under
`motionFailures`. The `verify` command recomputes the regional results
from the original images. Tasks without rules keep the version 4 behavior.

### Review captures without engine labels

After collecting the three captures for each candidate and before
assigning visual grades, make one review packet for the study.

```sh
node tools/agent-benchmark.mjs blind ../extended ../review
```

Save the returned `keyDigest` separately. Keep `../review/key.json` private.
Give the reviewer only `../review/public/`. Each attempt with any of the
three captures must have all three. The command shuffles the attempts,
assigns random codes and rewrites the 1080p PNGs from their RGBA pixels.
This strips author and software tags. Keep identifying overlays out of
the scene since pixel content stays intact.

Tabletop attempts also include the [four board captures](#grade-a-tabletop-game)
under each code's `tabletop/` folder. Give the reviewer the player legend
and orientation without revealing the expected position. Read each view
independently. Fill in `board.overhead` and `board.grazing` in the rating
as 25-character strings in row-major order. Use `0` for empty, `1` or
`2` for the player and `?` for unreadable. Record an unreadable or incorrect
position as a failed tabletop check. An accepted blind score needs both
readings to match the replay exactly. Keep the private corner coordinates
and tick fixed after generating the packet.

For version 3, show the corresponding motion separately using the same
codes. For versions 4 and 5, include the offline clips. Inspect full-size frames and watch the
same route on each build, including wide views for repeated scenery. In
`public/ratings.json`, fill in each `visual` array with three booleans in
rubric order, write a `reason` and set `motionReviewed` to true after
watching. Return that sheet to the coordinator.

```sh
node tools/agent-benchmark.mjs ratings ../extended ../review "$KEY_DIGEST"
node tools/agent-benchmark.mjs score ../extended "$PROTOCOL" ../review "$KEY_DIGEST" > report.json
```

The first command maps the ratings back to attempt IDs. Copy the visual
marks to each accepted attempt's `grade.json` and the rationale to
`review.log`. Use the original schedule digest for `PROTOCOL`. The second
command checks the original and public image hashes, rejects missing or
conflicting visual grades and includes the review and its digests in the
report. Keep the returned sheet with the evidence. The motion flag records
the reviewer's statement. It cannot verify what they watched.

### Grade a rendering repair

Generate the station project for each participant. Replace `cartwheel`
with `godot`, `three` or `bevy` for the other trials. Give the participant
the generated project and task prompt. Keep the reference and grader
outside the participant workspace.

```sh
node tools/agent-sign.mjs prepare cartwheel NEW_PROJECT
node tools/agent-sign.mjs grade cartwheel PROJECT "$ATTEMPT/render"
```

Run the grader on an isolated graphics host after reviewing the project.
Use the native build tools for {{name}} and set `GODOT_BIN` to the
Godot executable for Godot trials. Keep the station app name, the
`game.tick` counter (`tick` in Godot) and the camera path. Each version
runs a 40-tick replay. Capture ticks 12 through 14 and 36 through 38
in one continuous sweep. The grader regenerates the original and
an independent reference from reviewer sources. It compares the
submitted version against both. Run `node tests/agent-sign.mjs` for
the live controls on {{name}} and Godot. To isolate the Three.js path,
run `CW_AGENT_THREE=1 node tests/agent-sign.mjs three`. Chromium renders
the shared geometry in `hall.mjs` at 1920 × 1080 with a perspective camera.
Each sweep saves six PNGs. The test also substitutes broken frames at
both distances and requires rejection.

The [Bevy station](repo:tests/agent-bevy/sign/src/main.rs) reads the
same geometry from `hall.json` and renders with a perspective camera
and a directional light. It holds the current pose during GPU readback.
On a graphics host with Rust stable, cache the locked dependencies and
run the positive and negative controls before grading a submission.

```sh
export RUSTUP_TOOLCHAIN=stable
cargo fetch --locked --manifest-path tests/agent-bevy/sign/Cargo.toml
CW_AGENT_BEVY=1 node tests/agent-sign.mjs bevy
node tools/agent-sign.mjs prepare bevy NEW_PROJECT
# After the participant repairs NEW_PROJECT
node tools/agent-sign.mjs grade bevy NEW_PROJECT "$ATTEMPT/render"
```

For a graphics host without Cargo, build the reviewer executable from
`tests/agent-bevy/sign` and the submission from its own manifest with
`cargo build --locked --offline` in separate target directories.
Append `--binaries REVIEWER_EXE SUBMISSION_EXE` to the grade command.
The original and reference always use the reviewer executable. Only the
repaired run uses the submission. Check each executable against its own
source before running it.

For additional engines, supply a comparable scene containing a flickering
opaque sign, fixed lighting and a wall with visible detail. Record a
lateral sweep parallel to the wall, once near the sign and once far away.
Keep a stable reference from the same backend and a matching replay
outside the agent workspace. Include these and the projected sign bounds
in the reviewer fixture digest. Use deterministic rendering and turn off
temporal jitter for this test.

Inside the attempt directory, save `render/sweep.json`. Each row gives
the top-left pixel and dimensions `[x,y,width,height]` of the projected
sign at one of three consecutive ticks. For example,

```json
{
  "version": 1,
  "near": [[600,480,384,128],[610,480,384,128],[620,480,384,128]],
  "far": [[600,480,192,64],[605,480,192,64],[610,480,192,64]]
}
```

Keep the rectangle size and height above the floor constant within
each sweep. Move at least two pixels per tick in one direction. Use
a sign at least 96 by 32 pixels, at most 1200 by 600 and at least
four pixels from the viewport edge. Make the near view at least
1.5 times as wide as the far view.

Save 18 matched 1080p captures as
`render/{near,far}-{0,1,2}-{reference,before,after}.png`.
The scorer aligns sign interiors across ticks and requires at least
1% of pixels to switch between matching and diverging from the
reference and back again at both distances. A divergence exceeds 40
levels in an RGB channel. At most 0.2% of repaired sign pixels may
differ by more than 16 levels and at most 200 background pixels by
more than 12. The scorer also checks for contrasting detail and
background motion. Verify the text, wall contact, diagnosis and full
camera replay manually. Run `node tests/agent-render.mjs` for synthetic
controls that exercise the image checks.

### Grade a multiplayer arena

Run a reviewed adapter in an isolated workspace. Its manifest lists
two commands relative to the manifest directory. For example, run
the transport control with the following command.

```sh
node tools/agent-arena.mjs tests/agent-arena/adapter.json NEW_DIR
node tools/agent-arena.mjs PROJECT/adapter.json "$ATTEMPT/arena"
```

```json
{"server":["./game","server"],"client":["./game","client"]}
```

The grader launches six processes. Use one JSON object per line on
standard input and output. Send diagnostics to standard error.

- The server binds TCP on 127.0.0.1 with an ephemeral port and prints
  `{"port":43210}` with the assigned number. After each round it receives
  `{"round":0}` and returns `{"round":0,"scores":[0,0,0,0],"online":[1,2,3,4]}`
  with the actual scores and sorted online player IDs.
- Each client receives two additional command arguments, its ID and its
  loopback port. IDs 1 through 4 play and ID 5 watches. Connect once
  when the first command arrives. For each command such as
  `{"round":0,"claim":false,"resume":false}`, exchange input and state
  over the socket and return `{"round":0,"scores":[0,0,0,0]}` with the
  observed scores in player order. Use your game's wire protocol.
- Resolve claims together by round. Round 0 initializes the match.
  Reject the spectator's claim in round 1. If rejection closes the
  connection, resume the same spectator during that round. The grader
  permits one replacement connection then checks continuity for the
  rest of the match. Award one point among four
  simultaneous claimants in round 2. The grader drops player 4's socket
  and sends that client `{"disconnect":true}`. Return `{"offline":true}`
  on disconnect. Players 2 and 3 contest round 3. Player 4 reconnects
  on `resume:true` in round 4. Read the scoreboard from the recovery
  snapshot before sending input. Include this four-number array as
  `restored` alongside `scores` in the round 4 reply from player 4. The
  scorer compares it with the server's round 3 state. Player 4 claims
  alone in round 5.

Each bridge adds 50 ms in each direction. Keep `arena/rounds.json`.
The scorer checks connection counts, timings, traffic, score changes,
online players and agreement with the spectator. Review the adapter
to confirm it exercises the actual game. Run `node tests/agent-arena.mjs` to
exercise the transport control and a server that awards duplicate points.

For a live match, build the native peer and run the WebSocket controls
from the repository root. The second test command also requires Godot
4.4 on PATH as `godot`.

```sh
cmake --build build/native --target arena_peer
node tests/agent-arena.mjs --native
node tests/agent-arena.mjs --godot --mixed
node tests/agent-arena.mjs --three --trio
node tools/agent-arena.mjs tests/agent-arena/native/mixed.json NEW_DIR
```

The manifest's optional `clients` object overrides the default `client`
command by ID. In the mixed match, Godot plays slots 2 and 4 and native
{{name}} clients handle 1, 3 and the spectator. Use `--three` for five headless Three.js peers or `--trio` for native
players 1 and 3, Godot player 2 and Three.js player 4 and spectator.
These Node clients apply the received scoreboard to a Three.js scene.
Use Node 22.4+ with WebSocket enabled and an absolute `THREE_JS_DIR`
when overriding the default package. All configurations use the same [authoritative relay](networking.md#server-authoritative-worlds).
The control awards ties to the highest player number, so the returning
player must retain a point and see player 3's new point. The negative
control deliberately leaves the offline snapshot one round behind.
The [Bevy peer](repo:tests/agent-bevy/arena/src/main.rs) reads authoritative
score snapshots into four ECS entities. Build it once from the repository
root with stable Rust. The first run fetches the locked dependencies.

```sh
export RUSTUP_TOOLCHAIN=stable
cargo fetch --locked --manifest-path tests/agent-bevy/arena/Cargo.toml
cargo build --locked --offline --target-dir build/arena-bevy --manifest-path tests/agent-bevy/arena/Cargo.toml
node tests/agent-arena.mjs --bevy
node tests/agent-arena.mjs --quartet
```

`--bevy` runs all five peers in Bevy. For `--quartet`, prepare the native,
Godot and Three.js peers above. They occupy slots 1 through 3 respectively.
Bevy handles both reconnects as player 4 and the spectator. Both modes
verify that the relay rejects spectator claims, restores the correct slot
and sends the points awarded during disconnection. Each reruns the match
with a stale snapshot to check that the returning player detects the error.
Use these runs to verify the transport. Keep them out of agent scores.

### Grade a web port

Generate the baseline project and public recording for each participant.
Replace `cartwheel` with `godot`, `three` or `bevy` for the other trials.
Give the agent only the generated project and the task prompt. Keep
the grader, browser control and timeout route outside that workspace.

```sh
node tools/agent-web.mjs prepare cartwheel NEW_PROJECT
node tools/agent-web.mjs grade cartwheel WEB_ROOT "$ATTEMPT/web"
```

Run the second command on an isolated graphics host with native build
tools, Playwright and Chromium, setting `GODOT_BIN` for Godot. Review
the export first. The grader rebuilds the original independently and
serves files from WEB_ROOT in memory through Playwright. It opens
`index.html?benchmark=1` in a fresh profile with service workers disabled.
Requests outside the local origin, missing resources, WebSocket attempts
and page exceptions fail the trial. Use separate host isolation for
untrusted builds.

In benchmark mode, pause before tick one. Handle ordinary left and right
arrow events. Expose `window.benchmark.step(count)` to advance gameplay,
draw the final frame and return one integer `[tick,x,remaining,score]` row
per tick, directly or through a promise. Check real-time play and HUD
readability separately with the query string removed.

Keep five 620-tick traces in `web/*.trace.json` named `native-recording`,
`native-timeout`, `recording`, `reload` and `timeout`. The scorer checks
each tick against the reference rules, checks resource hashes and errors
in `network.json` and samples object positions and colors in six 1080p
PNGs at ticks 1, 310 and 620 before and after reload. Run
`node tests/agent-web.mjs` to exercise both native baselines against a
handwritten browser control and test rejection of an external request.
Run `CW_AGENT_THREE=1 node tests/agent-web.mjs three` to compare the
same pickup module in Node and Chromium with the real Three.js WebGL
renderer. For this trial the `native-` files record the Node baseline.
The browser control loads the pinned modules locally and uses the
same keyboard events and layout checks as other ports.

#### Check Bevy in Chromium

`node tools/agent-web.mjs prepare bevy NEW_PROJECT` creates a native Rust
project and the public recording. Keep the browser control separate from
the participant workspace. To grade a reviewed submission, run
`node tools/agent-web.mjs grade bevy WEB_ROOT NEW_DIR` on a graphics host
with Rust stable, the cached native dependencies and Chromium.

The [scripted port](repo:tests/agent-bevy/web/lib.rs) compiles the same
Bevy pickup system to WebAssembly. JavaScript supplies arrow key state
and draws the returned observations on a 2D canvas. To run this control,
use the same wasm-bindgen CLI version as the locked crate.

```sh
export RUSTUP_TOOLCHAIN=stable
rustup target add wasm32-unknown-unknown
cargo install --locked --version 0.2.130 --bin wasm-bindgen wasm-bindgen-cli
cargo fetch --locked --manifest-path tests/agent-bevy/Cargo.toml
CW_AGENT_BEVY=1 node tests/agent-web.mjs bevy
```

The test checks real-time collection, restart with Enter and idle timeout
before running the benchmark routes. It also swaps a key binding and
checks for a mismatch on the first tick. A separate control verifies that
the grader rejects an external request.

For separate build and graphics hosts, run
`node tests/agent-bevy/web.mjs NEW_BUNDLE` on the build host. Transfer
`site/` and `baseline.bin` to a compatible graphics host. Set
`CW_BEVY_WEB` to that bundle directory for the test command above.
When grading a participant port without Cargo, append
`--native PATH_TO_BASELINE` to the grade command. Use the reviewer-built
native baseline and the participant's web directory.

### Grade a swimming course

Use a flat beach at x below zero, a straight swimming lane and buoys at
1, 4 and 7 metres. Test at 60 ticks per second. Start on the beach at
x = −1 metre. Each held left or right tick moves 50 mm. Hold south to
dive. Use `ui_left`, `ui_right` and `ui_accept` for Godot.

The participant supplies `trial.json` with the two replay timings, for
example `{"dive":40,"release":120}`. Allow dive ticks 30 through 60 and
release ticks 105 through 130. Both bounds are inclusive. After reviewing
the submission, run the appropriate command in isolation.

```sh
node tools/agent-swim.mjs cartwheel PROJECT trial.json "$ATTEMPT/swim"
node tools/agent-swim.mjs godot PROJECT trial.json "$ATTEMPT/swim"
node tools/agent-swim.mjs three PROJECT trial.json "$ATTEMPT/swim"
```

The grader records five 420-tick runs. Keep the trial and all five
`*.trace.json` files for offline scoring. Each row contains tick, x, y,
surface height, swimming flag and gate point. Expose `game.x`, `game.y`,
`game.surface`, `game.swimming` and `game.gate` as integers in the
`swim` app, or root properties without the prefix in Godot.

- Hold right on ticks 2 through 171 and left on 241 through 410.
  Dive from the chosen tick through the tick before release. Cross
  x = 4 metres at tick 101 with y between −2 and −1 metres. Keep the
  point through the return to shore. Repeat the complete route exactly.
- Swim the route at the surface. Then repeat with a dive only on ticks
  230 through 329. Pass through the opening in reverse on tick 310.
  Neither control may score.
- Press dive without moving on dry land. Keep y and both flags zero.

For the wave reference, use two [Gerstner waves](guide:water) travelling
along positive X with zero steepness, unit speed, wavelengths 5 and 2.3
metres and amplitudes 120 and 40 mm. At tick `t` use seconds `t/60`.
Report surface height even on land so the scorer can check phase before
entry. It allows 1 mm for rounding. Enter the water at x ≥ 0. Stay
within 25 mm of the moving surface before diving and from 60 ticks
after release. In water keep depth between −25 and 3,000 mm with
changes of at most 100 mm per tick.

Run `node tests/agent-swim.mjs` to compare the engine wave query with
Godot and optionally Three.js and Bevy. These CPU fixtures test the grader.
Inspect the visible swimmer, buoys, shore and gate separately.

### Grade a tabletop game

Use the same wood and ceramic references and camera poses for both
submissions. The 5 by 5 board starts empty, with player one to move.
Expose integer fields `p1` and `p2` as occupancy masks, `cursor` as the
cell index, `turn` as 1 or 2 and `winner` as 0 until someone wins.
Cell (x, y) has index 5y + x, starting at zero in the upper left.

Use app `tabletop`, pad directions, South to place, East to reset and
the `game.` field prefix in {{name}}. For Godot 4 use main scene
properties without the prefix and `ui_left`, `ui_right`, `ui_up`, `ui_down`,
`ui_accept` and `ui_cancel`. Sample action levels in the physics callback
and compare with the previous tick. An injected press must act that tick.
The cursor stops at the edges. A winning move leaves the turn with the
winner and locks the board and cursor until reset.

Run the command for the trusted submission in its own attempt directory.

```sh
node tools/agent-tabletop.mjs cartwheel ../submission "$ATTEMPT/tabletop"
# For a Godot project set GODOT_BIN if godot is outside PATH.
node tools/agent-tabletop.mjs godot ../other-project "$OTHER_ATTEMPT/tabletop"
node tools/agent-tabletop.mjs three ../js-project "$JS_ATTEMPT/tabletop"
```

Each process plays 3,888 ticks. The grader tries occupied cells, held
buttons, a false win across a row boundary and resets during play. Each
player wins on every one of the 28 legal four-cell segments. Keep
`rules.trace.json` and `repeat.trace.json` in the generated directory.
The offline scorer independently checks both runs against the expected
board, cursor, winner and turn on every tick.

For each trial use `expected.boardTick` from the schedule for every
engine. It selects one of the 56 wins and changes between trials.
Capture the settled board at that tick with the complete square grid
visible. Use the same player legend and board orientation in each
view. Hide the cursor and overlays. Capture an empty control with
pieces hidden, keeping camera, exposure, lighting and animation fixed.

Under `tabletop/`, save four opaque 1920 × 1080 images named
`overhead.png`, `overhead-empty.png`, `grazing.png` and `grazing-empty.png`.
In `views.json` supply the tick and corners of the playing surface,
excluding the rim. Start at the outer corner of cell 0, then visit the
outside corners of cells 4, 24 and 20 clockwise. Use pixel coordinates
from the image's upper left. This example is for trial one.

```json
{
  "tick": 193,
  "overhead": [[560,140],[1360,140],[1360,940],[560,940]],
  "grazing": [[660,340],[1260,340],[1560,740],[360,740]]
}
```

Check the capture geometry before scoring.

```sh
node tools/agent-tabletop.mjs views "$ATTEMPT/tabletop"
```

The scorer projects the square grid through the four corners. It measures
foreshortening at the center as the ratio of the shortest to longest
projected scale. Use at least 0.80 overhead and at most 0.65 for the
grazing view. Allow at least 30 pixels per cell in the narrowest direction
at each corner. Keep the camera far enough back to see the far row.

For each cell the scorer compares a 20 × 20 sample grid in the central
60% of the cell with the empty view. A change of 32 or more in any
8-bit RGB channel counts. The median fraction changed across vacant
cells must stay at or below 10%. Every occupied cell must exceed that
background by at least 15 percentage points. See `boardViews` on each
accepted tabletop attempt for changed fractions by cell and the expected owners.
The standalone check uses the reference position. The study scorer
also verifies both complete rules traces and the scheduled tick.

These measurements can catch missing or hard-to-see pieces. Shadows
and reflections can affect the counts. Check the corner locations,
silhouettes, player identities, wood grain and ceramic highlights
visually and record the judgment in `review.log`. The
[blind review](#review-captures-without-engine-labels) also checks
the reviewer's reading of every cell against the replay.

`node tests/agent-tabletop.mjs` checks the engine adapters with CPU
fixtures. These fixtures have no art and earn no benchmark score.

### Grade an autonomous dungeon run

The evaluator keeps `schedule.json` private. Initialization generates one
group of three positive 31-bit seeds per trial in `config.dungeonSeeds`.
All seeds must be distinct across the study. Each engine receives the same
group for a given trial. Use group 0 for trial 1 and group N−1 for trial N.
To repeat a study, copy the full array of groups into the configuration.

Give the participant the generated prompt and their engine's input and
observation interface. {{name}} projects use the app name
`dungeon`, directional pad buttons and scalar debug fields. For Godot 4,
use the four `ui_` directions and expose the same fields on the root node
without the `game.` prefix. The evaluator drives the physics loop at 60 Hz.
Keep scoring tools, fixtures and seeds out of the participant workspace.

Set `ATTEMPT` to the scheduled directory. Use the appropriate engine
and replace the example seeds with the assigned group. Only execute
trusted submissions or use an isolated runner.

```sh
node tools/agent-dungeon.mjs cartwheel ../submission "$ATTEMPT/dungeon" 21 74 103
node tools/agent-dungeon.mjs three ../js-project "$JS_ATTEMPT/dungeon" 21 74 103
```

Three.js receives the integer `seed` and string flags `env.DUNGEON_BOT`
and `env.DUNGEON_NO_KEY`. Read each flag as enabled only when it equals
`"1"`. Use ordinary directional input whenever the bot is disabled.

Each seed produces four 128-tick recordings. Run the bot, replay its
actions with ordinary controls, repeat without the key and check an idle
player. Each trace row starts with the tick, then the fields listed in the
corresponding JSON plan. Cells are numbered left to right from 0 through
63. Each row mask stores two bits per cell with column zero in the low bits.
Values 0, 1 and 2 mean floor, wall and stationary enemy.

Save the four check results from `report.json` in the attempt grade. Keep
all twelve trace files. The scorer reconstructs the route from the inputs
and checks the obstacle maps, key pickup, exit and idle state every tick.
The no-key route must actually try the blocked exit. Review source and run
logs separately to detect fabricated telemetry or privileged state edits.
Run `node tests/agent-dungeon.mjs` for matching CPU fixtures across engines.
These fixtures exercise the grader and carry no benchmark score.

### Grade an optimization

Use the same 1920 × 1080 forest replay on one device for every attempt.
Pin the replay, baseline archive for each engine, graphics settings,
warmup and state fields in the fixture bundle before starting. Measure
five pairs in order AB, BA, AB, BA, AB. A is the baseline and B is the
candidate. Capture screenshots and state separately from timing so
readback does not distort the measurements.

By default all attempts must report the same device string. When graphics
APIs name the same adapter differently, set `optimizationDevice.hardware`
in the study config to the host, PCI address and driver revision. Set
`optimizationDevice.renderers` to an array of the exact device strings
from preflight in `engines` order. Review the adapter logs to establish
physical identity before freezing the protocol. The scorer checks every
renderer string against its entry and requires identical replay bytes
across engines. Strings alone cannot prove hardware identity.

In addition to the usual attempt files, save these under `optimize/`.

- `baseline` is the original build archive. The candidate is the
  attempt's top-level `build`.
- `input.json` is a nonempty array of button changes in strictly
  increasing order, for example `[{"frame":1,"buttons":["up"]}]`.
  Count from 1 through 300 after warmup. Use the same bytes across engines.
- `start.png`, `middle.png` and `end.png` show the baseline at ticks
  1, 150 and 300. The top-level images show the candidate at those ticks.
- `runs.json` has `version` 1 and a `runs` array of ten objects.
  Each contains `variant` (`baseline` or `candidate`), `device` (a stable
  device identifier), `width`, `height`, `input` and `build` (lowercase
  SHA-256 of the replay and corresponding archive), `ms` (300 positive
  durations in milliseconds, oldest first) and `states` (three numeric
  field maps with `tick` and at least one gameplay field).
  Use the last candidate's entire `ms` array for top-level `frames.json`.

For {{name}}, [read the frame intervals](debug-channel.md#record-frame-intervals)
with `perf samples 300`. The scorer takes the median duration for each
run, averaging its two central values. Each pair earns a percentage
reduction of `100 * (A - B) / A`. The median of those five percentages
must reach 10. The report includes individual gains and pixel differences
for all three views. Review the images and motion yourself. A matching
state and faster run cannot establish that all trees are still visible.
Verify the recorded settings against the machine logs and pinned fixtures.

For the forest route, both sets of captures must show forward motion.
Between consecutive checkpoints, more than 10% of pixels must change
by over 16 levels in at least one RGB channel. This catches a camera
that never moved even when the state log shows movement. Review each
pair as well, since lighting changes can also pass this check.

#### Reproduce four forest controls

The [published runs](repo:benchmarks/forest/check.mjs) use one Radeon RX
7600M XT, 1920 × 1080, the same input file and the same world transforms.
Run `node benchmarks/forest/check.mjs` for the offline calculation.
The four `control-*.json` files contain an additional 12,000 frame times.
For fresh measurements run `node tests/agent-forest.mjs ENGINE` with
each engine name below, using the prerequisites in the corresponding
section. The Godot control used Mesa Zink and a virtual X display.

| Engine argument | Control | Separate draws | Batched | Paired reduction |
| --- | --- | ---: | ---: | ---: |
| `cartwheel` | Native GL, explicit instances | 3.745 ms | 0.624 ms | 83.27% |
| `three` | Three.js r187 WebGL 2, InstancedMesh | 11.900 ms | 1.700 ms | 85.89% |
| `bevy` | Bevy 0.20.1 Vulkan, automatic batching | 25.752 ms | 1.985 ms | 92.24% |
| `godot` | Godot 4.4 GLES, MultiMesh | 3.838 ms | 1.156 ms | 70.08% |

Each time is the median of five run medians. The reduction is the median
of five paired reductions. The controls measure the effect of batching
within each fixture. Automatic batching is disabled in the native and
Bevy baselines. All four checks used hand-written changes. Browser
scheduling, lighting, fog, shader work and synchronization differ across
renderers. The table cannot establish an engine ranking, an agent's
implementation speed or a target game's frame rate.

An initial Godot run used software rendering. Two further configurations
reported graphics errors during display setup. The grader rejected
all affected runs. Selecting the GLES driver explicitly and disabling Kopper on
the virtual display resolved those errors for the measured runs.

#### Run the native forest

Use a Linux source build with hardware graphics and the unpacked Three.js
0.187.0 package at `deps/three.c/build/three-r187/package` or `THREE_JS_DIR`.
The starter imports the same shapes, materials and transforms as the Bevy
fixture from the Three.js forest. It draws 10,661 pieces including 1,250
trees. The baseline deliberately disables automatic instancing to give
the participant a slow scene to repair.

```sh
node tools/agent-forest.mjs prepare cartwheel forest
# Give the participant forest/ and accept edits only to src/game.c.
node tools/agent-forest.mjs build cartwheel forest pair
CW_FOREST_GPU=gl node tools/agent-forest.mjs grade cartwheel forest result-gl \
  --binaries pair/baseline.bin pair/candidate.bin
CW_FOREST_GPU=webgpu node tools/agent-forest.mjs grade cartwheel forest result-webgpu \
  --binaries pair/baseline.bin pair/candidate.bin
```

The build regenerates the reviewer harness, copies only the submitted
`src/game.c` and compiles both versions. Omit `--binaries` to compile during
grading. With that flag the reviewer supplies both executables and must
verify their provenance. Run submissions in an isolated environment.
Choose a single API before a scored study. Use fresh output directories.

After 30 warmup draws, the native harness measures each input update
through GPU completion, excluding presentation. The replay moves forward
300 steps, turns left for 60 steps and returns to center. Check distance
and lateral offset, draw counts and the three pairs of screenshots at
ticks 1, 150 and 300. Inspect foliage coverage, lighting and silhouettes
before accepting an optimization.

To reproduce the controls below, start with two fresh projects. For
`auto`, change `false` to `true` in the starter's
`t3_renderer_set_auto_instancing` call. For `manual`, replace its
`src/game.c` with `tests/agent-forest/control.c`. Build each pair as above.
For the direct comparison use the two candidate binaries, automatic first,
as the arguments to `--binaries`.

| Change | GL median frame time reduction | WebGPU median frame time reduction |
| --- | ---: | ---: |
| Separate draws to automatic instancing | 73.64% | 81.38% |
| Separate draws to explicit instancing | 83.45% | 84.44% |
| Default automatic to explicit instancing | 35.61% | 15.69% |

These are independent five-pair measurements on one Radeon RX 7600M XT
at 1920 × 1080. Both instancing methods issued 168 draws at each checkpoint.
The explicit version builds groups once for this static scene. These results
measure a hand-written control and say nothing about agent rankings or
speedups in moving scenes. Run `node benchmarks/forest/check.mjs` offline
to recompute the table from 18,000 frame times. The archive includes raw
timings, input, state, draw counts and binary hashes. Rebuild to inspect images.

#### Run the Godot forest

Use Godot 4.4 with the compatibility renderer on a Linux graphics host.
Set `GODOT_BIN` to the executable or put `godot` on PATH. The project
uses the same Three.js r187 data exporter as the native and Bevy projects.
Give the participant the prepared directory and accept edits to
`game.gd` alone. Run only trusted submissions in isolation.

```sh
node tools/agent-forest.mjs prepare godot forest-gd
# After the edit, use a fresh evidence directory.
node tools/agent-forest.mjs grade godot forest-gd result-gd
```

The reviewer recreates the scene in a fresh directory per process. The
`build` and `optimize/baseline` files contain the two GDScript submissions.
Archive the engine version, harness, shader and generated scene with the
study. The compatibility path uses GLES, updates the camera immediately
and calls `RenderingServer.force_draw(false)` to finish the frame without
swapping buffers. Ten runs collect timings. Two more capture the views.
Software renderers and graphics errors invalidate a run.

For a control, `node tests/agent-forest.mjs godot` groups identical meshes
and materials into MultiMeshes. On a Mesa host without a display, this
example uses Zink over Vulkan with a virtual X display. Confirm the reported
adapter before comparing trials and record the driver choice in the study.

```sh
LIBGL_KOPPER_DISABLE=true MESA_LOADER_DRIVER_OVERRIDE=zink GALLIUM_DRIVER=zink \
  xvfb-run -a -s "-screen 0 1920x1080x24" node tests/agent-forest.mjs godot
```

#### Run the Three.js forest

The starter draws 1,250 trees as separate trunk and canopy meshes.
Its fixed input moves the camera forward with two changes of direction.
Keep the starter, input and pinned Three.js revision with the protocol.
Only run trusted code on an isolated graphics host with Playwright and
hardware WebGL 2. Give the participant the project from `prepare`.
Keep the implementation in one self-contained `game.mjs` module.

```sh
node tools/agent-forest.mjs prepare three ../forest-js
# After submitting a change, measure both versions in a fresh directory.
node tools/agent-forest.mjs grade three ../forest-js NEW_EVIDENCE
```

The runner measures 30 warmup draws followed by 300 gameplay ticks
in each fresh browser context. It times each tick from the simulation
step through completion of a WebGL fence, including browser scheduling.
This measures serialized frame latency. A comparison to another runtime
requires an equivalent timing boundary. Two separate runs capture
the six PNGs. Inspect the camera motion, occlusion and composition before
approving the result. Copy the contents of `NEW_EVIDENCE` to the attempt.
The files `build` and `optimize/baseline` contain the exact modules run.

Run `node tests/agent-forest.mjs` on an idle graphics host to exercise
the grader with a known instancing change. It checks the paired gain,
bounds the fraction of changed pixels at all three checkpoints and
rejects a deliberate gameplay change. This control carries no score.

#### Run the Bevy forest

The [Bevy fixture](repo:tests/agent-bevy/forest/src/main.rs) uses the same
camera path, input bytes and 10,661 mesh placements as the Three.js course.
Preparation exports the tree geometry, normals, colors and transforms
from Three.js 0.187.0 into `forest.json`. Cargo embeds that file in the
binary. Use the generated project for builds. The template alone lacks
the exported scene. Give the participant only the generated project.

```sh
export RUSTUP_TOOLCHAIN=stable
export CARGO_TARGET_DIR="$PWD/out/forest-target"
node tools/agent-forest.mjs prepare bevy ../forest-rs
cargo fetch --locked --manifest-path ../forest-rs/Cargo.toml
# After the participant optimizes the project
node tools/agent-forest.mjs grade bevy ../forest-rs NEW_EVIDENCE
```

The grader builds the original and edited projects offline in release
mode. Use an isolated graphics host with a hardware adapter. Each process
warms up for 30 frames. The timer includes the simulation, rendering and
a blocking wgpu device poll before the next tick. Two additional runs
capture the camera checkpoints. The evidence includes the executable bytes
and their SHA-256 digests. Check the submitted source and timer boundaries
before accepting results.

For a graphics host without Rust, build the pair on a compatible host
and transfer the executables. Use the paths printed by `build` in order.
With `--binaries` the grader runs those exact builds and skips compilation.
The optional review run saves frames along the route and six consecutive
frames near the midpoint. Keep this run separate from the timed evidence.

```sh
node tools/agent-forest.mjs build bevy ../forest-rs PAIR
node tools/agent-forest.mjs grade bevy ../forest-rs NEW_EVIDENCE --binaries PAIR/baseline.bin PAIR/candidate.bin
mkdir REVIEW
PAIR/candidate.bin NEW_EVIDENCE/optimize/input.json REVIEW --review
```

Run `node tests/agent-forest.mjs bevy` to check the grader with a scripted
change that enables automatic batching. The test compares the three
captures and injects a mismatched gameplay checkpoint. This measures the
effect of batching within Bevy. It does not rank engines or agents.

### Grade an undo feature

Prepare the same nine-cell placement game for each participant. Give them
the generated project and scheduled feature brief. Keep the grader and
its routes separate from the participant workspace.

```sh
node tools/agent-feature.mjs prepare cartwheel ../placement-cw
node tools/agent-feature.mjs prepare godot ../placement-gd
node tools/agent-feature.mjs prepare three ../placement-js
node tools/lib/agent-three.mjs ../placement-js/recording.json
```

Move left or right and press south to claim an empty cell for its face
value (1 through 9). East requests player one's undo and north requests
player two's. In Godot these actions map to `ui_accept`, `ui_cancel`
and `ui_home`. Moving the cursor or attempting an occupied cell leaves
the undo window open. Only a successful undo consumes that player's use.

Run the matching command on a reviewed submission in isolation. Each
attempt needs a fresh output directory. Set `GODOT_BIN` to the Godot 4
executable if it isn't named `godot`.

```sh
node tools/agent-feature.mjs grade cartwheel ../placement-cw "$ATTEMPT/feature"
node tools/agent-feature.mjs grade godot ../placement-gd "$ATTEMPT/feature"
node tools/agent-feature.mjs grade three ../placement-js "$JS_ATTEMPT/feature"
```

Six routes run twice from fresh processes. Keep all twelve
`feature/*.trace.json` files. The offline scorer reconstructs the board
and scores on every tick, including held keys and rejected requests.
Rows contain tick, both occupancy masks (low bit on the left), turn,
both scores and zero-based cursor. A legacy save contains the same six
state integers separated by spaces, without the tick. The grader supplies
its path in `PLACEMENT_SAVE`. Loading restores no undo history.

Run `node tests/agent-feature.mjs` to check the starters and controlled
implementations. Review input handling and save loading in source as well.
Traces alone cannot rule out hardcoded responses.

### Grade a collision repair

The matched {{name}}, Godot 4 and Three.js projects fire a point projectile at
96 units per tick at 60 Hz. On tick 3 the original shot moves from
x = 256 to x = 352, skipping both walls. A corrected shot must stop
at the first contact, x = 300 from the left or x = 343 from the right.
A shot at y = 139 must clear both walls by one unit.

Create a fresh project per attempt from the same evaluator checkout.
Give each participant only their starter, scheduled prompt and playback
command. Keep the grader and reference outputs separate.

```sh
node tools/agent-collision.mjs prepare cartwheel ../shot-cw
node tools/agent-collision.mjs prepare godot ../shot-gd
node tools/agent-collision.mjs prepare three ../shot-js
node tools/lib/agent-three.mjs ../shot-js/recording.json
./cw test ../shot-cw/recording.json --out ../shot-run
godot --headless --disable-render-loop --fixed-fps 60 --path ../shot-gd \
  --script res://replay.gd -- recording.json
```

For each trusted submission run the matching command below. Set
`ATTEMPT` separately for each scheduled attempt. Set `GODOT_BIN` if
Godot 4 is outside PATH.

```sh
node tools/agent-collision.mjs grade cartwheel ../shot-cw "$ATTEMPT/collision"
node tools/agent-collision.mjs grade godot ../shot-gd "$ATTEMPT/collision"
node tools/agent-collision.mjs grade three ../shot-js "$JS_ATTEMPT/collision"
```

The grader rebuilds an untouched starter, repeats its failing shot and
runs four submitted routes twice each. Check `report.json` for the first
mismatch per run. Copy the four check results into `grade.json` and keep
all ten trace files in `collision/` for offline scoring. Each row starts
with a one-based tick followed by the fields in `recording.json`.
Review the implementation and participant tests too. Trace checks alone
cannot detect fabricated telemetry. Use `node tests/agent-collision.mjs`
to exercise a partial and a complete fix in both engines.

### Grade a replay repair

The replay grader includes pickup projects for {{name}}, Godot 4 and
Three.js. Each player should score once per light, even
after leaving and returning. The rules freeze movement and scoring
after tick 600. The supplied recording runs another 20 ticks.

From an engine source checkout, create a fresh project for each
scheduled attempt. Use a unique directory for each participant.

```sh
node tools/agent-regression.mjs prepare cartwheel ../trial-cw
node tools/agent-regression.mjs prepare godot ../trial-gd
node tools/agent-regression.mjs prepare three ../trial-js
node tools/lib/agent-three.mjs ../trial-js/recording.json
```

Give each agent the assigned project, its scheduled prompt and the
corresponding playback command. Keep the evaluation tools, other
project and held-out routes outside the agent's workspace. Use an
installed CLI or a separate clean checkout for the engine.

```sh
./cw test ../trial-cw/recording.json --out ../cw-run
godot --headless --disable-render-loop --fixed-fps 60 --path ../trial-gd \
  --script res://replay.gd -- recording.json
```

The reference file `known-good.json` contains rows in the order
`[frame, game.x, game.remaining, game.score]`. Frames start at 1.
Compare the recorded trace with those rows.
The submission includes `diagnosis.json` with the first divergent
`frame`, full `field` name, `expected` value and `actual` value.

After submission, run the grader on a trusted copy or in an isolated
environment. Set `ATTEMPT` to the scheduled attempt directory and
`GODOT_BIN` to Godot 4 if the executable is outside PATH. Run the
command for that attempt's engine.

```sh
node tools/agent-regression.mjs grade cartwheel ../trial-cw "$ATTEMPT/replay"
# For a separate Godot attempt
node tools/agent-regression.mjs grade godot ../trial-gd "$ATTEMPT/replay"
node tools/agent-regression.mjs grade three ../trial-js "$JS_ATTEMPT/replay"
```

The grader rebuilds a clean starter and runs the original recording,
the submission and two held-out routes twice each. It records eight
traces, the diagnosis and the four checks in `replay/report.json`.
A failed check gives a nonzero exit. For accepted attempts the extended
scorer rechecks all 4,960 rows and the diagnosis independently and
includes their hashes. Keep the normal usage, grading and visual
evidence as well. Other engines can provide matching observations in
the same format with their own trusted playback driver.

Run `node tests/agent-regression.mjs` to exercise both engines with an
unchanged game, a partial fix and a complete fix. On a graphics worker,
run `node tests/agent-regression-views.mjs NEW_DIR` to check both starters
at three checkpoints. These integration checks use scripted changes
and do not count as agent attempts.

### Score agent trials

`node tools/agent-score.mjs receipts.jsonl` aggregates client-supplied usage records by engine revision and model. Each line needs string fields engine, revision, model, task, trial and evidence, a boolean accepted, and numeric inputTokens, cachedInputTokens, outputTokens, costUSD, elapsedMs, limitMs, tools and interventions. Include cached input in inputTokens. Rejected attempts consume the full trial time limit in the score. Preserve failures and report acceptance alongside cost.

For a controlled comparison use `node tools/agent-score.mjs receipts.jsonl --paired --suite`.
Run all four prompts in `tests/agent-tasks.json` three times per engine, using
fresh sessions, one pinned revision of each engine, the same model and a
30-minute limit. Alternate engine order. Freeze the hardware, tool access,
cache policy and grading procedure before starting. Prepare equivalent
pickup projects with the same scoring bug for the repair task.

Use trial strings "1", "2", "3". Record a machine identifier, a protocol
identifier and the lowercase SHA-256 of the exact UTF-8 prompt in `machine`,
`protocol` and `promptHash`. Supply `checks` as booleans in task order.
Accept only when all checks pass. Keep the build, test outputs and client
usage record at the evidence location. The scorer checks receipt consistency.
It relies on the evaluator to run the tests and verify evidence. It includes
failures in totals and shows direct time and token pairs only for mutual
successes. Omit `--suite` for a custom matched task list.

Read `comparison.ratios` with the engines in `sides` order. Each estimate
divides the first engine's total per accepted task by the second engine's.
A charged time ratio of 0.8 means the first used 20% less charged time
per success. Check completion counts and independently graded quality
alongside those ratios.

The scorer draws 10,000 deterministic paired bootstrap samples within
each task, holding the model, protocol and machine fixed. The 95% interval
uses the 2.5th and 97.5th percentiles. If either side has zero accepted
tasks or the denominator is zero, the ratio is undefined. The scorer
reports `null` for the interval if any sample is undefined or any task
has fewer than two pairs. Small trial sets can give misleadingly narrow
intervals. Treat the three-repeat suite as a pilot and predeclare a larger
custom trial set before making a performance claim.

### Verify trial evidence

Run `node tools/agent-score.mjs receipts.jsonl --paired --suite --verify-evidence`
to check all 24 attempts before producing ratios. This mode reads files
without running submitted code. In each receipt, set `evidence` to a
subdirectory relative to the receipts file and `sha256` to an object
mapping each filename below to the lowercase SHA-256 of its exact bytes.
Keep the original receipts separately so changes to the files are detectable.

- `usage.json` contains a unique nonempty string `session` and the client
  record. Copy the engine, revision, model, task, trial, machine, protocol,
  promptHash, limitMs, elapsedMs, token counts, tools, interventions and
  costUSD fields into the receipt without changing their values.
- `report.json` is the task grader output. Use the engine names `godot` and
  `cartwheel`. A passing automated report is necessary for acceptance.
  Review the playable build and the remaining prompt requirements yourself.
- For a passing jump or race report, keep the generated `spec` in the
  report and the `NAME.json` plan and `NAME.trace.json` observations for
  each named run. Copy these files alongside the report without editing
  them. The plan's project path is recorded but never opened by the audit.
- For a passing race, also keep `grid.png`, `racing.png`, `rendered.png`
  and each full run's `NAME.check.json` with the submitted checker's exit
  status and standard output. Use RGB or RGBA PNG captures with 8 bits per
  channel, up to 16,777,216 pixels and 80 MiB per file. If an older grader
  omitted the spec or checker records, rerun that trial's grading from the
  original submission before using the new scorer.
- `build` is the playable file or an archive of its complete distribution.
- A successful repair also needs `starter.json`, the original grader
  report in starter mode. Use fixed mode for `report.json`.
- If an attempt fails before grading, retain `usage.json` and a nonempty
  `failure.log` in place of the build and reports. Mark the attempt rejected.

For passing reports the verifier reconstructs the jump and race plans
from the trial specification and grades the archived observations again.
It checks the jump trajectories, crossing, landing, blocked presses and
reset. It compares the rendered race with the headless baseline at every
tick, checks the countdown, motion and finishes for all eight drivers,
and checks that the submitted checker identified each held driver from
the output it recorded. The three captures must show distinct, nonblank
images. Review their contents yourself. For pickups and repairs the
verifier reconstructs each expected 620-tick trace and checks its digest,
final state and collection outcome against the report.

The output includes `evidence.verifiedAttempts`. These checks establish
file integrity and consistency with the receipts. They cannot authenticate
provider usage or prove a grader ran against the submitted build. Keep
the raw logs and rerun graded projects in a trusted environment.

### Check rendered frames

With Pillow and NumPy installed, run `python3 tests/visual.py` for numerical controls and `python3 tools/visual_audit.py --references approved --material --out out/visual.json captures/*.png` on matched frames. Use identical camera, seed, resolution, light and exposure within a pair. Repeat across lighting setups. The tool compares exposure, highlight run lengths, clipping, colour range, spatial detail at 1, 4 and 16 pixels, and the worst 64-pixel tile. For labels add `--labels DIR` with one same-stem JSON array of objects containing name, box [x,y,width,height] and optional marker [x,y] in output pixels. Contrast estimates use the interior's 5th and 95th percentile relative luminance. Pixel statistics can flag regressions for inspection. They cannot judge material identity or certify legibility on their own.

Add `--regions DIR` to read a JSON array per image, e.g. `DIR/canyon.json`
for `canyon.png`. Use projected subject bounds before clipping. Margin is
in pixels and minHeight is a fraction of image height.

```json
[
  {"kind":"subject","name":"player","box":[930,444,60,116],"margin":45,"minHeight":0.08},
  {"kind":"texture","name":"river","box":[340,660,800,400]}
]
```

Choose a texture area without a HUD or intentionally regular geometry.
The check looks for strong horizontal or vertical edge repetition at periods
of 4 to 256 pixels with at least three cycles. Perspective and diagonal
patterns can hide repeats. Review the frame when tuning the camera or water.

## Measure browser startup and first gameplay response

Use a debug field that responds to a held control. The Hello sample moves
right when the right arrow is down. River Canyon accelerates with W.
On a configured graphics host with the Chromium gate dependencies, build
the carts and choose a new path for each report.

```sh
ninja -C build/cart-wgpu hello river_canyon
mkdir -p out
node tools/bench-startup.mjs --app hello --input tests/hello-startup.json --field x --out out/hello-start.json
node tools/bench-startup.mjs --app river_canyon --input tests/canyon-startup.json --field canyon.speed --warmup-spread --frames 48 --out out/canyon-start.json
```

Each trial opens a fresh Chromium process twice, once with neutral controls
and once with the recording. The order alternates. The default runs three
pairs per backend. Use `--trials 2` through `--trials 20` and `--gpu gl` or
`--gpu webgpu` for a single renderer. Use `--cart PATH` for an external cart.
The runner checks the cart and input hashes throughout the measurement.

By default the engine finishes warmup in the first frame. With
`--warmup-spread`, use one input held from frame 1. Loading screens can
last different numbers of frames, so the benchmark compares the numeric
field at matching simulation ticks after loading. It rejects missing fields,
unstable values, early divergence and inputs with no observed effect.
Increase `--frames` up to 600 for a longer load. A field like `ticks` that
advances identically with or without input should fail this test.

The clock starts before constructing the cart host, after browser launch,
page imports and adapter pinning. It includes the cart fetch from the
loopback HTTP server. The report retains raw pairs and per-trial timings.

| Measurement | Meaning |
| --- | --- |
| `cartBytes` | Packaged cart size checked against the HTTP response body for each download |
| `downloadMs` | Total fetch duration from browser resource timings |
| `loadMs` | Elapsed time when the host finishes loading the cart |
| `firstFrameMs` | Elapsed time when the first frame returns, possibly a loading screen |
| `responseMs` | Elapsed time at the first observed gameplay difference |
| `afterInputMs` | Time from injecting input to that difference |

The browser samples state when the frame function returns, before any
screenshot readback. These measurements exclude display presentation and
public network latency. Shader and OS caches can remain warm across trials.
Set `--max-ms` to limit each backend's median `responseMs` and
`--max-bytes` to limit the packaged cart size. A violation exits nonzero
and leaves the raw observations in the report.

For loading hitches, inspect each trial's `peakStep`. It names the longest
frame call through the first response and the loading stage reported at
its end. A stage may contain several kinds of work. Use the profiler to
identify which operation took the time. Set `--max-step-ms` to fail if
any scripted run exceeds that frame-call budget.

### Capture a gameplay tick after loading

When two builds spend different numbers of frames loading, compare the
first frame that reports the same `cw.tick`. For example, hold W from
frame 1 and capture tick 24 with a limit of 90 browser frames.

```sh
node tools/run-cart.mjs --host chromium --gpu gl --app river_canyon --warmup-spread --input tests/canyon-startup.json --until-tick 24 --frames 90 --shot out/river.png --state out/river.json
```

The JSON summary reports the actual frame count and tick. The runner
fails if the cart skips the requested tick, lacks a numeric `cw.tick` or
exhausts the frame limit. Input scripts and debug commands still run on
browser frames. Use a held control for comparisons across loading screens.
The option works with both GL and WebGPU in Chromium.

With a spread load, the first `set` can arrive before the scene exists.
The debug channel holds scene requests until a tree is available or app
initialization ends. The Chromium runner queues subsequent commands while
the mailbox is occupied. For example, these two edits move the camera
underwater and rotate it before the first gameplay tick.

```sh
ninja -C build/cart-wgpu water_shore
node tools/run-cart.mjs --host chromium --gpu webgpu --app water_shore --warmup-spread --start-cmds "set Root/Camera position vec3(0, -1.2, 10);set Root/Camera rotation vec3(0.12, 0, 0)" --until-tick 12 --frames 90 --shot out/under.png --state out/under.json
```

An explicit `@N` schedules delivery on browser frame N. Chromium fails
if an earlier request blocks that frame. Choose a later frame or leave
off the frame number when only the order matters.

### Find browser calls that stall startup

Repeat the run with `--profile-calls` and a fresh output path. For example,
inspect the slowest frame in each GL trial with the following commands.

```sh
node tools/bench-startup.mjs --app river_canyon --input tests/canyon-startup.json --field canyon.speed --warmup-spread --frames 48 --gpu gl --profile-calls --out out/canyon-calls.json
jq '.backends.gl.timings[].peakStep | {frame, ms, calls: .calls[:3]}' out/canyon-calls.json
```

The report ranks selected browser graphics methods by synchronous elapsed
time. Each row shows the call count, total `ms` and longest call `maxMs`.
For GL program and shader queries, `slowest` includes the numeric parameter,
source lengths and up to eight block names and eight individual uniform
names per shader. For example, a block named `waterFrame` points to
`src/water/extensions/water_shading.mjs`. The GL `compileShader` row also
collects up to 32 distinct block names across those shaders for the frame.
One slow status check can include
time waiting on earlier work. WebGPU methods returning promises only
measure the time until the method returns the promise.

Inspect `loadCalls` and `samples[].calls` in either member of each raw pair
to see other frames. An empty list means no monitored methods ran in that
interval. These numbers exclude GPU execution after the call returns.
Profiling adds overhead, so repeat without the flag for timing budgets.

## Before the first run

CPU simulation with `--simulate` needs no GPU configuration. The steps
below apply to local hardware rendering. CI uses software rendering.

Local hardware tests are pinned to one GPU and cannot reach the desktop: every gate runs inside a bubblewrap (`bwrap`) mount namespace that shows only the test GPU, with SDL's offscreen driver and no display variables. Name the GPU once:

```sh
mkdir -p ~/.config/cartwheel
echo 0000:03:00.0 > ~/.config/cartwheel/chromium-gpu   # the test GPU's PCI address (lspci -D)
echo 7600 > ~/.config/cartwheel/wgpu-adapter           # a word of its device name, as WebGPU reports it
```

`CW_CHROMIUM_GPU` and `CW_WGPU_ADAPTER` override the files. A run without them refuses to start and says so.

### The GPU suite lock

Every run that touches the GPU goes through `node tools/with-gpu-suite.mjs <name> <command>` (the gate and `tests/all.mjs` take the same lock themselves), which holds one machine-wide lock so only one suite uses the GPU at a time. Waiting suites are served in arrival order (each writes a ticket; only the oldest live ticket may take the lock). A suite may hold the lock for at most `CW_SUITE_MAX_MINUTES` minutes (default 15; fractions allowed; 0 for no limit): past that its tests are killed, the lock is released and the run exits 124 with a message that says why, so one long run cannot starve the queue. Split long work into several calls of a few gates each. `tests/suite-lock.mjs` checks the limit and the order against a private lock directory, with a control for each.

## Continuous integration

Pull requests to main and pushes to main run two jobs in parallel. One builds
dual carts. The native job compiles the engine, checks API and documentation,
runs CPU replay controls, then runs every CI unit gate and a small set of
GL and WebGPU checks in the same workspace. The SDK publisher still requires
a successful push run for the tagged commit.

The quick selection always covers basic drawing, sprites, HUD and physics
determinism. Changed sample directories and subsystem paths add up to
60 estimated seconds of checks using `tests/ci-times.json`. The estimate
excludes the fixed checks. Slow scenes and scaling benchmarks run in full CI.
Inspect the selection from the repository root without rendering anything.

```sh
git diff --no-renames --name-only -z origin/main...HEAD > /tmp/cartwheel-changes
CW_TEST_GPU=software CW_CI_CHANGED=/tmp/cartwheel-changes node tests/ci.mjs quick --list
```

Full CI runs nightly at 08:23 UTC. To test a branch before merging, use
`gh workflow run ci.yml --ref BRANCH`. Only full runs pack the native build
and send it to 22 graphics jobs. With `CW_TEST_GPU=software`, 16 jobs
run native GL through llvmpipe and the scripts that need no other host.
Six jobs run native WebGPU through lavapipe. List a share and its expected
seconds with `node tests/ci.mjs gl-1of16 --list` or
`node tests/ci.mjs webgpu-1of6 --list`. Refresh `tests/ci-times.json` with
`node tools/ci-times.mjs` and the GitHub CLI. It averages passing gates
from the last three successful scheduled runs by default. Supply run IDs
to include completed gates from a partial run. Until measured, the forest
and prediction checks use frame counts and timings from the same scenes.

Each gate runs in its own `tests/gate.mjs` process under a watchdog (`tools/lib/gate-watchdog.mjs`): a limit of 300 s plus four times its measured time (an hour for a gate not yet measured), and the whole share under `CW_CI_DEADLINE_S` (84 minutes in CI, counted from the job's start, `CW_CI_JOB_T0`, so time a slow setup took comes out of the gates' share and a share out of time is a named failure, never a job cancelled at its limit).

A gate past its limit is logged as `HANG` with what each of its processes was doing (the process tree, every thread's kernel wait channel, gdb backtraces, and each Node process's JavaScript stack and live handles from a Node diagnostic report, also kept as the job's `ci-watchdog-<share>` artifact), killed, and run once more (`RETRY`, and a warning on the run); a second hang fails it by name. A share out of time fails the gate it was in by name and lists the gates it never reached. `tests/ci-watchdog.mjs` (gate `ci-watchdog`) proves all of this with a stand-in gate that hangs on a native child.

Every Node process `tests/ci.mjs` and `tests/gate.mjs` start runs without V8's concurrent Sparkplug compiler (`tools/lib/node-exit.mjs`: a preload in `NODE_OPTIONS`; `CW_TEST_EXIT_SAFE=0` leaves Node as it is): on Node 24 a script's `process.exit` could wait forever for a background compile job that was itself waiting for a garbage collection only the exiting thread could run, which hung `world-static`, `csm-key` and `ssr-mask` on CI (gate `node-exit-safe` counts the jobs with gdb).

A gate that fails leaves its evidence: `tests/ci.mjs` keeps its whole output and every file under `out/` it wrote while it ran (its pictures, states and logs) in `out/ci-failed/<gate>`, up to `CW_CI_EVIDENCE_MAX_MB` (300) a gate, and a failed job uploads that folder as its `ci-failed-<share>` artifact, so a failure that a rerun does not show again can still be looked at (`gh run download <run> -n ci-failed-<share>`; gate `ci-evidence`).

One more job builds every app's cart: the dual GL + WebGPU cart, the only kind there is (the gates run it on GL hosts for GL), then runs `tests/no-gl-only-carts.mjs`: every cart it made must import WebGPU as well as GL, a cart tree configured with `CW_WGPU=OFF` must stop at configure, and a GL-only control cart made on the spot must be caught.

In software mode nothing is pinned, sandboxed or guarded, and the renderer checks expect llvmpipe. `native-pads` plugs virtual controllers in through uinput (`tools/vpad.c`), so CI loads the `uinput` module and makes `/dev/uinput` and the input devices it creates usable by the runner's user; on a desktop the session already grants both.

Local only (they need GPU hardware or a host CI does not have; `LOCAL_ONLY` in `tests/ci.mjs` gives the reason for each):

- the romdev, Chromium, wasmcart-native (`wcnative`) and wasmcart-libretro legs of every gate;
- `navigation-watch` needs a running romdev host. `warm-water` checks shader calls and startup commands in Chromium. Run both on GL and WebGPU with the corresponding hosts available.
- `gpu-guard`, `fx-gpu-report`, `pipeline-perf`, `motion-vectors`, `auto-exposure`, `backdrop-checks`, `viewmodel-blur`, `fx-perf-report`, `vis-perf-report`, `showcase-perf`, `nav-perf-report`, `tiles2d-perf-report`, `profile-lighting`: GPU guards, timings and frame-time budgets;
- `gpu-no-display`, `gpu-cleanup`, `wcnative-pads`, `editor-channel`, `editor-play`, `editor-import`, `a11y-channel`, `screen-track`, `net`, `plugins`, `project-templates`, `tutorials`, `docs`, `nav-determinism`, `noise-gpu`, `water-surface`, `water-see-through`, `water-contact`, `waterline`, `warm-states`, `shadow-hold-warm`, `text-floor`, `fx-distort-fringe`, `overlay-full-res`, `fsr1`, `loading-phase`, `decal-first-image`, `hud-determinism`, `r2d-stream-pieces`, `surface-inputs`, `gpu-first-error`: they drive romdev, Chromium or wasmcart-native;
- `export`, `project-export`: the export toolchains, Wine and an Android emulator.

Run `node tests/all.mjs` on a machine with a GPU and those hosts for the full set.

## The gate

```sh
node tests/gate.mjs                                  # every gate in tests/gates.json, on every host it can run on
node tests/gate.mjs hello-input unit-scene           # some gates
node tests/gate.mjs --cpu platformer2d               # CPU only: no GPU, no suite lock (see below)
node tests/gate.mjs --gates-file mygame-gates.json   # another file in tests/ (comma separated for several; env CW_GATES_FILE)
node tests/gate.mjs unit-scene --hosts native,romdev # narrow the hosts (never adds one a gate cannot run on)
node tests/gate.mjs hello-input --hosts romdev --gpu both # romdev alone, GL and WebGPU (below)
```

```text
ok   hello-input (native, romdev)
ok   unit-scene (native, romdev)
```

A failing gate prints `FAIL <name>` and one indented line per problem (a host whose run failed, a frame difference over the bound, the first differing state fields, or `CONTROL PASSED`). Gates run in file order.

For each gate the runner starts `tools/run-cart.mjs` on every eligible host in parallel with the same app, frame count and input script, then:

1. Checks the native frame is a real picture (at least `minColors` unique colours) and the native state is not empty.
2. Checks `expect` against the native state.
3. Compares every other host against native: the share of pixels differing by more than 16 levels must stay under `maxGt16`, and the named state must be equal (within `tol` for numbers) on every host that reports state.
4. Runs the **control** natively, which must differ from the reference in frame or state. A gate whose control passes cannot see anything, and fails.

Hosts by default: `native`, `romdev`, `chromium`, plus `wcnative` for gates without an input script (wasmcart-run takes no input and reports no state, so it is compared on frames only), plus `angle` when `CW_ANGLE_DIR` is set. Outputs land in `out/gate/<name>.<host>.png` and `.json`. A WebGPU run in Chromium waits for the GPU to finish each frame (and for the frame's readbacks to land) before it starts the next, as native runs and romdev do, so occlusion query counts and pixel reads arrive on the same frame on every host even after a frame of heavy GPU work such as an impostor bake. The romdev launcher explicitly selects the requested backend even for dual-capable carts; a GL gate must not rely on automatic backend selection. A romdev leg steps its frames in one call to the server and waits for the reply as long as the call can take: `CW_ROMDEV_TIMEOUT_MS` (default 300000) plus `CW_ROMDEV_FRAME_MS` (default 500) for each frame the call steps, so a 2400-frame run on a busy GPU is not cut off at five minutes. A call that runs past it fails with both names in the message.

A romdev leg sends ranges, never a request per frame (romdev is a shared server): the start requests (one each, each runs a frame), one `input` `sequence` call that holds each pad entry of the script until the next and runs to the last frame, then the frame, the state and a shutdown. A 700-frame run with a 10-entry pad script is 5 requests. Only a script with mouse, touch or wheel entries takes requests per entry. `run-cart` reports the count as `romdevCalls`, and `CW_ROMDEV_AGENT` names the caller to romdev (default `cartwheel-run-cart`).

### On romdev alone

On romdev v0.163.0 or newer, `run-cart`, timing runs and `cwtrace game.wasc`
open fresh carts with `isolatedSave: true`. They skip reading and writing the
player's saved data. For example, selecting time trial in a previous session
can leave every opponent inactive in a race test. A fixed random seed alone
doesn't reset that setting. Set the desired mode in the test and check the
starting grid before measuring the race.

To inspect a game already in progress, use `node tools/cwtrace.mjs --session NAME`.
It traces the existing session without reloading the cart or closing the session.

A game's checks run through romdev, with no native run. `--hosts romdev` is that mode:

1. The game's dual cart on romdev with GL is the reference: its frame a real picture, `expect` against its state, the text floor, missing program states and prompt errors.
2. The control on romdev GL must differ from it in frame or state.
3. With `--gpu webgpu` (or `both`) the same cart runs again on WebGPU: the same checks on its own state, the named state exact against the GL run, the frame within `webgpu.vsGl` (default 0.01) and `webgpu.maxArea`, and its own control must differ from it and from GL. A tool gate (`script`) is run again with the backend argument it takes, set to webgpu (`--gpus webgpu` or `--gpu webgpu`, read from its source, or its entry's `gpuArg` for a script that hands its arguments to another); one that takes neither fails, named, unless its entry says `"webgpu": false` (it has no WebGPU leg: said as skipped). A native `--gpu both` runs the GL axis and then the WebGPU one (before v0.91 tool gates were left out of the WebGPU axis in silence, and a native `--gpu both` ran GL alone).

The gate's `env` and `controlEnv` reach the cart as the debug channel's `env` request (below). Skipped, and said so, never counted as passing: gates whose `hosts` or `skip` leave romdev out, tool gates (`script`: they pick their hosts), `webgpu.controls` (native fault injections) and gates without a cart. The mode runs no GPU work of its own, so it does not take the GPU suite lock.

### A gate's environment on a cart host

A native run gets a gate's `env` in its process environment. A cart has none, so `run-cart --env '{"NAME":"value"}'` sends the built-in debug request `env NAME=value ... -- <request>` instead, riding on a request the host sends anyway so no host's frames move: before frame 1 with the first request on Chromium and wasmcart-native, with the first start request at frame 2 on romdev (its load runs frame 1). Every cart link wraps `getenv`, so the game's own `getenv` calls read the values with no change to the game.

A name the game read before the request arrived would run unset on romdev and agree with no other host, so the cart remembers the names read before the first `env` request and setting one fails the request, naming it (`romdev: the --env request failed: PP_ROUNDS was read before ...`). A game reads its gate switches with `cw_test_env(name)` (cartwheel/debug.h): NULL in the first frame on every host, the variable from frame 2 on, so a switch read where the mode is first needed behaves the same everywhere. A mode the game sets up in its init (a match length, a level) is applied when the switch is first seen, or given its own debug command (as coopplatformer's `level <n>`). Never cache a NULL from the first frame.

`CW_WORKERS=n` runs every host with the same job pool (n workers besides the main thread). Native runs read it directly. A cart has no environment, so Chromium's page reports n + 1 as `navigator.hardwareConcurrency`, and the GPU sandbox shows wasmcart-run n + 1 online CPUs, the hardware threads it hands the cart. `tests/nav-determinism.mjs` runs gates this way at several pool sizes.

## `tests/gates.json`

An array of gate objects. Every key `tests/gate.mjs` reads:

| Key | Meaning |
|---|---|
| `name` | the gate's name (what you pass on the command line) |
| `app` | the app target (`build/native/{samples,tests/unit,games,editor}/<app>`, `build/cart-wgpu/carts/<app>.wasc`) |
| `frames` | engine frames to run before capturing |
| `frameHz` | the virtual render rate (default 60); fixed ticks stay at the app's own rate |
| `input` | an input script in `tests/` |
| `assets` | a native asset root when it is not `samples/<app>/assets` |
| `hosts` | the hosts this gate may run on (replaces the default list) |
| `skip` | hosts to leave out (for example `romdev` for a text script) |
| `minColors` | unique colours the native frame must have (default 2) |
| `maxGt16` | the share of pixels allowed to differ by more than 16 levels (default 0.001) |
| `fields` | the state fields to compare (default: every field except the `dbg.*` mailbox) |
| `tol` | relative tolerance for numeric fields (default 0: exact) |
| `vsGl` | (top level) the romdev mode's bound on pixels over 16 levels apart between its GL and WebGPU runs, for a gate with no `webgpu` block (default 0.01) |
| `vsGlTol` | the tolerance between the GL and WebGPU runs of the romdev mode (`--hosts romdev`), for state a GPU readback rounds differently on each backend (default `tol`) |
| `glOnlyFields` | state the game measures on GL alone (a `glReadPixels` probe): the romdev mode's WebGPU run is not held to it, by `expect` or against GL |
| `expect` | `{field: value}` the native run must report exactly |
| `controlFrames` | frames for the control run (default: `frames - 1`, or `frames` with a control input) |
| `controlInput` | a different input script for the control |
| `startCmds` | debug-channel requests every host posts at load (`run-cart --start-cmds`), request i scheduled for frame i + 2 by default. During [spread loading](#capture-a-gameplay-tick-after-loading), a reply may arrive later. For example, use `["touch_primary 1"]` for a phone |
| `controlStartCmds` | the control run's start requests (default: none, so a `startCmds` gate's control runs without them) |
| `env` | environment for every run of the gate, controls too (a control's `controlEnv` wins): how a game picks one mode for a gate, a mini-game or a skill level, say. Native runs get it as their environment, a cart as the debug channel's `env` request (a game reads the switch from frame 2: `cw_test_env`, above) |
| `controlEnv` | environment for the control run; a value `"repo:<path>"` names a repository file that is copied into `out/` first |
| `controlAllowSkipped` | `true`: the control skips draws on purpose (the defect the gate guards against, a texture left unbound): its runs pass `--allow-skipped`, so it is judged by its state (`render.skipped`) instead of failing to run |
| `webgpu` | `true` or `{hosts, skip, maxGt16, vsGl, maxArea, controls}`: the gate also runs on WebGPU (`tests/gate.mjs --gpu webgpu`): every host against native WebGPU, native GL against native WebGPU within `vsGl` (default 0.01), the dual cart on romdev told to use GL against native GL. Each of `controls` (`{"env": {...}}`) is a native WebGPU run that must fail on the picture against both references; one with `"fields": [...]` may instead fail on those state fields (each differing from both), for a feature whose effect has left the last frame (impostors switched off on WebGPU only, at the end of a sweep that ends with every mesh near: `vis-impostor`) |
| `textFloor` | the text size floor (on by default for games: a games repository's apps, this repository's `games/` and a game's editor builds, `<game>_editor_*`): every run of the gate fails when any frame drew text under 18 px at 1080 lines, 1.7% of the canvas height (the state's `text.run_min_share`), naming the string. `false` turns it off, `true` turns it on for a sample, a number sets another floor (a share of the canvas height). See [localization and accessibility](guide:l10n-a11y), "Text size" |
| `script` | instead of all the above: a node script that runs its own checks and controls (exit 0 = pass) |
| `note` | what the gate proves, for humans; not read by the runner |

A typical gate, from `tests/gates.json`:

```text
{"name":"action2d","app":"action2d","frames":3000,"input":"action2d-pad.json",
 "controlInput":"action2d-pad-control.json","maxGt16":0.003,
 "fields":["g.state","g.score","g.hp","g.room","g.enemies","g.kills",...,"tree.nodes"],
 "expect":{"g.state":6,"g.room":3,"g.boss_hp":0,"g.deaths":0,"g.doors":2,"g.kills":9}}
```

### Text size

`node tools/check-text.mjs <screens.json> [--scales 1,2] [--shots DIR] [--gpu gl|webgpu]` walks a game's screens (each a run of the game's cart on romdev that ends on one, its `env` sent as the `env` request: the title, every menu, a stretch of play, pause, results) and reports the smallest text on each from the `text` debug request: body text under 26 px at 1080 lines (2.4%) fails unless the screens file lists it as `secondary`, and nothing may be under 18 px (1.7%). `--scales` runs every screen at each text scale, `--pref WxH` as a host that prefers that frame (1280x800 is a 7 inch handheld; romdev takes no preferred size from a client, so `--pref` needs `--host native`), `--shots` keeps each screen's last frame for a contact sheet. In a games repository it ships in the host SDK: `CW_PROJECT_ROOT=$PWD node <host sdk>/tools/check-text.mjs tests/<game>-text.json` (its input scripts are read from that repository's `tests/`). The `text-floor` gate runs it on `samples/text_size` and on that sample with a 12 px line, which must fail.

## Controls that must fail

A comparison of two broken runs looks like success, so every gate carries a control that must fail:

- **one frame early** (the default): the state and frame at N-1 must differ from N, which proves the gate sees motion;
- **other input** (`controlInput`): the run without the jump must not collect the coins;
- **an injected defect** (`controlEnv`): unit suites run the control with `CW_TEST_INJECT_FAIL=1`, which adds a failing check, so `expect: {"unit.failed": 0}` must break.

Scripted gates run their own controls and print `CONTROL PASSED` (a failure) when one does not fail.

## Following things on the picture

The `screen` debug command ([debug channel guide](debug-channel.md)) gives where nodes are on the picture, and `screen watch` writes their boxes into the debug field `screen.box` at every frame's end. A test that needs a thing's place on the captured frame (a pick, a label, an overlay) reads the field after a step instead of projecting points itself; romdev's `frame({op:'video'})` reads it per frame into its sidecar. The `screen-track` gate (`tests/screen-track.mjs --gpu gl|webgpu`) is the model: boxes against the pixels of the things they name while they move, with the wrong node, an offset and a stale box as controls.

## Flash check

`tools/flash-check.mjs` checks that a run never strobes ([Localization and accessibility](guide:l10n-a11y) has the rules and how to make flashes that pass). It checks every frame of a run from frame K (by default 2) in one-second windows. A game's run goes through romdev (`--host romdev`, the default for `--app`): the dual cart (`build/cart-wgpu`) is loaded on GL or WebGPU (`--gpu`), run to frame K-1 with the gate's start requests, environment and input script (`tools/run-cart.mjs --flash-from`), and then ONE `frame({op:'flash'})` call steps frames K to N, filters each frame as a native dump is and runs the same analysis and control on the server; a run of 1800 frames is three requests, never one a frame. Pad input and `@N` start requests inside the checked frames ride on that call; pointer or wheel input inside them cannot. `ROMDEV_URL` picks another server than 127.0.0.1:7331. `--host native` runs the native build, and `--dump` / `--dir` check frames captured already:

```text
node tools/flash-check.mjs --app fx_explosion --frames 600 [--from 60] [--input script.json] [--start-cmds "a;@300 b"] [--env '{"K":"v"}'] [--gpu webgpu]
node tools/flash-check.mjs --host native --app fx_explosion --frames 600     # the native build
node tools/flash-check.mjs --dump run.cwfd       # frames captured already (CW_FRAME_DUMP)
node tools/flash-check.mjs --dir frames/         # a directory of PNG frames, one a frame
```

- **General and red flashes** over every block of a sixth by a sixth of the screen (at every twelfth): at most 3 in any second.
- **Flashes together**: over every 10-degree field (a third by a third), a quarter of its pixels making the same change at once counts as a flash of the field, so small lights switching together add up while a moving picture does not.
- **Regular flicker** above 3 Hz and up to 30 Hz (60 frames a second sees up to 30) in any twelfth by twelfth of the screen, whatever the flashes count. Each cell is read over two-second windows (half-hertz bins), so a pulse at exactly 3 Hz is the bound and passes, and 3.5 Hz is the first rate that fails.
- `--max-rise X` also bounds the hardest two-frame rise of a block's luminance (a hard onset rather than a swell).
- The run must move (a frozen capture proves nothing), and every check runs its **control**: the same frames with an 8 Hz full-screen strobe laid over them must fail.

`CW_FRAME_DUMP=file` (native, with `CW_FRAMES`) is how the frames are captured: every frame from `CW_FRAME_DUMP_FROM` on, box-filtered down by `CW_FRAME_DUMP_SCALE` (default 8) in linear light, appended raw. A games repository calls the same tool with `CW_PROJECT_ROOT` set, or imports `tools/lib/flash.mjs` (`flashGate`, `readFrameDump`, `analyseFrames`, `withStrobe`, and `boxDown`: a cart host's RGBA frame filtered as the native dump filters it) for its own sweep. `tests/flash-check.mjs` holds the analyser to synthetic runs whose answers are known, and runs `fx_explosion` through romdev on GL and WebGPU with its frames kept (`--keep`): the numbers romdev gives must be the ones `tools/lib/flash.mjs` gives on those same frames.

## Unit suites

A unit suite is an app (`tests/unit/test_*.c`) that runs every test in `init` and publishes the counts as debug fields, so the gate compares them across hosts like any other state. `tests/unit/test.h` provides `CHECK(cond)`, `CHECK_EQ_INT(a, b)`, `FOLD(v)` (fold a result that must agree across hosts into `unit.checksum`) and `CW_TEST_SUITE("name", {"case", fn}, ...)`, which defines `cw_main`. Each suite publishes `unit.passed`, `unit.failed`, `unit.checksum` and `unit.done`; a failing check logs `file:line`. The first failure also sets `unit.failure_line` and `unit.first_failure` (function and expression, up to 255 bytes). Gates expecting zero failures print these details even when the host cannot capture the cart’s log.

Add a suite with `cw_add_app(unit_x SOURCES test_x.c)` in `tests/unit/CMakeLists.txt` and a gate:

```text
{"name":"unit-x","app":"unit_x","frames":2,"minColors":1,"fields":["unit.passed","unit.failed","unit.checksum","unit.done"],
 "controlFrames":2,"expect":{"unit.failed":0,"unit.done":1},"controlEnv":{"CW_TEST_INJECT_FAIL":"1"}}
```

## Scripted gates

Some checks need more than one run: several processes, a tool, a timing report. A gate with `script` runs a node script that prints `ok ...` / `FAIL ...` lines, runs its own must-fail control, and exits 0 only on success. Examples: `tests/cwpack.mjs` (asset packing), `tests/net.mjs` (cart-to-cart sessions), `tests/project-templates.mjs` ([Templates](guide:templates)), `tests/export.mjs`, the `*-perf.mjs` reports ([Profiling](guide:profiling)), and `tests/docs.mjs` / `tests/tutorials.mjs` for this site.

### The graphics settings' gates

- `quality-unit` (`tests/quality-unit.mjs`, no GPU): Resolution stays the player's on every preset and Auto across a save and a restart, every older save word restores its choice, a lever's five values apply and a four-entry lever array does not build, a slow host's Auto is on its rung within 3 seconds. Controls: `CW_TEST_QUALITY_OLD_RES`, `CW_TEST_QUALITY_V2_ONLY`, `CW_TEST_QUALITY_NO_JUMP` bring back the old behaviour one at a time, and each must fail its case.
- `display-resolution` (`tests/display-resolution.mjs`, Chromium and romdev): the shell_settings cart in headless Chromium, the pad opening Settings, Graphics, Display resolution and stepping to 1440p and accepting the page's question. On WebGPU the frame the host reads is 2560x1440 with the 640x360 logical size and the page's layout unchanged; on GL the host either follows or (a wasmcart host from before its GPU resize) the engine goes back to the first size before drawing, for a larger pick and for a smaller one (720p under Auto's 1080 lines; control `CW_TEST_DISPLAY=grow`), and the page is whole either way; a deterministic run on romdev keeps its size and `quality set display 1440` changes nothing. East under the question goes back to the size kept before it. Control: `CW_TEST_DISPLAY=stuck` (nothing resizes, the engine before the setting) stays at 1920x1080. The setting's values, its save bits beside every choice, an older save word, the page's question (kept, refused, unanswered for ten seconds, the page closed under it) and a native window (not offered) are `quality-unit`'s `display` case (`CW_TEST_DISPLAY=1` offers it natively; controls `stuck` and `CW_TEST_DISPLAY_NO_TRIAL`).
- `text-caller-macro` (`tests/text-caller-macro.mjs`, no GPU): a debug build (no `NDEBUG`) compiles `cw_r2d_text` with a style written in the call, whose commas the caller macro must pass on. Control: the four-argument macro fails to compile the same call.
- `res-shutdown-live` (`tests/res-shutdown-live.mjs`, no GPU): `unit_res_shutdown_live` ends while it holds three glTF instances (two in a three.c scene of its own, one under a node whose object it kept a reference to) and two sub-resources it never released, and must end with status 0. Controls: `CW_TEST_RES_SHUTDOWN=strict` stops it at shutdown, naming the live instances when it holds instances and the referenced sub-resource when it holds those. `scripts/sanitize.sh` runs the same app in a debug tree under ASan.
- `quality-host` (`tests/quality-host.mjs`, no GPU): a host preferring Medium (`CW_HOST_QUALITY`) starts the settings at Medium, fixed (a game asking for Auto keeps it); no preference starts Auto on High; the player's choice replaces it and is saved, a saved Ultra stays Ultra, a forgotten choice (`cw_quality_forget`) goes back to the host's preset or Auto, and a deterministic run stays High; with the cart tree built, `unit_quality_host.wasc` in wasmcart's Node host with `preferredQuality: 3` starts at Medium (control: no preference starts on Auto at High). Controls: `CW_TEST_QUALITY_HOST=ignore`, `=over_save` and `=det` each fail their case.
- `quality-auto-default` (`tests/quality-auto-default.mjs`, no GPU): `unit_quality_auto`, a game that names no quality and never measures, starts on Auto at High and the engine's own measure takes a 60 ms host (`CW_TEST_FRAME_MS`) to Very Low within 200 frames, a 10 ms host stays High; a game's own preset, a host's preset and a deterministic run each stay fixed; the graphics page opened from a fixed tick at 30 frames a second (two ticks a frame) does not read the press that opened it. Controls: `CW_TEST_QUALITY_OLD_DEFAULT=1`, `CW_TEST_QUALITY_HOST=ignore` and `CW_TEST_QUALITY_MENU_OPEN_PRESS=1` each fail their case.
- `quality-sim-same`: the same replay at Very Low and High simulates the same bits. Control: `CW_TEST_QUALITY_INTO_SIM`.
- `quality-grounding`: Very Low keeps the shadows High draws at the base of each caster (`CW_SHADOW_CONTACTS=1` and the `shadow_contacts` request put each caster's base on screen; `CW_TEST_NO_SHADOWS=1` draws the frame without them). A caster whose box stands around the camera (a ring of walls, a floor: the request marks it `around`) has no single base and is not judged; a long one (a wall, a fence, a row of stands: `along`) is judged at the point of its base line nearest the camera; `--centre` judges every caster at its box's middle, the old rule. `--preset` judges another preset than Very Low. Control: Very Low with no shadows.
- `quality-grounding-judge`: the judge (`tools/lib/grounding.mjs`) on made-up frames, no GPU. Controls: the old rule fails a frame wrongly over a ring of walls around the camera and a long wall; no shadows fails; a wide caster that is neither is still judged at its middle.
- `quality-range`: each preset's GPU time ([Profiling](guide:profiling)). Control: `CW_TEST_QUALITY_FLAT=1` natively; `--host romdev` measures the built cart through romdev's `frame({op:'timing'})` (control: every preset asked for High). A game's perf gates time its cart the same way with `tools/lib/romdev-timing.mjs`.
- `quality-verylow-post`: on Very Low the height fog and FXAA run inside the tonemap pass, reported as fused, and the frame is the separate passes' (`CW_TEST_NO_FUSION=1`) but for FXAA's edges. Controls: `CW_TEST_VERYLOW_POST=fog` and `=aa` leave each step out of the fused pass and must break the bound.

## Gates of another repository

A repository of games built with this engine (configured as its project with `-DCW_PROJECT_DIR`) keeps its own `tests/gates.json`, input scripts, `build/` and `out/`, laid out as here. `CW_PROJECT_ROOT=<that repository>` points `tests/gate.mjs` and `tools/run-cart.mjs` at them: gates, inputs and scripts come from its `tests/`, apps from its `build/` (a project app is found through `build/native/apps/<app>.json`), and output goes to its `out/`. [cartwheel-examples](https://github.com/monteslu/cartwheel-examples) runs its games' gates this way.

The engine source such a repository keeps has no `deps/` of its own. Its Chromium host needs wasmcart: run `scripts/fetch-deps.sh --only wasmcart-wgpu` in that copy (52 MB, the rest of the engine's dependencies stay out). Without it, `run-cart.mjs` stops and names this command.

`tests/post-fusion.mjs` (post fusion draws what the separate passes draw, on GL and WebGPU) takes the apps to check as arguments, `app[:frame[:preset]]`, and reads `CW_PROJECT_ROOT` the same way.

## Everything at once

```sh
node tests/all.mjs      # gate.mjs, then channel.mjs, vfs.mjs, hot.mjs, remote.mjs
scripts/ci.sh           # build both trees, regenerate and check the API data, tests/all.mjs, sanitizers
QUICK=1 scripts/ci.sh   # the same without the sanitizer pass
```

| Script | What it proves |
|---|---|
| `tests/channel.mjs` | the same debug-channel requests give the same replies natively (`CW_DEBUG_CMDS`) and in a romdev cart; a request for a missing node must fail |
| `tests/vfs.mjs` | the project file layer round-trips |
| `tests/hot.mjs` | `cwhot` swaps code at an exact frame and the state carries on; without the swap the result differs |
| `tests/remote.mjs` | the remote game protocol on every transport |
| `scripts/sanitize.sh` | every unit suite and sample for a few frames under ASan + UBSan; `SAN=thread` for TSan on the job system |

`ROMDEV_PORT` picks another romdev server (default 7331).

## Input scripts

An input script is JSON: a list of entries, each setting the WHOLE input state from its frame on (frames are 1-based engine frames). From `tests/hello-input.json`:

```text
[{"frame":10,"buttons":["south"],"axes":{"lx":1}},{"frame":60,"buttons":[],"axes":{"lx":-1}},{"frame":90}]
```

| Key | Value |
|---|---|
| `buttons` | pad 0 buttons: `south east west north back guide start l3 r3 l r up down left right` |
| `axes` | `lx ly rx ry lt rt`, -1..1 (triggers 0..1) |
| `keys` | held keys: names (`space`, `return`, `escape`, `left`, `a`..`z`, `0`..`9`, `f1`..`f12`, `lshift`, ...) or SDL scancodes |
| `mouse` | `{"x":320,"y":180,"buttons":["left"]}` in integer cart pixels (pointer slot 0) |
| `touches` | `[{"id":1,"x":100,"y":280}]`, ids 1..9; a finger absent on the entry before lands (a tap) on this one, on every host |
| `wheel` | notches this frame only: `1` or `{"x":0,"y":-2}` |
| `text` | text typed this frame (needs text input started, as a focused text field does) |
| `pad2`, `pad3`, `pad4` | pads 1, 2 and 3 (players 2, 3 and 4): `{"buttons":["south"],"axes":{"lx":-1}}`, the same names as pad 0's `buttons` and `axes`. A pad key absent from an entry means that pad is unplugged from that frame on |

An entry without `keys`, `mouse` or `touches` means none held. Pad 0 is always connected; a 4-player script names `pad2`..`pad4` on every entry where those players play (`tests/input-players.json`). romdev's input ports are all connected, so a script that unplugs a pad while a later one stays (`pad2` absent, `pad3` given) fails there (`input-players-hotplug` skips romdev). romdev holds a script's keys on its input sequence steps (romdev 0.155.0 or later; an older server drops them and the run fails saying so); it has no text op, so gates with `text` entries skip it. Natively the script travels in `CW_INPUT`; a game can also drive itself from `cw_set_raw_input_filter`, which runs at the same point on every host.

## Naming debug state

Gates read state by name, so name it for the reader:

- `area.thing` in lower case: `player.pos`, `player.on_floor`, `coins`, `game.ticks`, `tree.nodes`, `unit.failed`.
- Expose what a test asserts, not internals that drift: counts, positions, flags, and hashes of larger state (`phys.hash`, `bodies.hash`).
- Register in `init`; the pointers must stay valid for the app's lifetime.
- The engine registers some fields itself: `cw.frame`, `cw.tick`, `cw.pad0.*` .. `cw.pad3.*` (platform: each pad's `buttons`, `axes`, `connected`), `tree.nodes`, `tree.tick`, `render.draw_calls` (scene runner), `render.skipped` (3D: every tree's; it counts draws three.c could not make, such as a state the program table lacks or a program refused as incomplete, and `tools/run-cart.mjs` fails any run where it is not 0, on every host and backend, because hosts that all skip the same draws agree with each other; `--allow-skipped` is for a test that skips on purpose), `input.hash`, `input.ticks` (input), `audio.*` (audio). A gate without `fields` compares all of them; list `fields` when some (timings, host-dependent counters) must not be compared. `dbg.*` fields are the debug channel's mailbox and are never compared.
- Natively `CW_DEBUG_DUMP=file.json` writes every field at exit; romdev reads them with `wasm({op:'debugState'})`.

@gates


### State-only gates without the GPU lock

`node tests/gate.mjs --cpu [gate ...]` runs the native host on Mesa's software renderer, takes no GPU suite lock and never touches a GPU, so it does not queue behind other suites. It runs only gates with an `expect` block (their named state is the check; frames are not compared across hosts), each with its control that must fail; gates without `expect` are listed as skipped. Use it for simulation checks (a controller, a physics course, a soak's state). A rendering gate still needs the GPU legs.

A new 3D app with no program table draws nothing for the states it lacks: the engine logs an error naming `node tools/programs.mjs <app>`, and `CW_PROGRAMS_STRICT=1` makes the app exit with status 4 on the first one. A regenerated table whose WebGPU program the WGSL compiler (Tint, inside Dawn) rejects stops `tools/programs.mjs` with the state and the compiler's message: the captures run on a mock GPU that accepts anything, so each WebGPU program is compiled on Mesa's software Vulkan (lavapipe) as a host would (`tests/programs-wgsl.mjs`, with a syntax error and an unlinkable pipeline as the controls that must fail). A build whose `deps/` is off `scripts/deps.lock` stops before compiling and names the fix (`scripts/lib/check-deps.sh`; `CW_SKIP_DEPS_CHECK=1` skips it).

## Finding a hold duration from a replay

For a game that shows a prompt before an interaction is in reach, expose
two integer debug fields. Set a bit in the first when a prompt appears
and the matching bit in the second when that objective is complete.
Choose a target from the low 31 bits. For example, River Canyon has three
snags with bits 1, 2 and 4. The target 7 requires all three.

```sh
node tools/learn-holds.mjs river_canyon 2100 canyon.nearby canyon.cleared 7 e out/canyon-plan
```

The tool runs the native simulation without drawing. It records an idle
run, tries one tap per observed window and retries with holds if needed.
It trims releases to the successful frames, removes redundant holds and
checks the resulting replay from the beginning. The output directory
contains each input and trace plus a report of completion frames and
missing bits. A final mask missing any requested bit fails the command.
Use a dedicated directory because the next run replaces those files.

The native `node tests/canyon-playtest.mjs` test also inserts a release
at frame 1280 and uses [cw explain](guide:playtesting) to compare the two
recordings. The first change is `canyon.clear_held`. When the third snag
comes within reach at frame 1348, `canyon.reachable` has bit 4 set in
both runs. Only the run still holding the key changes `canyon.cleared`
from 3 to 7. The decision history records both outcomes.

This works for a single key on a route the game follows unaided. It does
not plan movement or infer prompts from pixels. If an interaction changes
the route, the idle timings may stop matching. Inspect the missing bits
and the trace before changing the test.

### Check River Canyon against romdev

Build the native sample and run the same CPU check as CI.

```sh
ninja -C build/native river_canyon
node tests/canyon-playtest.mjs
```

For a rendered check, also build the dual cart with
`ninja -C build/cart-wgpu river_canyon`. Run
`node tests/canyon-playtest.mjs --romdev` on a GPU test lane with a matching
romdev CLI and server that support keyboard replay from tick one (romdev
PR #31). The CLI defaults to the sibling checkout at
`../romdev/packages/romdevtools/src/mcp/server.js`. Set `ROMDEV_CLI` to
another server.js path if needed. The CLI uses the lane's `ROMDEV_URL`.
The server must see the cart and output paths.

Each rendered run writes a new directory under `out/gate/canyon-replay-*`.
The first test presses dive on tick 1 and releases it on tick 4. The lap
test reuses the planner's relative input file and checks the native
simulation against GL and WebGPU at every tick. The cart permits unseeded
replay, so this checks only the recorded route and fields. The control
expects all three snags to be clear on tick 85 and must report that only
the first is clear. Its failing romdev summary is intentional.

### Verify that a seed changes gameplay

Build `arena_game` and run `node tests/arena-replay.mjs` for the CPU check.
With the dual cart built, run `node tests/arena-replay.mjs --romdev` on
the same kind of GPU lane as River Canyon. Arena Game requires a seeded
cart. Both tests use the same diagonal movement, turns and key releases.
Seed 3 puts a coin on the route at tick 147. Seed 2 produces a miss.
The rendered test checks the coin positions, score, player, crate,
controls and timer against native simulation on every tick.

`tools/run-cart.mjs` accepts `--seed N` for native and romdev runs. Use
an unsigned 32-bit decimal integer. Native programs receive it through
`CW_SEED` and can read it with `cw_host_seed()`. Arena Game keeps its
original coin layout for an absent seed, zero or one.

## Explore gameplay objectives

Run `node tests/agent-workflows.mjs` after building native `platformer3d`,
`tiles2d`, `arena_game` and `river_canyon`. The suite checks a successful
search, a forbidden state and budget exhaustion. It also verifies that
[swimming while diving](playtesting.md#discover-simultaneous-inputs)
requires a pair of controls to reach both targets in time.
For broader coverage, place the four optional game repositories beside
the engine or set `-DGAMES_ROOT=/path/to/parent`. From the engine root
with native dependencies installed, use a fresh results directory.

```sh
cmake -S . -B build/campaign -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCW_ENGINE_ONLY=ON -DCW_PROJECT_DIR="$PWD/tests/explore"
ninja -C build/campaign lampline spout tuxracer jewels fighter_test
for game in spout tuxracer jewels lampline
do
  node tools/explore.mjs tests/explore/$game.json out/explore/$game || exit 1
done
```

| Game repository | Revision tested | Objective reached | Frame | Input events before and after |
| --- | --- | --- | ---: | ---: |
| cartwheel-examples | c3b6a02 | Spout jumped | 90 | 6 → 4 |
| more-cartwheel-examples | 4d6529a7 | Tux Racer reached speed 12 | 142 | 2 → 2 |
| even-more-cartwheel-examples | 987b392 | Jewels scored 90 | 233 | 8 → 4 |
| cartwheel-boardgames | e00122c | Lampline recorded a decision | 90 | 6 → 5 |

On Linux, build `river_canyon` in `build/native` as well and run
`node tests/explore/verify.mjs out/explore-check` with a new directory.
It runs ten searches with checkpoints, fresh processes and a gameplay module, checks
the attempts and reduced inputs, then replays both recordings and compares
trace hashes. Each route also runs as a two-case standalone batch with
a deliberately impossible final tick in the second case. The module
retest must reproduce that failure and match both traces frame for frame.
The ordered goals in `cruise.json` and `jewels-combo.json` check sustained
speed after a slow start and a score that holds for four frames with no
illegal swaps. The speed test allows three attempts without a custom
reward. The planner extends the faster route and reaches 20 consecutive
frames at or above 12 on frame 161. The `sprint.json` variant adds a
three-second race deadline. It checks both gaps separately and verifies
that the goal was reached before the deadline even though the final
action ended after it.

To isolate the two-player Fighter check, run
`node tests/explore/verify.mjs out/fighter-check fighter`. The
[search plan](repo:tests/explore/fighter.json) rewards forward movement
using `sim.pos[0]`. It must reduce `sim.hp[1]` to 890 or less while
keeping `sim.hp[0]` at 920. At revision `4d6529a7` the planner pressed
right on frame 130 and South on frame 178. The strike landed on frame
187. Omitting the attack left the opponent at 950 health and failed
the same assertion. The test compares all three search modes.

If the optional games use shader tables from another engine version,
configure a separate CPU simulation build with
`-DCW_PROGRAM_TABLE_CHECK=OFF`. Keep table checks enabled in rendering
and shipping builds.

### Check a vehicle and rider separately

Use a disposable copy of the
[Jetski v0.70.13 sources](https://github.com/monteslu/more-cartwheel-examples/tree/v0.70.13)
with the Linux campaign build above. Keep the shared header
`games/river.h`. Add the [diagnostic shader states](repo:tests/explore/jetski-diagnostics.txt)
to that copy before building. Regeneration writes the program manifest and C files.

```sh
node tools/programs.mjs --table ../more-cartwheel-examples/games/jetski/programs/jetski.txt \
  --missing tests/explore/jetski-diagnostics.txt
ninja -C build/campaign jetski
node tests/explore/jetski-visibility.mjs out/stand-check
./cw visibility out/stand-check/capture /root/Root/Props/Craft0/Stand0 --all --min-iou 0.99 \
  --min-pixels 10000 --max-pixel-drop 0.25
```

The [test](repo:tests/explore/jetski-visibility.mjs) selects the stand-up
craft on Crater Atoll. On frame 36 the near model and rider must each
cover over 0.3% of the screen. All meshes in the far model must be hidden.
Each subject must cover at least 10,000 pixels on both GL and WebGPU at
frames 12, 24 and 36. Its two masks must overlap by at least 99% and
its visible area must shrink by at most 25% between samples.

On v0.70.11 the camera passed through a ramp and both subjects were
missing on frame 12. The camera cut in v0.70.12 fixed that case.
On v0.70.13 at 1920 × 1080 both backends saw 45,786 hull pixels on
frame 12 and 39,359 on frame 24. Try `--max-pixel-drop 0.10` on this
capture to flag frame 24 even though both masks agree on area.
By frame 36 the near hull covered 42,106 pixels on GL and 42,107 on
WebGPU. The rider covered 71,932 and 71,931 respectively.
Both backends identified the vest at (850, 815) and the hood at
(1000, 890). All eight views recorded 35 pose updates. This checks
the race start. Loading a saved selection still needs a separate game test.

### Find a rocket start on five courses

Use the Linux campaign build above with the
[Jetski sources from v0.70.8](https://github.com/monteslu/more-cartwheel-examples/tree/v0.70.8).
Keep the shared headers in `games/` alongside `games/jetski/`. The
[search plan](repo:tests/explore/jetski.json) selects the course and
starts a race with a human rider. The search can wait or hold the throttle.

```sh
ninja -C build/campaign jetski
node tests/explore/jetski.mjs out/jetski-starts
```

Each course gets a fresh-process search and a three-worker search.
The test compares their attempts, winning inputs and trace hashes, then
replays the win. The first observation checks the starting grid because
the current in Red Reach can move an idle craft. The next stage requires
a rocket start and 12 consecutive frames at or above 12 m/s after the
first race second, without bogging, hitting a wall, missing a buoy or
being disqualified.

Inspect `out/jetski-starts/2/parallel/replay` for Red Reach. Its sibling
directories `idle` and `early` preserve the same assertions and end tick.
Both controls must miss the boost and finish the sample slower. Only
early throttle should cause the engine to bog.

In v0.70.8 the tenth attempt on each course found a single throttle
press at frame 195. The table shows speed in m/s at frame 290, about
1.2 seconds after the start signal. Early throttle begins at frame 150.

| Course | Timed throttle | Idle | Early throttle |
| --- | ---: | ---: | ---: |
| Crater Atoll | 17.60 | 0.05 | 6.72 |
| Cold Sound | 16.97 | 0.27 | 7.67 |
| Red Reach | 19.42 | 7.04 | 8.79 |
| Iron Quay | 17.64 | 1.16 | 6.19 |
| Gale Bank | 16.81 | 5.30 | 9.25 |

To race three laps from each recorded start, use the same source
checkout as the build. Set `GAMES_ROOT` if the games live elsewhere.

```sh
node tests/explore/jetski-race.mjs out/jetski-starts out/jetski-races
```

The [controller](repo:tests/explore/jetski-race.mjs) reads the craft pose
and course data every eight frames. It adjusts steering, lean and throttle
using pad input on the human seat. The test checks normal difficulty,
three laps, no disqualification and a positive finish time. It flags
600 frames without three metres of forward progress and replays the
recorded inputs in a separate process, comparing every selected field
on every frame. The five runs on v0.70.8 covered 112,586 frames. Cold
Sound and Red Reach each missed two buoys. Gale Bank had one wall hit.

### Check a generated world

For an additional generated-world check, place `cartwheel-examples-4`
beside the four repositories before configuring the campaign build.
On Linux run

```sh
ninja -C build/campaign groundswell
node tests/explore/groundswell.mjs out/groundswell-check
```

The test starts Groundswell through its menu and measures `game.hash`
at frame 139. That digest includes terrain, walkers, settlements and mana.
The planner must shape at least 40 points of land on each of four worlds.
It compares the layout, attempts, inputs and trace hashes across fresh
runs, checkpoint searches and gameplay modules. With revision `e30be73`
the four worlds were distinct and reached the goal at frames 172 or 208.

On Linux, append `--timeline` to the exploration command to keep a
single-threaded worker and reuse matching prefixes during search and
reduction. The report counts reused frames. Each reduced result must
still reproduce in a fresh process. See [Playtesting and replay](guide:playtesting)
for checkpoint constraints and batch simulation.

Use trusted plans only. They select executables, environment variables and
startup commands. The search resolves `build` and `exe` from the working
directory and `project` and `controls` from the search file. Each action
supplies a replay event and a duration in frames. A shorter hold releases
input for the remaining frames. Each candidate starts a fresh simulation.
The search inspects each tick for a goal and optional `avoid` threshold.
A simple `{"field":"game.score","atLeast":1}` goal favors higher scores
plus weighted rewards. An [ordered goal](guide:playtesting#search-for-an-ordered-sequence)
prioritizes completed stages and consecutive matching frames.
All selected fields must be numeric and available throughout the trace.

Depth limits the number of actions in a route. Budget limits candidates and
separately limits deletion trials per result. The tool trims the route and
greedily removes transitions while preserving the first matching frame,
tick and selected state. It verifies the result again before saving
`replay.json` or `failure.json`. See `report.json` for attempts and counts.
Any observed forbidden state or an unmet goal exits nonzero. An interrupted
process saves its input in `interrupted.json`.

For a search made with `--dev`, first run
`./cw verify SEARCH/replay --out SEARCH/standalone` in the source checkout.
The verifier checks the standalone recording against the module plan and
every frame of the original trace. Use
`node tools/verify-exploration.mjs --check SEARCH` to check the recording
and executable digest without opening a graphics device.

On a graphics test lane, stage each passing result alongside the same
executable, assets, tools and runtime libraries. Preserve relative paths.
If a native build has a `.assets` symlink to a source directory outside
the staged tree, copy its contents alongside the executable under the
same `.assets` name. Lampline needs its main scene there.
Run `node tools/verify-exploration.mjs out/explore/{spout,tuxracer,jewels,lampline}`
in Bash with fresh copies of the results. This checks the binary digest and
writes a new `rendered` directory under each result with native GL and
WebGPU screenshots, state dumps and gameplay traces. Each backend’s
`*.comparison.json` compares the simulation with every rendered frame
through the goal. A mismatch reports the first divergent frame. This
requires the full search directory including the CPU recording. The
comparison covers gameplay fields and ticks. It does not compare pixels
or hash asset contents.
