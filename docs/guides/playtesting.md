# Playtesting and replay

A player presses jump and nothing happens. Did the input reach the game?
Did the player leave the ground a tick too early? Start by finding the first
tick where the observed outcome changes. This walkthrough uses Platformer3D
and a recording with a ground jump at tick 168.

## Build a native test game

Use the [Linux development requirements](guide:getting-started) and Node.js
24. Run these commands from the engine checkout. The trace, replay reduction
and live editing tools here are in the source repository.

For your own CMake game, desktop SDKs starting with v0.159.1 also include
the replay CLI. Run `"$SDK/cw" capabilities` from the game directory and use
a plan with your target name in `app`. The SDK reads the configured build
from `build/native` unless you specify `build` in the plan.

```sh
scripts/fetch-deps.sh
cmake -S . -B build/native -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C build/native platformer3d
mkdir -p out/jump
```

## Validate a replay plan

Run `cw validate` before a build. It reads `cw.json` by default and uses
the same parser as `cw test`. Referenced inputs resolve relative to the
plan. Validation does not start a compiler or game, create an output
directory, or check that the game actually exposes the requested fields.

```sh
./cw validate tests/playtests/jump.json
printf '[{"frames":200},{"frames":300}]\n' > out/jump/windows.json
./cw validate tests/playtests/jump.json --cases out/jump/windows.json --jobs 2
```

The first example uses five input events in the first 200 frames. Later
events belong to a longer recording. The second checks two windows and
reports a total of 500 frames. Read `cases` for each effective seed, field
list, assertion count and number of active inputs. The `jobs` value is the
worker count a batch would use. It is capped at the number of cases.

Warnings identify the zero-based case index, frame and path in the
expanded plan. Input paths refer to the loaded event array. Command
indices count semicolon-separated slots from zero.

| Code | What to check |
| --- | --- |
| `INPUT_AFTER_END` | The input occurs after the last simulated frame. |
| `RULE_AFTER_END` | A temporal rule begins after the last simulated frame. |
| `COMMAND_AFTER_END` | A timed command falls outside the simulation. |
| `UNUSED_AXIS` | Native replay reads lx, ly, rx, ry, lt and rt on pad one and only lx and ly on pads two through four. |

The CLI returns the first 64 warnings and counts all of them in
`warningCount`. Use `--strict` to fail on any warning with code
`PLAN_WARNINGS`. Invalid plans always fail. On an invalid case, inspect
`caseIndex`. Read `validate.schema` from `cw capabilities` for the
version 1 summary format.

## Create and verify a project

Use a [desktop SDK](guide:sdk#create-a-game-with-a-desktop-sdk) from
v0.259.1 onward or fetch the engine dependencies in a source checkout.
Choose a new directory. The four
templates are `empty_2d` (default), `empty_3d`, `platformer_2d` and
`platformer_3d`. The app name comes from the directory. Use `--app NAME`
to supply a C identifier instead. Existing directories are left untouched.

```sh
./cw new ../launch-pad --template platformer_3d
./cw test ../launch-pad/cw.json
./cw verify --all ../launch-pad
```

The generated `cw.json` includes `"project": "."`. On a build, the CLI
configures the project's native tree in `.cwbuild/native` for source builds
or `.cwbuild/sdk-<target>` for desktop SDKs, compiles the
target named in `project.cwproj` and leaves the project settings untouched.
The empty scenes test an action press. The platformers check a jump and
at least one pickup. Change the assertions as you change the game.

### Search a new project

`cw new` also writes `explore.json` with candidate actions and named goals.
The search chooses the input sequence. Try it on the project above.

```sh
./cw explore ../launch-pad/explore.json --objective "jump and land" --diagnose --minimize --out out/landing
./cw replay out/landing/replay
```

The platformer templates offer `collect a pickup` and `jump and land`.
The latter requires takeoff followed by four consecutive grounded ticks
with a pickup and no respawns. Empty projects offer `press twice`.
The creation result includes the plan path in `exploration`, the goal
names in `objectives` and a ready-to-run argument array in `explore`.
Pass that array after the CLI executable without shell expansion.
Edit the plan as the controls or goals change. Use `--validate` with
the objective name to review the plan without launching the game.
`verify --all` still runs the fixed replay suite separately.

Search and balance studies also accept `project`. Set it on the search
itself or inside each balance variant's `plan`. Paths are relative to the
JSON file. Keep these files outside the replay suite. For example, save
this as `search.json` next to the generated `cw.json` in an `empty_2d`
project created with `--app demo`.

```json
{
  "app":"demo", "project":".",
  "goal":{"field":"game.ticks","atLeast":4},
  "actions":[{"frames":5}]
}
```

Run `./cw explore ../demo/search.json` from the engine checkout. The
search builds the game and reports a hit at frame 4. On Linux, add
`--timeline` to reuse checkpoints during search. A balance study builds
each distinct project once before starting its workers. The search
report links the build log under `compilation`, and the balance report
lists the logs under `builds`.

Both commands hold each standalone project's native build lock until the last
simulation exits. A concurrent rebuild waits, so a single study uses one build
per project. For an external executable, wait until the search or study ends
before replacing the file. A different executable digest at the end causes
`BINARY_CHANGED`.

Search validates every action before trying the first candidate. In fresh
mode each candidate starts a separate game process with a clean save and trace.
The CLI launches the game directly and records a full replay for the selected
route.

For a suite, add plans under `tests/playtests/*.json` in the project.
Every JSON file there must be a plan for that app. Omit `project` there
to inherit the project root during suite verification, or specify
`"project": "../.."` for standalone use as well. Input files resolve
relative to the individual plan.

`verify --all` builds once, runs the root plan and each additional plan
twice in fresh CPU simulations, checks the assertions and compares every
frame. The report in `verification.json` links the results to the input
plans. It also audits `roots.txt` when present and validates all configured
export presets. Supply `--limits limits.json` for [asset budgets](guide:resources).
The asset check reuses the project's native cwpack. Preset validation requires the
export dependencies. Use `cw test` for the shorter development loop.

### Find the first failed project test

If `cw verify --all` returns `VERIFY_FAILED`, read `firstFailure.plan` to
locate the first failing gameplay plan. The `recording` and `repeat` paths
identify its two independent runs. When an assertion fails, the CLI
selects the recording that actually failed, even if the first run passed.
For example, to investigate a game that accidentally saves state between
launches, run these commands from the project root with a fresh output path.

```sh
cw verify --all --out out/check > verification-result.json
jq '.firstFailure, .next' verification-result.json
```

When `firstFailure.failedRecording` is present, follow the returned
`next.argv` array or run the offline diagnosis directly.

```sh
cw diagnose "$(jq -er '.firstFailure.failedRecording' verification-result.json)" --offline
```

If the two traces disagree, `firstFailure.difference` gives the first
divergent frame. Each changed field lists the original and repeated values
in that order. This can reveal nondeterminism even when both runs pass
all assertions. An asset-only failure points to `audit` instead.

## Test a gameplay edit quickly

On Linux, `cw dev` runs a CPU replay by loading the game as a module in
`cwhot`. The [Linux SDK](../sdk.md#playtest-an-sdk-game) includes this
host for native Ninja projects without plugins. A source checkout builds
the host on the first run.
A gameplay edit normally compiles the changed file and links a small
module. Each test starts a fresh game process with the plan's seed and
input. Globals, timers and saved state start clean.

For standalone projects with GCC on Linux x64, both the default C replay
module and the optional TinyCC module resolve C and math functions from
libraries already loaded by the host. The linker keeps startup objects and
GCC runtime helpers, including wide integer division. C++ links, builds
using `CW_SANITIZE` and projects with generated program tables keep their
usual link settings. Ninja still checks for added and removed source files,
header edits and packed asset changes on each request. When a game wrapper
adds shared files with `target_sources(game PRIVATE shared.c)` after
`cw_add_app()` in the same directory, the hot reload and CPU replay
modules compile those files too.

`cw dev` fingerprints the existing host while Ninja compiles the
edit. After the build the driver checks the file identity again and hashes
any replacement. A replay checks the resulting host, gameplay module and
asset pack together.

```sh
./cw dev ../launch-pad/cw.json --out out/first-edit
./cw inspect out/first-edit 1
./cw replay out/first-edit
./cw verify out/first-edit
```

Use a new output directory per run. The JSON reply contains the last
observed state, any first failing assertion, compilation time and paths
to the logs. Replay checks the host, module and packed asset hashes.
For loose assets, keep the source directory unchanged between runs.
`cw verify` builds the normal executable and checks the recorded fields
at every frame. Run it before relying on a change in a release build.

To keep the driver open between edits, start it once and send one JSON
object per line. An empty object requests a run. Use an optional integer
or string `id` to match a reply to its request.

```sh
./cw dev ../launch-pad/cw.json --stdio --out out/edit-session
```

```json
{"id":"before"}
{"id":"after"}
```

Wait for each reply before changing the files. The driver rereads the
plan, input and build dependencies for each request. It writes a separate
run directory under the session directory. Check `ok` on every reply.
A failed compile returns diagnostics without running old game code.
Correct the error and send the next line. Close stdin to end the session.

### Review compiler edits

When `cw build`, `cw test` or `cw dev` reports `BUILD_FAILED`, read
`diagnostics` first. Up to 24 located diagnostics are returned, with
errors first. The full output is in `log`. Use
`cw capabilities build --schema` to inspect the versioned response.

For example, a misspelled variable in `return scor;` can produce this
entry in `diagnostics[].edits` with GCC or Clang.

```json
{"file":"src/game.c","start":{"line":5,"byteColumn":8},"end":{"line":5,"byteColumn":12},"replacement":"score"}
```

Both positions use one-based line numbers and UTF-8 byte columns in the
original file. The end is exclusive. Identical positions describe an
insertion. An empty replacement deletes the range. The diagnostic's
own `column` follows the compiler's display convention.

Review the entire group. Confirm the path belongs to the project, the
file still matches the failed build and the ranges do not overlap.
Apply accepted edits from the end of each file toward the start and
rerun the failed command. The CLI leaves the source untouched. An edit
may be unavailable, especially inside macros and with TinyCC. Check
`suggestion` and `message` in that case.

#### Verify a proposed correction

For a complete group of local C or C++ edits, the diagnostic can include
a `preview` array with one entry per file. The CLI reads these files **after**
the compiler exits. A concurrent save during compilation can change the
source before this read. Rebuild if another writer was active.

1. Check every canonical `file` path and compare the SHA-256 of its raw bytes
   with `beforeSha256`. If any differ, discard the entire group and rebuild.
2. For each file, process `ranges` in reverse order. Replace the bytes
   from `startByte` up to but excluding `endByte` with the UTF-8 encoding of
   `diagnostic.edits[range.edit].replacement`. Both byte offsets and the
   edit index start at zero. Keep line endings intact.
3. Compare each proposed file to `afterSha256` before saving any changes.
   Review the diff and rerun the failed command. The hash confirms the
   transformation, while the build and gameplay checks test the repair.

The preview is optional. Ambiguous or overlapping ranges, relative paths,
files outside the project or inside the build directory, invalid UTF-8,
and groups over 128 edits or 4 MiB of source omit the whole preview.
The [repair test](repo:tests/cw-dev.mjs) checks that a standalone build
and a running development session agree on the same correction.

### Precompile common headers for edits

On Linux, list stable headers shared by all source files in the
`cw_add_app` call. The [3D platformer](repo:games/CMakeLists.txt) uses
its shared game header. A standalone project's declaration could be

```cmake
cw_add_app(my_game SOURCES src/main.c src/player.c EDIT_HEADERS src/game.h)
```

CMake includes the headers first in each translation unit in the
code-only edit and native development modules. Keep the same includes
in the source for the ordinary executable, full reloads, TinyCC and
carts. Avoid headers that depend on macros defined in individual source
files. A header change rebuilds the cache and dependent objects.
Verify the final result with `cw verify RUN` against the ordinary build.

With the [iteration targets](guide:testing#cpu-simulation-and-c-iteration)
built on Linux with GCC, run
`node tests/platformer-iteration.mjs 60 --compare-headers`. The test
alternates which build goes first, reloads each edit into the running
platformer and checks its tick counters. On one Linux x64 host with
GCC 15.2 the median fell from 80.8 to 71.0 ms and p95 from 93.8 to
82.6 ms across 60 pairs. This measures a warm single-file compile, link,
reload and CPU verification. It excludes initial header creation, Ninja
startup and rendering. [Recompute the measurements](repo:benchmarks/edit-0.291.0/check.mjs)
with `node benchmarks/edit-0.291.0/check.mjs`.

### Try TinyCC for gameplay edits

On Linux x64, put TinyCC (`tcc`) on your PATH and add
`--tcc` to `cw dev` for a standalone C project. This also works with
`--stdio` and parallel cases. The engine and host use the normal compiler.
Edits compile gameplay C files
with TinyCC and link a separate `_tiny.so` module with the system toolchain.

```sh
./cw dev ../launch-pad/cw.json --tcc --out out/quick-jump
./cw replay out/quick-jump
./cw verify out/quick-jump
```

Check for `"compiler":"tcc"` in the reply. Replay selects the recorded
module and checks its hash. Verification builds the standalone executable
with the regular compiler and compares the recorded fields at every tick.
Run verification before accepting a fix. Compiler extensions, floating
point behaviour and ABI support can differ. If TinyCC rejects the project
or the traces diverge, omit `--tcc` and investigate with the normal build.
The flag is optional and does not change the compiler used for exports.

### Test several scenarios per edit

Use a batch to test the same gameplay build with different seeds, input
scripts or assertions. Save an array of overrides in `cases.json`. An empty
object repeats the original plan. This example checks the original replay,
the same inputs with another seed, and the game without player input.

```json
[{}, {"seed": 42}, {"input": [], "assertions": []}]
```

```sh
./cw dev cw.json --cases cases.json --jobs 3 --out out/check-edit
./cw replay out/check-edit/case-0
./cw verify out/check-edit --jobs 3 --out out/verified-edit
```

Use `cw test` in place of `cw dev` to build the native executable once and
run the cases in separate processes. This also works in the desktop SDK.
Use `cw retest` on a batch containing at least one gameplay failure after
editing the game. For example, save `[{}, {"input": []}]` as `jump-cases.json`.
The second case omits the jump and should fail at frame 168. Without a
game change the retest should reproduce the same failure.

```sh
./cw test tests/playtests/jump.json --cases jump-cases.json --jobs 2 --out out/jump-batch
./cw retest out/jump-batch --jobs 2
```

The retest checks the original recordings before building. Previously
passing cases must match their traces exactly. Each previously failing
case must pass all its checks and repeat with an identical trace. See
`repaired` for the number of confirmed repairs and `failed` for all cases
that still need attention. A change in a passing control returns
`DIVERGED` even if every failed case has been repaired. Use `--build-dir`
to point `verify` or `retest` at a different configured native build.

In an open `--stdio` session, send the same batch inline.

```json
{"id":"edit-7","jobs":3,"cases":[{},{"seed":42},{"input":[],"assertions":[]}]}
```

Each override replaces the entire value of `seed`, `frames`, `input`, `fields`,
`assertions`, `limits`, `progress`, `rewardLoops`, `commands` or `env`. Relative input paths
resolve beside the base plan. Each resulting plan needs at least one field
to observe. Keep the app, project and build settings in the base plan.
Use 1–256 cases and 1–32 workers (default one). For large games start with
a few workers and measure memory use.

For standalone source projects, `cw test`, `cw verify` and `cw retest`
run the native build in the calling driver and hold the project build lock
until the replay or batch finishes. Other builds using the same lock wait.
Separate build trees can run concurrently. The lock protects build outputs.
Keep source files and loose assets stable while recording.

The driver validates the cases before building. Native CPU replays start the
executable directly and check for simulation support before launch. Within
one command, the driver reuses a binary digest only while file identity,
size and modification and change times remain unchanged. Each case gets a fresh
game process and save file. Keep loose assets unchanged until all workers
finish. A gameplay failure leaves other cases running. The reply and
`batch.json` list `results` in input order. Check `failed`, `first.index`
and the individual `failure` or error details. The zero-based case directory
holds the trace for inspection or replay. `compilation.ms` covers the shared
build and `elapsedMs` covers the batch of replays.

Give the whole batch directory to `cw verify` to build the standalone
executable once and compare all recorded fields on every frame. Use
`--jobs` to run 1–32 checks at a time (default one). The verifier checks
the source recordings and their hashes before building. A case without a
complete recording needs a fresh `cw dev` or `cw test` run. A difference produces
`DIVERGED` and per-case `comparison` details. If the standalone build
reproduces a failed assertion exactly, the comparison matches and the
command still reports `ASSERTION_FAILED`.

Standalone projects use an unoptimized gameplay module with the normal
engine build. In-tree games use their existing hot module and require
a configured Ninja tree. The Linux SDK supplies a prebuilt host. Use
`cw test` for other SDKs, custom link dependencies or projects with plugins. To retain a running game's state
across compatible changes, use [live editing](#try-a-c-edit-in-the-running-game).

## Package and check a build

```sh
./cw package ../launch-pad --all --validate
./cw package ../launch-pad --preset cart --version 1.2.3 --out out/launch
./cw verify out/launch
./cw publish out/launch --repo example/launch-pad --tag v1.2.3 --dry-run
```

`package` uses the project's export presets. Select a comma-separated list
with `--preset` or use `--all` for every configured preset. Omitting both
also builds every preset. Use a fresh output directory for each run.
`--validate` checks the configuration and required tools without building.
A failed preset returns a nonzero status even if other presets succeeded.

`packages.json` records each output file's SHA-256, size and executable
flag, and the targets of symbolic links. Keep this receipt with its
`packages/` directory. `verify` rechecks the directory offline and reports
changed, missing or unexpected files. It checks integrity relative to the
receipt. Store a trusted copy of the receipt separately for distribution.

To check reproducibility, build the same revision in two clean working
directories with the same toolchain, preset and version. Give each export
a separate output directory. Then compare the receipts and files.

```sh
./cw verify out/second --against out/first
./cw publish out/second --against out/first --repo example/launch-pad --tag v1.2.3 --dry-run
```

The optional `--against` check verifies both package trees before comparing
them. The two directories must be distinct. `ARTIFACT_CHANGED` means a
receipt no longer matches its own files. `PACKAGE_MISMATCH` means the app,
targets, versions or deliverable names differ. `PACKAGE_DIFFERENCE` identifies
files whose contents, executable flags or link targets differ between two
otherwise comparable builds. Inspect `comparison.differences` for the
before and after entries. A null entry means the path is absent on that side.
Matching outputs establish equality for those files. The tool cannot tell
whether the builds were independent. The check also runs before a live
publish when you supply `--against`.

The dry run lists release assets locally. **Omitting `--dry-run` creates a
GitHub release** via the authenticated GitHub CLI. The tag must already
exist on the destination repository and match every package version.
Only the archives, AppImages, APKs and carts returned by the exporters
are uploaded. Review the repository, tag and list before publishing.
The command does not push a tag, overwrite an existing release or deploy
a website.

## Look up a working example

Search the local manual from an engine checkout or a desktop SDK. The
checkout reads current files. The SDK includes a copy of the sections
and code examples from the build. No network or running game is required.

```sh
./cw docs 'search:waterfall spray'
./cw docs 'guide:water#waterfall-spray-and-mist'
./cw docs 'guide:input#actions-and-bindings'
./cw docs node:Water3D
./cw docs node:Water3D.position
./cw docs node:Weather3D.lightning
./cw docs cw_waves
./cw docs t3_object_add
```

- `search:` matches all terms within a heading and its text, including
  sample code. It ranks heading matches first and returns up to ten
  results per page. Each includes the source file, heading line and a short excerpt.
- `guide:` takes the returned ID and reads one section. Follow `next.argv`
  with the same CLI to continue. A page has at most 4000 characters.
  Concatenate pages with the same ID before extracting a code block.
  After the last page, the next command opens the following section
  if there is one in the same guide.
- `node:` lists base classes, properties and signals. Add a member name
  to see its declaring type. For example, Water3D inherits position from
  Node3D. The property record includes its type and default.
- A symbol query finds matching function names and exact type and macro
  names. Use the `t3_` prefix for functions in the pinned three.c header.

For guide searches and API symbols, follow the top-level `next.argv` until
it disappears to read every match. For example, `./cw docs cw_water_ --page 2`
opens the second page of water functions. On a guide search, each item's
own `next.argv` opens that section.

A misspelled symbol, node, member or guide ID can return up to five
`suggestions` one edit away. For example, `./cw docs node:Water3D.positon`
returns zero matches and a suggestion for `position`. Follow the chosen
suggestion's `next.argv` to verify it. Unknown guide IDs still return
`DOC_NOT_FOUND`.

## Run an agent playtest

After configuring CMake, use the `cw` launcher from a source checkout.
On systems without a POSIX shell use `node tools/cw.mjs` in its place.
Each command writes a single versioned JSON result to standard output.
A failure returns a nonzero exit code and includes a code and message.
Read the returned `dir` as RUN in subsequent commands.

If a CPU playtest returns `SIMULATION_ERROR`, fix the first engine error
before interpreting the score or changing the input. For a recognized
missing resource, `missingAsset` names it and `next.argv` opens this section.
For example, a game
without its asset pack can emit a full trace with zero points because it
never loaded the level. For a recorded run, check `run.log` in the returned
directory. For a custom `exe`, copy the matching `.cwpak` or `.assets`
alongside it using the executable's base name. Start a fresh run.

The same check protects exploration and balance trials. Rebuild the Linux
timeline host to stop at the first affected frame, including errors on a
forked branch. The engine sends that error with the frame before the
search can score the branch. Warnings alone do not fail a run.

```sh
./cw capabilities
./cw docs cw_water_river_at
./cw test tests/playtests/jump.json --out out/jump/original
./cw inspect out/jump/original 168
./cw replay out/jump/original
```

Use a new directory for each `--out`, or omit it for a unique directory
under `out/playtests`. To remove the jump, retain the first 167 frames
and replace all later input with an empty array. The branch should fail
at 168 with `ASSERTION_FAILED`. Run the diagnostic commands after that
expected failure.

```sh
echo '[]' > out/jump/tail.json
./cw branch out/jump/original 167 out/jump/tail.json --dry-run
./cw branch out/jump/original 167 out/jump/tail.json --out out/jump/miss
./cw diagnose out/jump/miss
./cw minimize out/jump/miss
```

The offline preview checks the recording hashes and replacement events without
launching the game or writing a run directory. It reports the scripted controls
before the game applies dead zones or routes events. Here, `held` shows the
forward axis held since frame 60. Removing the jump changes 22 frames.
`first.frame` is 168, `first.controls[0].key` is `buttons.south` and
`lastFrame` is 189. The original script releases the button on frame 190.
Use `changedFrames` to skip equivalent input before spending a replay.
A zero count gives null `first` and `lastFrame`. Text and wheel impulses
count only on the frame they occur, with details in `first.impulses` if
they differ on the first affected frame.

The prefix includes the selected frame. Use 0 to replace the entire script.
`retained`, `replaced` and `inserted` count input records within the run.
An empty tail keeps holding the prefix controls. To release them instead,
supply an event such as `[{"frame":168}]`. Omit `--out` with `--dry-run`.
Only a real branch can establish the effect on gameplay.

The branch starts a new process and checks all selected fields up to
the branch frame. Replacement events use absolute frame numbers. Inputs
stay held until the next event. The diagnostic command replays through
the failure and reports the surrounding input and decision history.
Minimization tries up to 128 deletions or groups of deletions, preserving
the first failure, frame, tick and all selected state at that frame.
Include progress fields to avoid finding an unrelated failure in a menu.

### Diagnose and reduce a test failure

Add `--diagnose` and `--minimize` to `cw test` to investigate a failure
before handing the result to another agent. Use either flag independently.
On Linux, `cw test PLAN --minimize --timeline` can reuse CPU checkpoints
during reduction. A passing run skips both steps. A failed assertion still exits with
`ASSERTION_FAILED` and keeps its original trace and checks.

```sh
printf '%s\n' '[{}, {"input":[]}, {"input":[]}]' > jump-review.json
./cw test tests/playtests/jump.json --cases jump-review.json --jobs 3 \
  --diagnose --minimize --by-control --trials 32 --out out/jump-review
```

This example intentionally fails. The first failed case by index is
case 1. Case 0 uses the recorded controls and passes. The first observed
state difference occurs at frame 40, before the counter check at 168.
Check these fields in the JSON reply or in `out/jump-review/batch.json`.

- `review.diagnosis` shows the failed observation, nearby inputs and
  decisions. For a batch, `review.passingCase` identifies the first
  passing case with matching game, duration, fields and checks. Inspect
  `comparison.changedSettings` before attributing a difference to input.
- `review.route` shows device events, bindings, UI responses and gameplay
  decisions on the failure frame. Its `comparison` is present only when
  there is a compatible passing case.
- `review.reduction.plan` names the confirmed reproduction inside the
  failed recording's `reduced/` directory. Replay it with `cw run PLAN`.
  `next.argv` supplies the command arguments. A false `complete` means
  the search ran out of trials before exhausting possible deletions.
- `review.error` reports a secondary error such as an unstable reproduction.
  Keep the original recording for investigation in that case.

A batch spends one reduction budget on the first failed case. Use
`--trials` to cap reduction attempts at 1 through 128, plus confirmation
runs. Add `--by-control` to try removing individual controls. Build
errors and incomplete simulations skip this review.

### Find a passing input change

Use `cw test --cases FILE --repair-input` to ask which controls would
have made the first failing case pass. The following batch includes a
passing run on a different seed, the failed run and a matching control.

```sh
printf '%s\n' '[{"seed":5},{"input":[]},{}]' > jump-inputs.json
./cw test tests/playtests/jump.json --cases jump-inputs.json --jobs 3 \
  --diagnose --repair-input --by-control --save-removals --out out/jump-inputs
```

The original assertion still fails. `review.passingCase` is 0 because the
checks match. For the intervention, case 0 changes the seed. The engine
selects case 2 instead. It reproduces both traces, reduces their input
differences and verifies the new passing trace twice. The original case
and game code stay unchanged.

Read `review.inputRepair` in the reply or `batch.json`.

- `passingCase` identifies the first passing case in index order with
  identical settings and checks and different inputs during playback.
  If none qualifies, `skipped` is `NO_INPUT_CONTROL`.
- `plan` is the verified passing plan. Run it with `cw run PLAN`.
  `report` points to the full explanation, including edits and controls
  beyond the first 16 shown in the reply.
- With `--by-control`, `interventions` identifies Start at frame 40 and
  South at frame 168. Removing either from this result restores the jump
  failure. `--save-removals` records those trials in `without-N/` beside
  the passing plan. This shows which controls mattered for this route.
  Other routes may also work.
- `complete` means removing any retained edit individually failed a check.
  Set `--trials` from 1 to 64 for the search, plus confirmation runs.
  With `--minimize`, the same explicit limit applies separately to each
  search. On Linux, add `--timeline` to branch from a saved prefix.

### Isolate controls in a failed recording

When a tester sends a single failed run, use its original executable
and reduce the inputs before changing gameplay code.

```sh
./cw minimize out/jump/miss --by-control --trials 64 --out out/jump/small
./cw run out/jump/small/plan.json
```

The second command should reproduce the failure. The reducer checks
the report against the saved trace, drops groups of records, then tries
individual frames and controls. Deleting a frame keeps earlier input held.
Removing the last button from a frame can instead leave a release.
The reducer can remove a device, individual buttons, keys, stick or
trigger axes, mouse coordinates (reset to zero), wheel axes, touches by ID
and whole text entries. It keeps the original frame numbers.

`initial` and `retained` count input records through the failure.
`removedControls` lists accepted control edits in order. Read the saved
plan for the final inputs, since a later pass can drop an edited frame.
`trials` counts attempted reductions. The budget accepts 1 through 128
and defaults to 128. Two final runs confirm the result outside this budget.

For long stretches of identical play before the failure, try
`cw minimize FAILED_RUN --by-control --timeline`. This also works with
`cw minimize BATCH --case 0 --timeline`. Use a Linux executable or
gameplay module with CPU timeline support. For a failed `cw dev` recording,
run the following before rebuilding the gameplay code.

```sh
./cw minimize out/failed-edit --timeline --by-control --out out/small-edit
./cw replay out/small-edit
```

Replay uses the recorded compiler choice, including TinyCC. The engine
checks the host, module and packed asset hashes before starting the
worker. If a rebuild changed them, use `cw retest RUN --dev` to record
the current result. Add `--tcc` for a new TinyCC build.

The worker first checks the saved trace through the failing frame against
a fresh replay. It keeps up to 15 checkpoints before the earliest changed
input and discards later checkpoints as edits move earlier. Both final
confirmations still start from frame zero in separate processes.

The `timeline` report separates initial verification (`verifiedFrames`)
from the work of testing edits. Add `trialFrames` and `reusedFrames` to
get the number of frames those trials would have simulated from scratch.
`checkpoints` counts checkpoints created across trials and `peakCheckpoints`
is the most retained at once. Short runs or edits near frame one may be
faster with the default mode.

`complete` means a full pass found no further individual deletion or
enabled control simplification. Multiple changes together may still work.
If the budget runs out, the confirmed plan remains usable. Retry
on its output directory with a larger budget if available. Each run starts
a new search. The comparison only covers recorded
state at the failure and the first failed check. Include inventory,
position or other relevant fields if the route matters.

### Diagnose a recording offline

Copy a run directory from CI or another agent. No executable, source tree,
display or compiler is needed. Use the engine CLI or a desktop SDK.

```sh
./cw diagnose out/jump/miss --offline
./cw diagnose out/jump/miss --offline --against out/jump/original
```

The command checks artifact hashes, streams the entire trace and verifies
the reported failure against the recorded checks. It returns the first
failed observation or the final frame for a passing run. No files are
written. An exit code of zero means the analysis succeeded. Read
`failure` for the gameplay result. For a failed check naming a recorded
field, pass `next.argv` to `cw` to [trace the field history](#trace-a-delayed-field-change).
With a passing reference, the command includes `--against` and sets
`--from` to the earliest observed input, decision or state difference.
The range ends at the failed check.

The optional reference must pass the same checks on the same game,
fields and frame count. Builds and inputs can differ. The comparison
stops at the observation frame. Values run from the investigated
recording to the passing reference.

| Result | What to inspect |
|---|---|
| `comparison.firstInput` | First differing input record. A null side means the previous input stayed held. |
| `comparison.decisions.firstDifference` | First different decision in the known history, such as a click reaching another widget. Its outer frame is one-based. Raw events use zero-based frames. |
| `comparison.decisions.firstByKind` | First difference in each event category when both histories are complete. Inspect `ui` for the first changed widget and `physics` for a changed movement result. |
| `comparison.firstDifference` and `onsets` inside `comparison` | First trace difference and first difference per observed field. |
| `comparison.sameBinary` and `comparison.changedSettings` | Whether the build digest matched and which of seed, commands and environment changed. |

In the jump example the missing button and divergent jump count both
appear at frame 168. A UI test can route a click differently on frame 3,
change gameplay on frame 4 and fail its assertion much later. Use
`explain` to test whether an input change fixes the failure.

Rebuild the native game to capture long histories. The hashed `events.json`
keeps the first 4,096 decisions and last 64 without duplicating overlap.
Starting at decision 4,161, the host writes the intervening decisions to
`decisions.jsonl`. The `stream` field in `events.json` counts those lines.
Copy the whole run directory. A missing or changed stream fails verification
against the hash in `report.json`. Offline comparison reads the stream in
order and can find the first different decision without launching the game.

The live ring can evict events even when the recording is complete. Older
builds may have only the tail or a gap after the prefix. `missingEvents`
counts missing decisions across the run. `incomplete` flags a possible gap
up to the observation. When `comparison.decisions.complete` is false,
comparison stops at the gap. A null difference then leaves later decisions
unknown. Offline summaries show up to 32 recent events and up to 256 events
at the first differing input. Check `atEdit.possiblyTruncated` before ruling
out a handler.

### Explain a failure with a passing run

Use two recordings of the same binary, mode and plan. Only their inputs
may differ. For the jump example above, run the following commands.

```sh
./cw explain out/jump/miss --against out/jump/original --out out/jump/explained
./cw replay out/jump/explained
```

The passing run adds a press at frame 168 and a release at 190. The
press alone satisfies every check in this plan. Removing it brings back
the failed assertion. Look for `player.jumps` changing from 0 to 1 in
`firstDifference.fields` and the ground jump decision in `history.edited`.
The engine event counter starts at zero, so an event at 167 belongs to
input frame 168.

The command replays both originals, tries removing groups of input edits,
then removes one edit at a time. By default an edit replaces a whole frame record.
A null `after` deletes that record and lets the preceding held input
continue. An explicit record with empty keys releases them. Every trial
runs through the end of the plan, including checks after the first failure.
The command replays the resulting plan again to confirm its state trace.

- `complete` means every remaining edit was individually tested and removing
  any one caused a failure. Other combinations may also work. If the
  search budget runs out first, the passing plan is still verified. Use
  `--trials N` to limit the search to 1–64 simulations (default 64).
  Replaying the originals and confirming the result are separate checks.
- `controls` gives the first failure seen when each tested edit was removed.
  Check whether a later requirement needed the edit.
- `onsets` gives the first observed difference per field up to the original
  failure. These observations depend on the fields you record. They cannot
  establish which line of game code caused a bug.
- Compare `history.failed.atEdit` and `history.edited.atEdit` for events
  on the first retained input edit. For example, a change to `mouse.x` on
  frame 3 can move focus from a checkbox to a button. Look for the widget
  path in the `subject` of the `ui` event. The replay frame is one-based,
  so the raw event has `frame: 2`.
- Each side also lists up to 24 recent events between that edit and the
  failure. `omitted` counts additional matching events in the saved
  history. `evicted` counts events overwritten in the engine ring.
  `incomplete` flags a snapshot that may lack the start of this interval.
- When needed, the command replays through the failure or first edit and
  checks the recorded state prefix. `atEdit.recovered` marks events taken
  from such a replay. If `atEdit.possiblyTruncated` is true, even that
  snapshot may begin partway through the frame. An absent event in a
  partial snapshot cannot rule out a handler.

When several controls change together, ask which ones matter.

```sh
./cw explain out/jump/miss --against out/jump/original --by-control
```

In this example, `interventions` reports `buttons.south` switching from
false to true at frame 168. The movement axis was already held. The
verified plan keeps that movement, and `controls` reports the failed
jump when the button change is removed.

With `--by-control`, `initial` and `retained` count individual changes.
`edits` still gives the resulting whole frame records. Each trial starts
from the failed recording's input at that frame. It can keep or drop
individual keys, pad buttons and axes, mouse coordinates and buttons,
wheel axes, touch slots and a text event. A new or disconnected device,
a deleted record and an explicit restatement of held input each stay
together. Earlier text and wheel events never repeat as held inputs.
The same trial budget applies. Check `complete` before treating each
retained control as necessary.

To inspect the effect of each edit separately, save the failed trials
from the final single-edit sweep.

```sh
./cw explain out/jump/miss --against out/jump/original --by-control --save-removals --out out/jump/proof
./cw diagnose out/jump/proof/without-1 --offline --against out/jump/proof
```

Each `controls[].removal.run` names a directory relative to the explanation.
The game replays the repair with that one edit undone and checks that the
same failure returns. `removal.decisions.firstDifference` compares handler
decisions and `removal.firstDifference` compares recorded state through
that failure. In both, the failed trial comes first and the repair second.
Check `removal.decisions.complete` for gaps in older recordings.
Pass `removal.why` as arguments to `cw` to inspect the interval from the
removed edit to the failed observation. Compare the first changed handler
in `window.firstByKind.ui` with the first changed state in
`window.observations`.

To check that the same handlers run again even when the final state
matches, add `--decisions`.

```sh
./cw explain out/jump/miss --against out/jump/original --by-control --decisions --save-removals
```

Each original and the confirmed repair must reproduce its own full
event history on replay. With `--save-removals`, each saved trial gets
one additional replay outside the search budget. Read `decisionReplay`
for counts. Different plans can take different routes. Only repeats of
the same plan must agree. A mismatch or incomplete history returns
`DIVERGED`. Inspect `comparison.reason` for `decision` or
`incomplete-history` when state matched. For a simulation batch these
checks cover the native recordings made from the selected cases.

For example, a click may need both coordinates corrected at frame 3.
With `--by-control`, undoing the X correction preserves the corrected Y.
The target can change on frame 3, the press count on frame 4 and the test
verdict on frame 120. Each saved trial costs one additional full run and
its disk space outside the search budget. If `complete` is false, only
edits individually tested after the last improvement have saved runs.

On Linux, add `--timeline` to reuse a checkpoint before the first changed
input. Both recordings must come from the same executable or the same
gameplay module build. The engine checks both original traces
against the checkpoint worker before trying edits. It still confirms
the final plan in fresh processes. For short searches the extra checkpoint
checks can cost more than replaying each trial from the start.

Read `explanation.json` for the full edit, control and onset lists. The
CLI prints the first 16 entries of each. Keep the original failed plan
as a regression test if the game should have accepted the original input.

### Plan format

Use [the jump plan](repo:tests/playtests/jump.json) as a starting point.
`build`, `run` and `test` read a plan path or default to `cw.json` in the
working directory. Use trusted local plans since they name build targets
and executables. The CLI stores the resolved plan and game settings in
its output. Keep credentials out of plans.

| Key | Meaning |
|---|---|
| version, app, frames | Schema 1, CMake target name and positive frame count |
| build, exe | Optional paths relative to the plan. Build defaults to the engine's build/native. Set exe for an external game outside the standard layout. |
| input, seed | Inline array or relative JSON file and an unsigned 32-bit host seed (default 1) |
| env | String game settings or CW_SIM_AUDIO |
| commands | Up to 32 semicolon-separated debug requests. The first runs at frame 2, the next at frame 3 and so on. Prefix a command with `@10 ` to run it at frame 10. Reserve one slot for diagnostic capture views. |
| limits | Numeric field rules checked every frame. Use inclusive `min` and `max`, exclusive `below` or `maxGain` for the largest allowed increase since the previous frame. |
| placements | Check packed 2D or 3D positions on a frame or inclusive frame range. |
| rewardLoops | Detect repeated payments during one visit or across return trips. |
| progress | Require a field to change by a signed amount within a deadline. Use optional `from` to begin observing at a specific replay frame. |
| fields | Extra debug fields to trace from frame one |
| assertions | Check field at frame and optionally through an inclusive end frame. Use one of `equals`, `differs`, `atLeast`, `atMost` or `equalsField`. Assertion fields are traced automatically. |

`build` only compiles. `run` uses an existing build. `test` does both.
`replay RUN` checks the executable digest and compares the whole trace.
`verify RUN` rebuilds and allows a different binary, reporting the first
divergence. To check a repair against an existing failure, use `retest`.
If the intended behavior itself changed, run `test` on the updated plan.
These runs start with isolated save files. Keep external assets and game
settings fixed when comparing builds. The trace covers only selected fields.

### Verify recorded decisions

A click can reach a different widget while the press count stays at zero.
Add `--decisions` to compare recorded events in order alongside the state
trace. Use `replay` for the same executable and `verify` after a rebuild.

```sh
./cw replay out/jump/original --decisions
./cw verify out/jump-batch --jobs 2 --decisions
```

`comparison.stateMatch` reports state parity alone. `comparison.match`
requires matching state and complete, equal decision histories. If only
the events differ, the command returns `DIVERGED` with `reason` set to
`decision`. Read `comparison.decisions.firstDifference` for the one-based
frame and the before and after events. Either event can be null when
one stream ends. The events include zero-based frames and their original
ticks, seats, kinds, subjects and details. Changing a diagnostic message
can therefore break this check. Only decisions recorded by the engine or
game are observable.

When a gap in an older recording prevents comparison and no earlier
difference is known, matching state still returns `DIVERGED` with
`reason` set to `incomplete-history`. Rebuild the native game and record
a fresh baseline. Without the flag, replay and verification continue to
compare state alone.

### Compare two fields in a replay

A courier pilot sees movement before the host receives an update. The
[Orbital Dispatch plan](repo:tests/playtests/dispatch.json) allows a gap
of up to 50 units during the run. Once the courier is home, the positions
must match exactly on every frame from 560 through 600.

```json
[
  {"frame":1,"through":600,"field":"host.x","equalsField":"pilot.x","tolerance":50},
  {"frame":560,"through":600,"field":"host.x","equalsField":"pilot.x"}
]
```

Put these entries in `assertions`. Both fields are traced automatically.
They must have different names and belong to the same simulation.
Without `tolerance`, values must match exactly. With it, both values must
be numbers and their absolute difference cannot exceed the nonnegative
threshold. The first mismatch reports `field` and `actual` alongside
`expectedField` and `expected`. Set the first tolerance to zero to see
the pilot pull ahead at frame 65 in the bundled replay.

### Measure disagreement in a recording

Run the delivery example once. Compare any two recorded numeric fields
without starting the game again. Both commands check the recording hashes.

```sh
./cw test tests/playtests/dispatch.json --out out/dispatch
./cw drift out/dispatch host.owner pilot.owner
./cw drift out/dispatch host.x pilot.x --tolerance 40
```

The ownership report shows four intervals totaling 32 frames. The longest
runs from frame 46 through 64. Frame 65 is the first match afterward.
The position report counts only gaps greater than 40 units. The largest
gap is 48 at frame 225.

| Result | Meaning |
|---|---|
| `first` | First frame outside tolerance, or `null` if all frames match |
| `peak` | Earliest frame with the largest absolute difference, even within tolerance |
| `intervals`, `mismatchFrames` | Number of separate disagreements and total frames outside tolerance |
| `longest` | Earliest longest disagreement, or `null` if none. Its `recoveredAt` is null if still open at the end. |
| `last`, `withinToleranceAtEnd` | Final values and whether their gap meets the threshold |

The command succeeds when analysis completes. To fail a replay after more
than 20 consecutive frames of disagreement, add this entry to `assertions`.

```json
{"frame":1,"through":600,"field":"host.owner","equalsField":"pilot.owner","maxMismatchFrames":20}
```

A match resets the count. A numeric `tolerance` makes any gap at or below
that threshold a match. Omit `maxMismatchFrames` or set it to zero to fail
on the first mismatch. With a limit of 18 the example fails at frame 64.
The failure includes `from: 46` and `mismatchFrames: 19`. A short mismatch
can still be open when the range ends. Use an additional exact assertion
at the end if the two values must finish in agreement.

### Retest a repair

Suppose an agent records a missed jump, patches the input handler and wants
to prove the player now jumps. Keep the original input and assertions. After
editing the source, run one of the following commands.

```sh
./cw retest out/failed-jump
./cw retest ../other-workspace/out/failed-jump --build-dir build/native
```

The command checks the recording hashes and recomputes the first failure from
the saved gameplay trace. It rejects a passing recording with `NO_FAILURE`.
It then rebuilds the target, runs the entire plan and reports the first
changed frame in `comparison`. A changed trace is expected after a fix.

Check `repair.previousFailure` for the original failure and `failure` for any
remaining or new violation. A later failure also returns `ASSERTION_FAILED`.
A passing run starts again with a fresh save file. The second run must match
the first across every recorded frame and field. A mismatch returns
`DIVERGED`. On success, `repair.fixed` is true and `repair.repeat` includes
the frame count and trace digest. The new recording contains the second run
under `repeat/`. Only the checks and fields in the plan are covered.

With `retest --decisions`, a repaired game may change the original
decisions. Inspect `comparison.decisions` for that change. The two runs
of the repair must agree on state and decisions under `repair.repeat`.
In a batch, previously passing cases must also match their original
decisions. For the persistent driver, send `"decisions":true` with
a `retest` request.

With a Linux SDK, use `"$SDK/cw" retest FAILED_RUN --build-dir build/native --dev`
to run the original checks in a different Ninja build, even after the
producer's build is gone. The same flags work for a batch.

On Linux, the SDK or a source checkout can run the same checks in the gameplay
module. Start with a failed recording from either the standalone game
or the module. For a batch, add `--jobs 2` to check two cases at once.
Previously passing cases must match every recorded frame. A fixed case
must pass twice with matching traces. Use `verify` on the successful
result to confirm that the standalone game produces the same trace.

```sh
./cw retest out/failed-jump --dev --out out/quick-repair
./cw verify out/quick-repair
```

For a standalone Linux x64 C project, add `--tcc` to `--dev` to use TinyCC.
Use the ordinary standalone retest when relocating a build with `--build-dir`.

An open `cw dev PLAN --stdio` session accepts a recording directory in
place of new cases. Paths resolve from the driver's working directory.
Send one request per edit and use the returned `dir` for verification.

```json
{"id":"jump","retest":"out/failed-jump"}
{"id":"controls","retest":"out/jump-batch","jobs":2,"decisions":true}
```

The driver checks that the current plan targets the recorded game and
build, then uses the saved inputs, fields and assertions. Changing the
live plan's expectations cannot turn a failure into a pass. The session's
compiler choice applies to the new run. Omit `jobs` for a single recording
and keep `cases` and `retest` in separate requests.

When moving a trusted recording, copy the whole run directory. The optional
`--build-dir` resolves from the current directory and replaces the saved
project, build and executable paths. Configure a native CMake tree with the
same target first. Single-run `verify` accepts the same override. Native
`replay` accepts it too and still requires the identical binary.

## Look up one command

Run `cw --help` for the full JSON command list. Use `cw test --help`,
`cw test -h` or `cw help test` for the same JSON as `cw capabilities test`.
Help queries take the command name alone and never start that operation.

Use `cw capabilities COMMAND` when an agent already knows which operation
to run. For example, check whether a build supports input repair before
asking it to compare failed cases with a passing control.

```bash
./cw capabilities test | jq '{subject,positionals,options,defaultPlan,details}'
./cw capabilities assets | jq '.details.textureLimits'
./cw capabilities explore | jq '.options.dev'
```

The response uses the standard envelope with `command` set to
`capabilities`. The requested command is in `subject`. Read `positionals`
for the argument names and `options` for accepted long options without the
leading `--`. A `boolean` takes no value. A `string` takes one argument,
including for numeric options like `--jobs 3`. The list covers all modes
of the command. Check `details` for mode restrictions and limits. For
example, `test --repair-input` needs `--cases FILE`.

To check an agent's proposed arguments before launching a process, request
JSON Schema draft 2020-12 for one command.

```sh
./cw capabilities explore --schema > explore-schemas.json
```

Validate a proposed call like this one against `schemas.input`.

```json
{"command":"explore","args":["tests/explore/meadow.json"],
 "options":{"workers":"8","objective":"reach the second platform","diagnose":true}}
```

Pass the command and positional arguments as separate strings, then append
`--name=value` for strings and `--name` for true flags. Omit disabled flags.
The schema checks argument counts, option names, types and worker bounds.
The CLI still checks mode combinations, files and game data. For a search,
add `--validate` to review the plan before launching workers.

Use `schemas.response` to check the command name, protocol version and
common success or failure fields on the resulting JSON. Command-specific
payloads can carry additional fields. The schema query itself runs offline
and does not execute the requested command.

Plan commands also include `plan`, `predicates` and `defaultPlan`. SDK
queries omit unavailable options. Asking for an unavailable command
returns `USAGE`. Run `cw capabilities` without a subject for the full
command list and common response schema.

Supply each option once. An empty option value, a repeated option or an
option belonging to another command fails before any build or recording.
Use the returned `option` and `next.argv` to look up the command and
correct the arguments.

For example, `./cw simulate --wokers=4` returns an error with
`option: "wokers"`, a suggestion named `workers` and
`next.argv: ["capabilities","simulate"]`. Use that lookup to check
the spelling and accepted value type. Flag suggestions only include
options available for the selected command.

A misspelled command such as `./cw simluate` also points to its help.
If several commands are one edit away, `next.field` points to
`suggestions`. Each entry has its own `name` and `next.argv`.
For example, `./cw rtest` offers both `retest` and `test`.
The CLI never runs a guessed command or forwards its arguments.

Commands accepting `--jobs` or `--workers` check the worker count before
reading the plan or creating a run directory. Use a decimal integer from
1 to 32. An invalid count returns `USAGE`, the option name and
`range: {"min":1,"max":32}`.

## Check command latency

Use `--elapsed-budget-ms N` on any command to check a positive time
budget in milliseconds. Start by timing validation, then measure a warm
edit after the initial build.

```sh
./cw validate tests/playtests/jump.json --elapsed-budget-ms 250
./cw dev tests/playtests/jump.json
./cw dev tests/playtests/jump.json --elapsed-budget-ms 100
```

The numbers are example targets. The last two commands need a configured
Linux source build with the platformer3d module. A single command measures from Node process startup through
completion, before encoding the response. This includes loading the CLI,
waiting for a build lock, compiling and verifying the replay. Time spent
in the launcher, output transfer and process shutdown is excluded.

For `dev --stdio`, `simulate --stdio` and `timeline`, each line gets its
own budget from the start of request handling. Idle time and waiting in
the queue for earlier requests are excluded. Read each response before
sending dependent work. A successful operation that ran over budget
returns a result like this abbreviated example.

```json
{
  "version": 1,
  "command": "dev",
  "ok": false,
  "category": "budget",
  "code": "ELAPSED_BUDGET_EXCEEDED",
  "message": "Operation succeeded but exceeded its elapsed time budget. Any changes have already taken effect.",
  "elapsedBudget": {"scope":"request","limitMs":100,"elapsedMs":112,"met":false},
  "next": {"action":"inspect","field":"elapsedBudget"}
}
```

The check runs **after completion**. The response retains the completed
operation's data. Use its recording or receipt. Avoid repeating a publish,
a timeline push or another state change just because the budget was missed.
A single command exits with status 1 on a miss. Stream clients should
check every line's `ok` field. If the operation itself failed, handle the
original error first and inspect `elapsedBudget.met` separately.

If a warm `cw dev` run misses its budget, compare `compilation.lockMs`
(time acquiring the build lock) with `compilation.ms` (time building
after acquisition). The latter includes `compilation.configureMs` for
configuration and reuse checks. The CLI reports these values on compiler
errors too. For a single run, `elapsedMs` measures replay separately.

Two agents sharing a build directory take turns through the replay so
one cannot replace the other's game module or assets. Waiting drivers
watch for the lock directory to disappear and retry the atomic lock.
They also poll every 250 ms in case file notifications are unavailable.
For many inputs on the same build, use `cw dev PLAN --cases FILE --jobs 4`
to build once and run four cases concurrently.

Read `elapsedBudgetSpec` from `cw capabilities COMMAND`, or the schema
at `protocol.response.properties.elapsedBudget` in `cw capabilities`.
For a shared default, set `"elapsed-budget-ms": "100"` under `commands.dev`
in the configuration file. Use `cw timing --budget-ms` for rendered frame
durations.

## Share command defaults across a project

Save a versioned JSON file alongside the project and pass it explicitly with
`--config FILE`. This example runs from the engine checkout. Save it as
`agent.json` to validate a jump plan and optimize an animation pack.

```json
{
  "version": 1,
  "commands": {
    "validate": {"plan": "tests/playtests/jump.json"},
    "assets": {"optimize": true},
    "simulate": {"workers": "4", "max-frames": "100000"}
  }
}
```

```sh
./cw validate --config agent.json
./cw assets samples/anim_retarget/project/roots.txt --config agent.json --out out/packed
./cw capabilities | jq '.configuration.schema'
```

Paths resolve from the working directory, exactly like command-line paths.
Use option names without leading dashes. Value options take strings, even
for numbers. Flags take booleans and `false` leaves a flag unset. Explicit
command-line values win. A positional plan also overrides a configured
`plan`. Other positional arguments always come from the invocation.

The file must include the selected command. Unknown names, wrong types,
recursive `config` entries and `stdio` entries fail with `INVALID_CONFIG`.
Every entry gets these structural checks. The selected command also checks
its mode, available SDK features and combined options. Use
`cw capabilities COMMAND` to check for `options.config`. Commands without
options and `publish` do not read defaults.

After loading a configuration, results include `configuration.path`, the
SHA-256 of the exact file in `configuration.sha256` and the list of applied
keys in `configuration.applied`. Persistent sessions read the file once
at startup and return the same fingerprint on each response.

## Failure recovery

Read `protocol.response` from `cw capabilities`. This JSON Schema (draft
2020-12) describes version 1 of the common response for each invocation
and each line returned by `cw dev --stdio`. Allow extra command-specific
fields. A parse error before a command is known has an empty `command`.
The persistent driver keeps listening after a malformed request.

On `ok: false`, use `category` for routing across platforms and `code`
for the precise failure, including native filesystem and argument parser
codes. The schema lists the categories. Use `message` for display.
Read `next` only on failures.

| Action | How to respond |
| --- | --- |
| `inspect` | Read the top-level property named by `field`, such as `diagnostics`, `repairs` or the first failing batch case in `first`. |
| `choose-path` | The directory at `path` already exists. Pick a fresh destination and retain the original evidence. |
| `run` | Pass `argv` as separate arguments to the same CLI, outside any persistent session. |

For example, a failed jump recording can return the following `next` object.

```json
{"action":"run","argv":["diagnose","/game/out/jump/failed","--offline"]}
```

This reads the saved failure without launching the game. Check that the
path belongs to the run you requested. Pass the argument array directly
to a process API with shell expansion disabled. A `capabilities` suggestion
asks the agent to check command availability and usage before retrying.

## Test a gameplay objective

Use `cw test --objective` to find and replay a route through a game. In a
new Linux SDK project, try the objective that ships with the 3D starter.

```sh
cw new harbor --template empty_3d
cw test harbor --objective "press twice" --workers 2 --diagnose --minimize --out first
cw replay first/replay
```

The directory selects `harbor/explore.json`. From inside the project,
omit the directory to use `./explore.json`. Supply a file directly or with
`--plan` for a different search. The name must match a key in `objectives`.
A typo returns the available names before building. Plain `cw test` still
runs the recorded inputs in `cw.json`. Use a separate invocation for
`--cases` or `--repair-input`.

The result has `command: "test"` and `mode: "objective"`. The search shares
its attempt budget, worker scheduling, replay format and diagnostics with
`cw explore`. Use `--attempts` to override the budget per seed. For a
single seed, parallel workers use Linux timelines. On a miss, follow
`next.argv` to inspect the evidence. A failed search only describes the
routes tried within this budget.

## Choose a named objective

Give an agent several tasks in one search plan. In an engine checkout with
`platformer3d` built, try the two objectives in `tests/explore/jump-objectives.json`.
The first checks takeoff. The second checks takeoff followed by eight
consecutive frames on the ground. Both share the same inputs and death limit.

```sh
PLAN=tests/explore/jump-objectives.json
./cw explore "$PLAN" --objective jump --validate
./cw explore "$PLAN" --objective "land a jump" --attempts 12 --workers 3 --diagnose --minimize --out out/landed
./cw replay out/landed/replay
```

For a single world, `--workers` automatically enables the Linux timeline.
Workers branch from saved checkpoints to try sibling inputs in parallel.
On other platforms omit the worker count for a serial search. With a
`seeds` list, workers each take a seed on any platform. Add `--timeline`
on Linux to reuse checkpoints within each seed. Use either `--workers`
or `--jobs` with a count from 1 to 32.

### Reach the second platform

Try a complete crossing in the Linux checkout. The
[Meadow plan](repo:tests/explore/meadow.json) starts the level, runs
toward the gap and hands control to the search at frame 180. The
agent can vary the jump timing, continue forward or release the controls.

```sh
ninja -C build/native platformer3d
./cw test tests/explore/meadow.json --objective "reach the second platform" \
  --attempts 100 --workers 8 --diagnose --minimize --out out/meadow
./cw replay out/meadow/replay
```

The first stage requires an airborne jump. The second requires eight
consecutive grounded frames inside Meadow's bounds at floor height with
zero deaths. A brief contact with a crate on the starting island fails
the position checks. Death is a condition on the winning route. Other
attempts may fall while the search explores the gap.

In a Linux x64 run the search used 41 attempts and finished on frame
251. The minimized replay kept six input events. Repeat with
`--attempts 8 --out out/short` in place of the original limits and path
to get `GOAL_NOT_REACHED`. Run the returned `next.argv` with `cw` to
inspect the closest recorded attempt. Read `partial.progress.unmet` for
the measured gaps. They describe this attempt, not a proof that the
platform is unreachable.

### Define an objective

To author a plan, replace `goal` with an `objectives` object mapping each
task name to an ordinary goal or sequence. Use up to 256 names, each
1 to 128 characters long, without control characters or surrounding spaces.
The CLI matches names exactly. If the name is missing or unknown, the
`USAGE` response lists the available names in `objectives`. Use `--validate`
for discovery without writing files. Validation checks only the selected goal.

For a close spelling such as `--objective "land a jmp"`, inspect
`suggestions`. Each entry gives the exact name and a `next.argv` array
that validates the suggested goal in the same plan. The lookup omits
run options and project defaults from the original command. After checking
the goal, retry the original command with the corrected name. A rejected
name or invalid static plan leaves `--out` available for that retry.
Once a build or simulation starts, preserve its directory for diagnosis
and choose a new one for subsequent runs.

The report stores the name in `objective` and the resolved predicate in
`plan.goal`. Replay uses the recorded inputs and assertions even after you
edit the list.

## Check a search before building

```sh
./cw explore tests/explore/landing.json --validate --strict
./cw explore tests/explore/short-jump.json --validate
```

Validation parses the search and its actions without compiling a game,
starting a simulation or creating an output directory. Pass the same
`--attempts`, `--timeline` and `--jobs` settings you plan to use.
Read `explore.validate.schema` in `cw capabilities` for the response format.

An ordered goal can finish at most one stage per frame. The short jump
requires one frame for takeoff and 60 more for the second stage. Its only
action lasts 50 frames and the plan allows one action per route.
`SHORT_SEARCH` reports the 11-frame shortfall. The setup before frame 90
does not count. Extending the action to 61 frames gives the search enough
time to try the goal.

`SHORT_RULE_WINDOW` reports a temporal rule whose start or sequence deadline
is beyond the last frame reachable with the attempt budget. Its `path`
points to the setting and `shortfall` counts the extra frames needed.

`availableFrames` is an upper bound on action frames in one route. It
accounts for the depth, attempt budget, action order in a partial batch
and the full recovery allowance. `CONFLICTING_GOAL` flags incompatible
bounds or equalities on a field within a stage. Add `--strict` to fail
with `PLAN_WARNINGS` when either warning is present. A clean result
does not establish that a route exists or that the running game exposes
every requested field.

## Try actions in parallel

On Linux, give a single search several persistent CPU simulations. Each
worker keeps its own checkpoints and save file. Starting at one decision
point, workers try different actions concurrently.

```sh
./cw explore tests/explore/landing.json --timeline --jobs 3 --attempts 12 --out out/landing
./cw replay out/landing/replay
```

The planner accepts results in action order. A faster worker cannot change
the winning route, coverage or the order of tied candidates. A batch stops
at the remaining attempt budget. When a goal is reached, later actions in
the same batch may have finished already. Their cost counts toward `runs`
and `ticks`. The report counts them in `discarded` and excludes them from
`attempts` and coverage. Use `"sweep":true` in the plan to keep searching
after success.

`--attempts N` overrides the plan's `budget` for each seed. The report saves
the effective budget. Replay verification, recovery and reduction have their
own costs. Without a `seeds` array, `--jobs` enables the Linux timeline and uses
at most 32 workers, capped by action count and budget. With a `seeds` array,
workers split seeds instead. For short actions the extra processes may cost
more than they save. Start with one worker and compare `elapsedMs`.

## Search after a gameplay edit

On Linux, `cw explore --dev` builds the gameplay module
and runs the search in the same host as `cw dev`. Use a fresh directory.
For example, search for a takeoff followed by eight grounded frames,
then check the resulting replay in the standalone game.

```sh
./cw explore tests/explore/landing.json --dev --timeline --out out/jump-search
./cw verify out/jump-search/replay --out out/jump-search/standalone
node tools/verify-exploration.mjs --check out/jump-search
```

For a standalone C project on Linux x64, add `--tcc` to `--dev` to
compile gameplay with TinyCC. Omit `--timeline` to start a fresh host for
each candidate. Both modes confirm the selected inputs in a fresh process.
The report and saved recordings identify the module build. This applies to
partial results, limit violations and escape routes too. Keep the module,
host and asset pack together for `cw replay`.

The last command checks the standalone executable digest and compares the
recorded plans and gameplay traces without rendering. On a graphics test
machine, omit `--check` to replay the route on GL and WebGPU. See
[Testing](guide:testing) for staging instructions.

## Target a player in an array

Use `{"field":"sim.hp[1]","atMost":890}` in a goal or assertion to read
one player's health from a registered numeric array. Add `"frame":187`
to check a particular replay frame. The selector travels with the
recording, so `cw inspect` shows `sim.hp[1]` as a single number. Use
`cw capabilities test` to check for `plan.selector`. The game executable
also needs support for indexed debug fields. Rebuild older games first.

## Discover inputs and search for new gameplay states

Build the sample, then ask the running game which bindings it has at the
end of a CPU plan. Each run needs a fresh output directory.

```sh
ninja -C build/native river_canyon
./cw actions tests/playtests/canyon.json --seat 0 --out out/canyon-controls
./cw explore tests/explore/dive.json --out out/dive --timeline
```

`actions.json` lists the selected seat's device masks, current strengths,
deadzones and bindings. The CLI adds replay choices for supported keys,
pad buttons and axes. Check `alsoBound` for other actions on the same
input. In Platformer3D, Space can both start and jump. A binding is a
candidate input, and a menu may still consume it. Use the event history
and gameplay fields to verify the result.

### Read controls from a running game

For a one-command search, omit both `actions` and `controls`. Build
`platformer3d`, save this plan as `jump.json` and run
`./cw explore jump.json --out out/jump`.

```json
{
  "app": "platformer3d", "start": 90, "depth": 1, "budget": 10,
  "setup": [{"frame": 40, "buttons": ["start"]}, {"frame": 44}],
  "discover": {"seat": 0, "frames": 20, "hold": 3},
  "goal": {"field": "player.jumps", "atLeast": 1}
}
```

The engine plays through the menu, records the controls on frame 89
and tries each input from frame 90 until the character jumps. The
probe runs in a separate CPU simulation with the same build, seed and
setup. Its run and frames count toward `runs` and `ticks`, leaving the
attempt budget for the actual search. If the search starts at frame 1,
the probe observes one neutral frame. The first search input still lands
on frame 1. Each seed gets its own probe.

Choose a seat from 0 through 7. The default is 0. A seat with no replayable
bindings fails before any branches run. Inspect `controls/actions.json`
beside the seed's report for the bindings, or use `resolvedActions` in
`report.json` to look up route indices. A probe captures a single point
in time. If a later menu changes the controls, move the transition into
`setup` or use a saved catalogue.

`--validate` stays offline. For live discovery it returns `actions: null`,
the intended seat and probe length, and upper bounds for worker count
and available frames. To check the exact action count offline, use a
saved catalogue as follows.

### Search without naming buttons

Run `./cw actions tests/playtests/jump.json --out out/jump-controls` after
building Platformer3D. Save this search as `out/discover.json`.

```json
{
  "app": "platformer3d", "start": 40, "depth": 2, "budget": 56,
  "controls": "jump-controls/actions.json",
  "discover": {"frames": 50, "hold": 4},
  "goal": {"field": "player.jumps", "atLeast": 1},
  "rewards": {"level.ticks": 0.01}
}
```

Run `./cw explore out/discover.json --validate` to count the choices.
Then run `./cw explore out/discover.json --out out/found`. The sample
finds Return on frame 40 and K on frame 90. Verify the jump with
`./cw replay out/found/replay`.

Use `discover` in place of `actions`. The search takes the first replay
choice for each action in catalogue order, skips actions with no usable
input and tries each distinct input once per branch. Omit `hold` to keep
each input active for the full interval. The budget still caps attempts.
The catalogue describes one seat at the end of the recorded plan. Refresh
it after a control change. An explicit list can include waits or a
particular combination of inputs.

### Discover simultaneous inputs

Use the River Canyon catalogue from the start of this section. Save
this as `out/swim.json` and run `./cw explore out/swim.json --out out/swim`.

```json
{
  "app": "river_canyon", "start": 2, "depth": 1, "budget": 36,
  "controls": "canyon-controls/actions.json",
  "discover": {"frames": 24, "pairs": true},
  "goal": {"sequence": [{"all": [
    {"field": "canyon.speed", "atLeast": 7},
    {"field": "canyon.depth", "atLeast": 1}
  ]}]}
}
```

The swimmer must dive and move faster than the current at the same time.
The search finds W and Space on frame 2 and reaches both targets on
frame 21. Set `pairs` to `false` and run again with a fresh output path.
None of the eight individual inputs meets both conditions.

Pairs follow single inputs in catalogue order. With eight distinct choices,
allow up to 8 + 28 attempts to try every combination at depth one.
Keyboard aliases share one choice. Opposite D-pad directions and conflicting
values on one pad axis are skipped. The pair search accepts up to 64
distinct inputs. Check the expanded count with `./cw explore out/swim.json
--validate` before increasing the depth.

### Select bindings by name

To plan with named actions, save the following as `out/search.json` and
run `./cw explore out/search.json --out out/search-results --timeline`.
Omit `--timeline` for fresh processes. The catalogue path is relative to
the search plan. Resolution prefers inputs with the fewest shared bindings
unless you specify a binding. Replay files contain concrete input events.

```json
{
  "app": "river_canyon", "start": 2, "depth": 3, "budget": 12,
  "controls": "canyon-controls/actions.json",
  "goal": {"field": "canyon.depth", "atLeast": 1},
  "coverage": {"canyon.depth": 0.5, "canyon.speed": 2},
  "limits": [{"field": "canyon.laps", "min": 0, "maxGain": 1}],
  "sweep": true,
  "actions": [
    {"frames": 20},
    {"action": "dive", "binding": "key:space", "frames": 20},
    {"action": "downstream", "frames": 20}
  ]
}
```

Coverage groups numeric values into buckets using floor(value / width).
Choose meaningful gameplay fields. A tick counter would make every frame
look new. The planner prioritizes routes that discover new combinations or
directed transitions, then reward. `sweep` continues after reaching the goal
until the budget or queue runs out. The report records bucket order, a route
to each state and prefixes where every tested action left those fields
unchanged. Inspect these `stalledRoutes` for possible softlocks. Waiting
animations and incomplete observations can produce the same result.

Limits check each observed frame against inclusive `min` and `max` bounds
and the increase from the previous frame against `maxGain`. For an economy
test, set a maximum plausible gain per frame on the currency field. A
violation fails the run even if a different route reached the goal.
The planner reduces the earliest failure it found and verifies it in a
fresh process. The raw input arrays remain available in `failure.json` and
`replay.json`. For an external CMake game, give the search both `build` and
`exe` relative to the working directory. For standalone projects, use
`project` relative to the search file.

Use `./cw explore tests/explore/landing.json --by-control` to simplify
winning inputs, violation recordings and the closest observed misses.
Search still tests the original actions. During reduction the planner
can remove individual controls, so the saved script may contain button
combinations outside the action list. Setup records stay intact.
A successful route must reach the same milestones on the same frames
and match the observed goal state. A failure must preserve the observed
violation and its state.

Each result uses up to `budget` reduction trials. Check
the result under `success`, `failure`, `nearest` or `partial`. Inspect
`controls.removed` for individual control edits, `originalEvents` and `events`
for record counts and `controls.complete` for whether the final pass finished.
The same checks apply with `--timeline` and parallel seed searches.

## Search generated layouts

When a game moves its objectives with the host seed, one fixed input
sequence may miss a reachable pickup. Give `cw explore` a `seeds` array
in place of `seed`. The planner searches for a route independently on
each seed, sharing the build and giving each search the full budget.

```sh
ninja -C build/native arena_game
./cw explore tests/explore/pickups.json --jobs 2 --out out/pickups
./cw replay out/pickups/seed-3/replay
```

Arena Game places the first coin using the host seed. Its
`nearest_coin_sq` field measures squared horizontal distance to the nearest
active coin and returns -1 when none is present. Distance guides the
choice of movement inputs. The goal requires an actual score increase.

Use 1 to 256 distinct unsigned 32-bit seeds. The game must use the seed
for its generator. Set `--jobs` from 1 to 32 (default 1). On Linux, add
`--timeline` to reuse checkpoints within each seed or `--dev` to use a
gameplay module. Each worker owns its simulation and coverage history.

Read `results` in the top-level `report.json` in seed order. Each entry
links to its own report under `seed-N/`. A seed can be `reached`, `missed`,
`violation` or `recoveryFailed`. A missed target means no solution was found
within the tested actions, depth and budget. It does not prove an impossible
layout. The command returns `SEED_SEARCH_FAILED` if any seed falls short.
Inspect `firstFailure` and replay the recording inside that seed's directory.
A recovery failure can coexist with a successful route, so check the
per-seed report for the stalled prefixes.

### Find the stage where a search stalls

Use `seeds` with an ordered goal to see how often each stage succeeds.
This Arena example searches for two pickups across eight seeded layouts.
Run it from a Linux source checkout with the native build configured.

```sh
ninja -C build/native arena_game
./cw explore tests/explore/two-pickups.json --timeline --workers 4 --out out/two-pickups
./cw inspect out/two-pickups/seed-6/partial 35
```

Expect `SEED_SEARCH_FAILED` with this search budget. All eight searches
find the first pickup. Six find the second. The report records a median
completion frame of 81.5 for the first stage and 131 for the second.
The saved observation for seed 6 shows a score of 1 at frame 35. Run
`stageProgress.stages[1].firstMiss.inspect` as arguments to `cw` to see
that observation. The best observation may precede the last attempted
action.

Each seed contributes a single confirmed route. `stageProgress.eligible`
counts reached and missed seeds. The report excludes violations and
failed required recoveries from the stage counts and still reports those
failures in the overall verdict. In `report.json`, each eligible seed's
`milestones` lists completion frames in order.

- `entered` counts seeds that completed every earlier stage.
  `retention` is the fraction that completed this one, or null when none
  entered. `medianFrame` uses only completions and counts from replay start.
- A seed drops out at its first missed stage. `bottleneck` identifies the
  stage with the most misses, preferring earlier stages on ties. It is
  absent if no eligible seed missed.
- `conditions[].unmet` counts failed predicates at the best saved
  observation. One seed can miss several predicates. `hold` counts seeds
  that met every predicate but still needed consecutive frames.
  `unobserved` counts misses without a saved observation. When available,
  `firstMiss.inspect` opens the first recorded miss in seed order.

These counts measure what the current action set and search budget found.
For a completion rate with fixed inputs, use [a balance study](#compare-difficulty-across-seeds).

## Compare search results across builds

Keep the first search directory. After rebuilding, run the same search
with the original report as the baseline.

```sh
./cw explore tests/explore/pickups.json --jobs 2 --out out/before
# Rebuild the game here.
./cw explore tests/explore/pickups.json --against out/before/report.json --out out/after
```

Look at `comparison.lost` and `comparison.gained` first. A win on one
seed can hide a regression on another in the total. Each entry in
`comparison.changes` identifies a seed whose status or selected frame
changed, whose selected inputs changed or whose closest observation changed. For example, if
seed 3 used to win, compare `out/before/seed-3/replay` with the recording
named in the new seed report. A missed goal means the search did not
find a route within budget. It cannot prove the level is impossible.

Keep the same plan, seed order and input reduction options. Worker counts
can differ. The baseline may include failed seeds. The tool checks seed
reports and verifies saved wins and near misses before running the new
search. Timing and input changes are informational. A current miss,
violation or required recovery failure still fails the command.

This works without `generation`. When comparing generated layouts, a
changed search strategy still permits the layout comparison below.
The route comparison is omitted when the plans differ.

### Replay baseline inputs during a search

A new search can hide a broken control. If a level accepts both a gamepad
button and Space, the planner might still win with Space after the gamepad
binding disappears. To check the old route alongside the new search, use
the same seeded plan and a trusted local baseline.

```sh
./cw explore tests/explore/pickups.json --jobs 2 --out out/original
# Change the game, then run both checks on the new build.
./cw explore tests/explore/pickups.json --jobs 2 --against out/original/report.json --replay-baseline --out out/candidate
```

Each worker reruns the selected input from the old win or near miss on
the current build through the old recording's last frame. The current
plan supplies the executable, environment, startup commands and guards.
The extra run counts toward `runs` and `ticks` and consumes no search
attempts. The baseline must match the plan even for layout studies.

Inspect `comparison.replays` in the result.

- `checked` counts replayed seeds. `skipped` lists seeds without a selected
  win or near miss, including violations and failed recovery checks.
- `diverged` lists seeds with a changed trace. For the first differing
  frame and field values, read `results[].baselineReplay.comparison` in
  the saved report. A trace change alone does not fail the check.
- `lost` lists earlier winners that missed the goal or violated a guard.
  A goal can complete earlier and still pass. Guards apply throughout
  the original recording. An earlier near miss can change without
  counting as a lost win.

A lost win returns `BASELINE_ROUTE_LOST` even when the fresh search wins
on every seed. Follow `next.argv` to inspect `firstLoss` in the saved
`seed-N/baseline` recording. The recording stores the current run and
guards. The search report evaluates the goal and ordered milestones.
The usual checks on new search results and generated layouts still apply.

Run `node tests/search-progress.mjs` to reproduce the controller example
and the numeric comparison below. It builds a temporary standalone game.

### Find a delayed or missing stage

When comparing a `goal.sequence`, inspect `comparison.changes[].stageChanges`.
The comparison checks the recorded observations for each completed stage.
It can detect a delayed pickup even when the player catches up before the
finish and both winning routes have identical inputs. For example, both
routes finish on frame 6 and only the first stop changes.

```json
{"stageChanges": [{"stage": 1, "previousFrame": 2, "frame": 4}]}
```

Stages start at 1. A null frame means that the selected recording did
not complete that stage. The comparison leaves unchanged stages out.

With `--replay-baseline`, `results[].baselineReplay.stageChanges` compares
the old inputs on both builds. If the replay misses a stage, `firstMissing`
shows the frame where the old build finished that stage. Read `activeStage`
to see which step the player was actually attempting then. Inspect
`unmet`, `streak` and `remainingFrames` for failed conditions or an
interrupted hold. A `reach` step also reports its path distance.

For a lost route, `--diagnose` and `next.argv` select that frame unless
a guard failed. A guard failure takes priority. The first frame where
the two traces differed remains available in `baselineReplay.comparison`.

#### Fail a replay that catches up too late

An agent may still reach the exit at the usual time after a slower
pickup or jump. To enforce the timing of intermediate steps, add
`--max-stage-delay N` to a seeded `--against` comparison with
`--replay-baseline` and an ordered goal. Use zero for exact deadlines.
Reaching a step early is always allowed.

```sh
./cw explore tests/explore/two-pickups.json --timeline --workers 4 --out out/before
# After rebuilding the game, keep the original plan and recordings.
./cw explore tests/explore/two-pickups.json --timeline --workers 4 --out out/after \
  --against out/before/report.json --replay-baseline --max-stage-delay 1 --diagnose
```

The [Arena example](#find-the-stage-where-a-search-stalls) intentionally
misses two seeds. On an unchanged build both commands return
`SEED_SEARCH_FAILED`. The second result checks the six winning routes
and reports an empty `comparison.replays.timing.delayed` list.

The limit is measured in frames from the original completion of each
stage, using the original inputs. Each seed must still finish by the
end of its old recording. A lost win or guard failure on a previous
winner takes priority as `BASELINE_ROUTE_LOST`. At least one previous
win is required.

Read `comparison.replays.timing.stages` to distinguish a slower segment
from time lost earlier. Each retained win counts once per stage. The
`early`, `onTime` and `late` counts compare the completion frame with
the original. Only `overBudget` counts delays above the limit. The
`faster`, `unchanged` and `slower` counts compare durations since the
previous stage, starting at frame zero. When a segment slowed down,
`worstSlowdown` names the seed and extra frames, breaking ties in plan
order.

Use `--max-segment-delay N` to limit the extra frames spent between
successive objectives. It accepts the same plans and inputs as
`--max-stage-delay`. Use either limit alone or combine them.

```sh
./cw explore tests/explore/two-pickups.json --timeline --workers 4 --out out/segments \
  --against out/before/report.json --replay-baseline --max-segment-delay 1 --diagnose
```

For example, suppose the first pickup moves from frame 4 to frame 2
while the second stays at frame 6. The second segment grew from two
frames to four. Both absolute deadlines passed. A one-frame segment
allowance fails on the second pickup and `next.argv` inspects frame 5.
Look for `segmentOverBudget` per stage. A segment violation records
`kind: "segment"`, the current segment's `start`, its `previousDuration`
and the extra frames in `delay`. The first segment starts at frame zero.
If both limits expire on the same frame, the absolute deadline takes
priority in the diagnosis. Both counters remain available.

For a retained win, an excessive delay returns `BASELINE_STAGE_DELAYED`.
Read `comparison.replays.timing.firstDelay` for the first affected seed
in plan order. Follow `next.argv` to inspect the last allowed frame.
For example, if stage 1 moves from frame 2 to 4 with a one-frame budget,
the command inspects frame 3. The report gives the actual completion
frame, the two-frame delay and the conditions at frame 3. A later
finish on frame 6 in both builds still exposes this delay. Run
`node tests/search-progress.mjs` to reproduce it.

### Compare two missed goals

Two searches can end on the same frame with the same controls and still
reach different scores. Inspect `comparison.changes[].progress` when
both statuses are `missed`. For example, a counter that advances by one
instead of two per frame falls farther short of a target of 12 on frame 5.

```json
{
  "seed": 7,
  "before": "missed",
  "after": "missed",
  "previousFrame": 5,
  "frame": 5,
  "inputChanged": false,
  "verifyPrevious": ["verify", "/work/out/before/seed-7/nearest"],
  "progress": {
    "direction": "farther",
    "previous": {"field": "game.ticks", "value": 10, "target": 12, "distance": 2},
    "current": {"field": "game.ticks", "value": 5, "target": 12, "distance": 7}
  }
}
```

For numeric goals, compare absolute distances. For sequences, inspect
`milestones`, `streak` and the next stage's `progress`. The planner ranks
completed stages first, then consecutive frames, navigation distance,
field gaps and matched conditions. The earlier-frame tiebreaker does
not affect the progress ranking.

- `closer` and `farther` indicate a change in rank.
- `changed` indicates different observations with no preferred rank.
- `observed` and `unobserved` indicate that only one search saved a
  closest point. The missing side is `null`.

If `inputChanged` is true, the planner selected different inputs.
For a trusted local baseline, pass the `verifyPrevious` arguments to
`cw` to rebuild and compare the earlier inputs against the new game.
A `DIVERGED` response gives the first differing frame. This option is
available when the previous search saved a winning or near-miss recording. A ranking describes the selected attempts within budget.
It cannot establish the difficulty of every possible route.

## Validate generated state across builds

A successful route on every seed can hide a generator that always produces
the same map. To measure the layout separately from the route, include
`generation` in a seeded search. The Arena Game plan above uses

```json
{
  "generation": {"fields": ["coins.xz"], "frame": 1, "minDistinct": 2}
}
```

The planner runs two independent simulations per seed up to `frame`
(between 1 and `start`, inclusive), without any planned movement. It compares
the selected numeric fields or arrays at that frame exactly. Pick positions,
tile data or a digest of generated game state. A seed number or clock alone
cannot establish that the layout varies. The threshold applies only to the
selected fields. For example, Arena Game deliberately gives seeds 0 and 1
the same starting coins, so those two seeds alone fail this threshold.

To enter a game through its menus, supply `setup` as an array of replay
events strictly before `start`. Every route begins with those events.
The reducer preserves them. Generation recordings include setup events up
to the observation frame. Choose a frame after the level loads. A single
scalar goal can still match during setup. Use an ordered goal if the checks
should start only after setup.

To catch a change to an existing world after a rebuild, keep the original
search directory and run

```sh
./cw explore tests/explore/pickups.json --jobs 2 \
  --against out/pickups/report.json --out out/rebuilt
./cw replay out/rebuilt/seed-3/layout
```

Use the same app, ordered seeds, generation settings, setup through the
observation frame, environment and commands. The engine checks both saved
recordings against their hashes. A layout change, a mismatch on repeat or
too few distinct layouts returns `GENERATION_FAILED`, even when every seed
reaches the gameplay goal. The summary lists duplicate groups, unstable
seeds and changed seeds. Inspect `results[].layout` in the report for field
names and compare `layout/trace.jsonl` with `layout-repeat/trace.jsonl` in
the seed directory. The two extra simulations count toward runs and ticks
and leave the route search budget intact.

### Validate generated positions

Two layouts can be different and still put a pickup inside a crate.
Check the positions directly with `generation.placements`. The Arena Game
study waits for three spawns, then tests the coins at frame 181.

```sh
ninja -C build/native arena_game
./cw explore tests/explore/placements.json --jobs 4 --out out/spawns
./cw inspect out/spawns/seed-30/layout 181
```

Each rule reads a flat array of consecutive points in the game's axis
order. List the position field and any obstacle fields in
`generation.fields`. The following rule checks X and Z coordinates.

```json
{
  "field": "coins.xz", "dimensions": 2, "inactive": [99, 99],
  "minCount": 3, "maxCount": 3,
  "min": [-8, -8], "max": [8, 8], "minSpacing": 1.8,
  "clearance": [
    {"field": "crates.xz", "minDistance": 1},
    {"point": [0, 0], "minDistance": 1}
  ]
}
```

Choose 2 or 3 dimensions. An optional `inactive` vector skips matching
slots in the primary array. Each clearance field supplies active points
in the same dimensions. Bounds and counts are inclusive. Distances use
Euclidean units between centers, so include object radii in the minimum.
A distance exactly at the minimum passes. These checks describe the
sampled positions. They cannot establish that a route exists.

For seeded exploration the rules run on both layout recordings at
`generation.frame`. Inspect `generation.invalid` for affected seeds and
`generation.firstInvalid` for the first failure in seed order. The command
returns `GENERATION_FAILED` even if every gameplay objective succeeds.
Run the returned `next.argv` to diagnose the saved failure offline.
A search miss alone leaves layout validity undecided beyond these checks.

For a replay plan or `cw check` rule file, place the rules in a top-level
`placements` array. Add `"frame": 181` to each rule and optionally
`through` for an inclusive range. Failures use `op: "placement"` and
report the count, axis bound or distance that failed. Slot and axis
indices start at zero and preserve gaps from inactive entries.

### Check routes to generated targets

A pickup can clear every crate and still sit behind a wall. Add `route`
to a placement rule to check whether each active target shares a path
with the start. The check visits the grid once per rule per sampled frame.

Try the [Tiles2D room](repo:tests/playtests/door-route.json). The upper
door closes at frame 302. The navigation grid updates one tick later.
The shortest path from the stationary hero to the east patrol post grows
from 30 to 38 steps. The lower doorway still connects the two chambers.

```sh
./cw test tests/playtests/door-route.json --out out/door-route
jq '{placements} | .placements[0].route.maxSteps = 30' tests/playtests/door-route.json > out/short-route.json
./cw check out/door-route out/short-route.json
```

The first command passes. The last command deliberately fails on frame
303 with `reason: "routeLength"`, slot 1 and an actual distance of 38.
The saved grid contains 368 cells reachable from the start. Use
`./cw inspect out/door-route 303` to inspect the recorded positions and map.

```json
{
  "field": "nav.posts", "dimensions": 2, "frame": 3, "through": 310,
  "route": {
    "origin": [0, 0], "size": [30, 17], "cellSize": 16,
    "start": "room.pos", "grid": "nav.blocked", "maxSteps": 38
  }
}
```

- `origin` is the minimum corner of cell zero. `size` gives the positive
  integer cell count per axis, up to 1,048,576 cells total. Divide each
  coordinate relative to the origin by `cellSize` and round down. The
  upper edge lies outside the grid.
- `start` accepts a position or a field holding one position. `grid` names
  a flat field with one value per cell, 0 for open and 1 for blocked.
  The first axis changes fastest. Use four neighbors in 2D and six in 3D.
  Each move costs one step. Omit `maxSteps` to check connectivity alone.
- Supply `grid`, `obstacles` or both. Each obstacle entry names a packed
  position `field` and positive `halfExtents` per axis. Its optional
  `inactive` vector skips unused slots. A cell whose interior intersects
  any of these axis-aligned boxes is blocked. Include the player's
  clearance in the extents. For a seeded study, list all observed fields
  in `generation.fields`.
- Failures distinguish `startOutside`, `startBlocked`, `targetOutside`,
  `targetBlocked`, `disconnected` and `routeLength`. For a disconnected
  target, `closestCell` minimizes the remaining Manhattan distance
  (`gap`) among reachable cells. `stepsToClosest` counts steps from the
  start to that cell.

The [Arena Game study](repo:tests/explore/arena-routes.json) uses the
recorded crate centers and expands their half-width of 0.5 by the player
radius of 0.4. Run `ninja -C build/native arena_game`, then
`./cw explore tests/explore/arena-routes.json --jobs 4`. All seven seeds
pass with 160 steps. Reducing the budget to 140 flags slot 2 on seed 30
with a shortest path of 150 steps.

This measures connectivity in the specified grid at one instant. Real
movement can involve diagonal paths, jumps, keys or movable crates.
[Search for a playable route](#guide-search-around-a-closed-door) to
verify that the game's controls can actually reach the target.

## Guide search around a closed door

The `tiles2d` sample closes its upper doorway at room tick 300. Let the
agent try to cross the wall after it closes. In a configured checkout, run

```sh
ninja -C build/native tiles2d
./cw explore tests/explore/door.json --out out/door
./cw replay out/door/replay
```

The goal checks `room.east`. The optional setting
`"navigation": {"distance": "nav.post_distance"}` helps the agent choose which
inputs to extend. The sample finds a path through the current navigation grid
to the east patrol post and publishes its length. It reports -1 if the room
is inactive or the path is missing or partial. In your game, expose a finite
scalar distance to a destination useful for the current objective.

The search ranks completed stages and consecutive matching frames first.
It then prefers smaller nonnegative distances at the end of an action,
followed by new coverage, reward score, a smaller numeric goal gap and
shorter routes. Negative navigation distances
rank behind available paths but stay eligible in case a later input opens
a passage. Inspect `attempts[].distance` in `report.json`. Only the goal
can establish success. To compare, remove `navigation` from a copy of the
plan and run with the same budget and a fresh output directory.

### Find a path using scene nodes

With a `NavigationRegion2D` or `NavigationRegion3D`, name a body and a destination
directly in the plan. No game-specific distance field is needed. The sample
[watch.json](repo:tests/explore/watch.json) starts after the upper doorway
closes and discovers the controls on its own.

```sh
ninja -C build/native tiles2d
./cw explore tests/explore/watch.json --timeline --out out/watch
./cw replay out/watch/replay
```

Use `--timeline` on Linux or omit it for fresh processes. The example
reaches the east room on frame 507. Removing `navigation` leaves the
same 100 attempts without a crossing. The goal still checks `room.east`.
The point in the east room tells the planner which routes to try next.

```json
{
  "navigation": {
    "distance": {
      "region": "Room/Map/Nav",
      "body": "Room/Hero",
      "target": [440, 40]
    }
  }
}
```

Use map-local pixel coordinates for a fixed 2D destination. For a 3D
navigation mesh, use world coordinates. For example, the `nav_links`
scene has a jump you can test with this command in the debug channel.

```text
nav_watch 0 Level/Nav Level/Agents/Agent 8 1.2 -8
```

In a plan, set `region` to `"Level/Nav"`, `body` to
`"Level/Agents/Agent"` and `target` to `[8, 1.2, -8]`. On frame 15
the route measures about 12.45 world units. Launching with
`NAV_LINKS_OFF=1` disconnects the destination and returns −1.

To follow a moving node, set `target` to a path such as `"Room/Scout0"`. Use the same
object for a stage's `distance` to switch destinations during a sequence.
Each path is relative to the tree root or absolute. Use up to four
distinct destinations. Identical requests share a slot.

The CLI saves the [navigation watch commands](debug-channel.md#watch-a-navigation-path)
and resolved fields in the report. It schedules the watches on frame 2.
Until the region and both endpoints are available the field reads −1.
The distance follows the walkable route and can change as the map changes.
A character's speed, collision shape or inability to fit through a gap
can still prevent the route from working. Verify success with game state
and replay the inputs.

### Verify arrival at a destination

Use `reach` when arrival itself is the goal. This example requires the
hero to stay within 50 pixels of the east post for three consecutive frames.

```json
{
  "goal": {
    "reach": {
      "region": "Room/Map/Nav",
      "body": "Room/Hero",
      "target": [440, 40],
      "within": 50
    },
    "frames": 3
  }
}
```

The search measures the remaining walkable path. It rejects missing or
blocked routes even if the character stands just across a wall. The
replay checks both bounds, zero and `within`, on every required frame.
The default hold is one frame. Add `all` alongside `reach` to require
game events such as a pickup during those same frames. Each `reach`
supplies its own distance for ranking routes.

Use one such object per stop in `goal.sequence`. The
[patrol example](repo:tests/explore/reach.json) discovers the controls,
visits the east post and returns west after the upper door closes.
On Linux, run the search with three workers and verify the replay.

```sh
./cw explore tests/explore/reach.json --timeline --jobs 3 --out out/patrol
./cw replay out/patrol/replay
```

The sample completes the first hold on frame 675 and the second on
frame 1047. A moving target uses a node path. A 3D point uses three
coordinates and a radius measured in world units.

## Change the destination after each stage

In `tests/explore/round-trip.json`, the player heads east after the upper
door closes and then returns to the west patrol post. Build `tiles2d` as
above and try the route.

```sh
./cw explore tests/explore/round-trip.json --out out/tour
./cw replay out/tour/replay
```

Each member of `goal.sequence` can name a `distance` field. For example,
a game with a key and a locked gate might use the following goal.

```json
{
  "sequence": [
    {"distance":"nav.key", "all":[{"field":"inventory.key","equals":1}]},
    {"distance":"nav.gate", "all":[{"field":"gate.open","equals":1}]}
  ]
}
```

At the end of an action the planner uses the first unfinished stage's
distance. A stage without one falls back to `navigation.distance` if set.
Publish every field throughout the run and use a negative value for an
unavailable path. If a goal tests distance directly, check both bounds
to exclude missing paths. The patrol example requires 0 through 50.

Compare `attempts[].distanceField` and `distance` in the report with
`success.milestones`. On a missed goal with a partial or nearest recording,
pass `next.argv` to the CLI to inspect the saved frame. When reducing a
route, the planner tries removing repeated inputs together before testing
individual deletions. It replays each proposed change to check the outcome
and milestone frames.

## Replay the closest observed value

If a numeric goal using `equals`, `atLeast` or `atMost` falls short,
look for `nearest` in the result. Run `./cw replay out/search/nearest`
for a search saved to `out/search`. The recording ends on the first frame
with the smallest absolute gap, even if the value changed again before
the action ended. The search verifies that observation in a fresh replay.

Only frames from `start` onward on routes without a violation or quit
qualify. A failure recording takes precedence. The command still reports
`GOAL_NOT_REACHED`. The gap describes the observed field alone and cannot
establish whether other routes could reach the target.

### Diagnose a search in one command

```sh
./cw explore tests/explore/short-jump.json --diagnose --minimize --by-control --trials 8
```

This search exits with `GOAL_NOT_REACHED`. Read `review.goal` for the
unfinished stage and its remaining frames. For a numeric target the same
field gives the condition, observed value, target and gap. The replay
confirms the observed progress even when the goal is unmet.

`review.diagnosis` explains the saved observation or guard violation.
`review.route` shows input and decisions at the selected frame.
Pass `review.replay` directly as arguments to `cw` to repeat the check.
A trace can show where an input went. An unmet goal alone cannot prove
why the game missed it.

The review follows the command's failure order. It checks generated
layouts and lost baseline routes before the first failing seed in plan
order. For required recovery failures, inspect the reproduced
[stalled route](#search-for-a-way-out-of-a-stall) in `review.stall`.
If no recording represents the issue, look for a generation summary in
`review.evidence` or an `unobserved` result with the search report. A review error leaves the original failure intact.

`--minimize` tries to remove whole input events from a near miss.
Add `--by-control` to remove individual controls too. Setup events stay
fixed. Set `--trials` with `--minimize` to give each reduction its own
limit of 1 to 128 trials. Otherwise it uses the search budget.
A false `complete` on the reduced result means the limit stopped the
reduction before it finished testing removals.

### Simplify a near miss

Run this deliberately short search in a fresh directory. The second
stage needs 60 consecutive frames after the jump. The search stops at
frame 139 and returns `GOAL_NOT_REACHED` with exit status 1.

```sh
./cw explore tests/explore/short-jump.json --by-control --out out/short
./cw inspect out/short/partial 139
./cw replay out/short/partial
```

The simplified recording keeps the menu setup and the jump at frame 90.
It drops the right shoulder button and an unnecessary release. The first
stage still finishes at frame 90. The second reaches 49 frames, leaving
11 in `partial.progress.remainingFrames`. Replay checks the observed
progress. A passing replay here confirms the miss.

With `--by-control`, a numeric miss must preserve the first closest frame
and its recorded state. An ordered miss also preserves completed milestones,
the current streak and navigation progress. A smaller input that reaches
the goal, violates a guard or quits cannot replace a miss. Without either
reduction option both kinds of miss keep their original input up to the saved frame.

## Search for an ordered sequence

A jump counter can increase even if the player never lands. Ask for a
takeoff followed by eight consecutive frames on the floor. From a source
checkout with the native build configured, run the example in a new directory.

```sh
ninja -C build/native platformer3d
./cw explore tests/explore/landing.json --out out/landing
./cw replay out/landing/replay
```

The plan uses this goal.

```json
{
  "goal": {
    "sequence": [
      {"all": [{"field":"player.jumps","equals":1}, {"field":"player.floor","equals":0}]},
      {"frames":8, "all": [{"field":"player.floor","equals":1}, {"field":"player.jumps","atMost":1}]}
    ]
  }
}
```

The first stage starts watching at `start` (default 1). All conditions
in a stage must hold together on every frame of its run. A miss resets
only that stage’s streak. A completed stage stays complete and the next
one starts watching on the following frame. Omit `frames` for a single
frame. Each condition takes one numeric `equals`, `differs`, `atLeast` or
`atMost`, or compares two live fields with `equalsField`. For a single observation you can also put a condition directly
in `goal`. That form checks from frame 1, including the wait before input.

The planner prefers routes with more completed stages, then a longer
current streak, before comparing coverage and rewards. See `attempts`
in `report.json` for partial progress. The example returns
`success.milestones` of `[90,121]`. The reduced replay checks both
takeoff conditions at frame 90 and both landing conditions on every
frame from 114 through 121. Reduction preserves the first completion
frame of each stage. Saved escape recordings from recovery searches
include the same range checks. Limits and progress deadlines still
apply throughout the search.

If the search runs out of routes or budget, `GOAL_NOT_REACHED` can include
a `partial` recording. Try the landing plan with `budget` set to 5 and
the second stage extended to 50 frames. The search reaches 26 grounded
frames by frame 139. Inspect `partial.next` for the remaining requirement
and run `./cw replay out/landing/partial` to reproduce the progress.
The search still fails. A violation, no evidence of progress or only
terminal routes may leave no partial recording.

### Track a moving target

Use `equalsField` when the target can move during the search. For example,
the [camera tracking plan](repo:tests/explore/camera-track.json) moves
the player at least 1.5 metres to the right. The camera must then follow
within 10 centimetres for six consecutive frames while the player stays
grounded inside the landing zone.

```sh
ninja -C build/native platformer3d
./cw explore tests/explore/camera-track.json --workers 3 --minimize --out out/follow
./cw replay out/follow/replay
```

The second stage includes this condition.

```json
{"field":"cam.pos[0]","equalsField":"player.pos[0]","tolerance":0.1}
```

Choose two distinct numeric fields with the same units. The planner samples
both on every frame. Omit `tolerance` for exact equality or set it to the
maximum allowed absolute error. Search ranks a miss by how far the error
exceeds that tolerance. On an ordered miss, inspect `expectedField`,
`expected`, `actual` and `gap` in `partial.progress.unmet`. A single
condition reports `nearest.targetField`, `target`, `value` and `distance`.
The saved miss checks both values at the closest frame. A winning replay
checks the relation over the entire hold, even after input minimization.

### Guide a search with a numeric target

A stage can guide the next input even when no route has completed it yet.
For example, run the platformer with enough budget to try both actions
and extend just one of them.

```sh
./cw explore tests/explore/two-jumps.json --out out/two-jumps
./cw replay out/two-jumps/replay
```

The stage requires two to three jumps. Waiting leaves the counter at zero
and jumping raises it to one. The gaps are two and one respectively, so
the planner extends the jump route first. It finds the second jump on
attempt four, at frame 140.

Inspect `attempts[].goalGap` in `report.json`. The gap measures the
distance from the field at the **end of the action** to the next stage's
allowed range. Inside the range the gap is zero, even when the player
needs to hold that value for more frames. The planner uses this value to
break ties after stage count, streak, navigation, coverage and rewards,
before comparing route lengths. A better value earlier in the action
can still be saved for replay if the search misses.

This applies to `equals`, `equalsField`, `atLeast` and `atMost` conditions on a single
field in a sequence stage. The report omits the gap for completed
sequences, conflicting bounds, `differs` or mixed fields.

### Compare several goal fields

To check two jumps **and** a landing, run the following example.

```sh
./cw explore tests/explore/land-twice.json --out out/land-twice
./cw replay out/land-twice/replay
```

The first two attempts end on the ground. Waiting leaves both jumps
outstanding. Jumping once leaves one. The report shows the gaps at those
action boundaries in `attempts[].goalGaps`.

```json
[
  {"player.jumps": 2, "player.floor": 0},
  {"player.jumps": 1, "player.floor": 0}
]
```

The planner extends the second route and reaches the second landing at
frame 164. Shorten both actions to 15 frames and the jump ends in midair.
Its gaps become 1 and 1. Neither route is better on both fields.

When stages, streak, navigation, coverage and rewards tie, the planner
starts with the shortest route in input order. Another route takes its
place if it reduces at least one gap without increasing any other gap.
This is called Pareto dominance. Other routes remain available for later
attempts. The same comparison helps select a replay on a missed stage
before comparing the number of matching conditions and the frame.

The planner reports one gap per field for a mixed stage with at least
one `atLeast`, `atMost` or `equalsField` condition. Each range retains its own units. For
a field tested only by `equals`, a match gives zero and a miss gives one.
This lets an agent use a state ID without treating adjacent IDs as
similar states. Stages with conflicting bounds, `differs` or only literal equality
checks skip this comparison. Supply a navigation field or rewards to
guide those stages.

### Inspect a missed stage

`partial.progress` describes the next stage at the saved frame. In the
landing example both conditions hold, but the player needs another 24
consecutive frames on the ground.

```json
{"matched":2,"unmet":[],"remainingFrames":24}
```

Each unmet condition includes its field, operator, actual value and
expected value. For `equals`, `atLeast` and `atMost`, `gap` gives the
absolute difference in the field's units. A failed `differs` test has no
numeric gap. A stage starts counting on the frame after its predecessor
completes, even if its conditions already hold on that frame.

The search compares every frame from the start of gameplay, including
frames between actions. It prefers more completed stages, then a longer
unbroken streak. For equal progress it uses the smallest nonnegative
stage distance (falling back to `navigation.distance` when the stage
omits a field), then more matching conditions. For a numeric target or range on one
field it also compares the gap. The earliest frame wins a tie.
`distanceField` and `distance` name the navigation measurement when
configured. A negative value means that the path was unavailable.

The replay checks completed stages and any streak. Without a streak it
asserts the observed fields of the next stage. It also checks the
navigation distance when available. A fresh run must reproduce the
selected frame and its state. For a missed seed with a recording, use
`next.argv` to inspect that seed's frame. A missed sequence also reports
`firstFailure.progress`. These observations describe what happened on
the best sampled route. They cannot prove the objective is impossible.

## Check a game economy

Run `./cw test tests/playtests/score.json` to check 1,800 ticks of the 3D
platformer. Every coin must add 10 points and every gem must add 50.
The replay finishes with 20 coins, 3 gems and 350 points. A duplicate
award fails on the first bad frame, even if the score later recovers.

Use `flows` on a limit to check where a balance change came from.
For example, a game awards 10 gold per quest and records cumulative gold
spent in the shop.

```json
{
  "limits": [
    {"field": "gold", "min": 0, "flows": {"quests.completed": 10, "shop.spent": -1}}
  ]
}
```

The first frame establishes the balance and counter values. After that,
each change in a counter contributes its change times its signed rate.
If one quest finishes and the player spends seven gold on the same frame,
the balance must rise by three. Record all sources and sinks, including
refunds or resets. Use safe integers for balances, counters, nonzero rates
and their arithmetic. For fractional prices, count the smallest currency unit.

The planner adds the counter fields to the trace automatically.
A `balance` failure reports the previous balance, expected and observed
totals and each changed counter's contribution. The same limits work in
search plans, saved replays and the variant plans used by `cw balance`.

## Detect repeated rewards

A payout can be correct on every frame and still let a player earn gold
by reopening the same chest. In a replay, exploration or balance variant
plan, name the state the player returns to and the balance to watch.

```json
{
  "rewardLoops": [{
    "field": "gold",
    "returnTo": {"room": 4, "chest.open": 0, "quest.stage": 2},
    "minGain": 5,
    "cycles": 2
  }]
}
```

All fields in `returnTo` must match their exact numeric values together.
By default (`"mode": "return"`), the player must leave that state for at least one frame and return.
The first trip uses the last balance before leaving. Subsequent trips use
the higher of that balance and the previous return balance. Waiting for
interest and spending then refunding the same gold cannot build a streak.
A return below `minGain` resets it. Use safe integers for balances and a
positive integer for `minGain`. Set `cycles` from 2 to 256. Optional `from`
starts observation on a replay frame. Search starts no earlier than `start`.

If you do not know which room to watch, supply `returnFields`. This rule
checks each combination of room and quest stage while the chest is closed.

```json
{
  "rewardLoops": [{
    "field": "gold",
    "returnTo": {"chest.open": 0},
    "returnFields": ["room", "quest.stage"],
    "minGain": 5,
    "cycles": 2
  }]
}
```

You can omit `returnTo` to watch every combination. Each exact numeric
combination keeps its own balance and streak across visits. A matching
failure reports the concrete values in `failure.returnTo`. Use distinct
field names across selectors and exclude the balance itself.
Use discrete fields such as room IDs and inventory counts. Each rule
tracks up to 4,096 distinct combinations per branch. Exceeding this
limit stops the check with an error so earlier trips cannot be lost.

A `rewardLoop` failure includes the departure and return frames, balance
and net gain of every trip in `trips`. Use `sweep: true` to keep searching
after the first goal. Reproduce a deliberately broad rule with

```sh
ninja -C build/native platformer3d
./cw explore tests/explore/reward-loop.json --out out/rewards
./cw diagnose out/rewards/failure --offline
```

The search is expected to fail. The player earns 10 and 50 points on two
trips off the floor before checkpoint one. Both pickups are legitimate.
Add `"gems": 0` to `returnTo` in a **copy** of the saved failure plan and
run it with `./cw test`. The second landing no longer counts because the
player has collected a finite gem. Include relevant inventory, world and
quest fields before treating a repeated reward as an exploit. A finite
trace alone cannot prove the player can repeat it indefinitely.

### Distinguish return trips from forward progress

Two profitable landings can occur on different platforms. To group nearby
positions, set `returnBuckets` to a map of field names and positive widths.
Here the player must return to the same eight-unit stretch of the course
with the same floor flag and checkpoint.

```json
{
  "rewardLoops": [{
    "field": "score",
    "returnFields": ["player.floor", "checkpoint"],
    "returnBuckets": {"player.pos[2]": 8},
    "minGain": 10, "cycles": 2, "from": 40
  }]
}
```

Each index is `floor(value / width)`. Index −2 covers positions from −16
inclusive to −8 exclusive. A tiny movement across a boundary changes
the index. Choose widths that fit the game and add another coordinate
for a two-dimensional grid. Each combination has its own streak. The
4,096-state limit applies to the combined key. You can use buckets alone
or with `returnTo` and `returnFields`. A failure reports widths and indices
in `failure.returnBuckets` and the observed values in each trip's
`departure` and `arrival`.

The [platformer replay](repo:tests/playtests/reward-discovery.json)
records the position and deliberately fails the broad rule on frame 254.
After that expected failure, compare two widths on the saved recording.

```sh
./cw test tests/playtests/reward-discovery.json --out out/landings
./cw check out/landings tests/playtests/reward-zones.json
jq '.rewardLoops[0].returnBuckets["player.pos[2]"] = 20' tests/playtests/reward-zones.json > out/wide.json
./cw check out/landings out/wide.json
```

The eight-unit check passes. The second jump goes from about −15.24 to
−18.71, crossing into a new zone. At width 20 both jumps start and end
in index −1, so the last command reproduces the warning. For offline
checks, record the relevant coordinates in advance. A live rule adds
them automatically.

### Exclude earned payments

To count only unexplained gains, set `flows` on a reward loop. This
[example rule](repo:tests/explore/pickup-payments.json) credits 10 points
per coin and 50 per gem. Run it against the recording above.

```sh
./cw check out/rewards/failure tests/explore/pickup-payments.json
```

The paid pickups explain both gains, so the check passes. In a copy of
the rule, set the rates to 9 and 49. Each return now has one unexplained
point and the second return fails the check. The rule compares the net
balance at each visit. A single late payment can settle before the
player returns. Use `limits[].flows` when every frame must balance.

Use cumulative counters and nonzero integer rates. A negative rate
accounts for spending. All amounts and intermediate totals must be safe
integers. With flows, each trip records `accounted` (the total value of
the counters at return) and `net` (the raw balance less that total).
The reported `baseline` adds the current accounted total to the higher
of the previous net payout and departure balance. Subtract it from the
raw `actual` to reproduce `gain`.

### Detect payouts without leaving a state

A held button might collect the same quest reward every frame. Use
`"mode": "stay"` to check for multiple payments during one visit. Match
the active quest with `returnTo` and track the vendor with `returnFields`.
Add `returnBuckets` if the player must also stay in the same area.

The first matching frame establishes the balance. Each subsequent frame
counts once if its balance after subtracting `flows` beats the visit's
previous highest adjusted balance by at least `minGain`. Waiting keeps the
streak alive. Small payments do not accumulate into a single payout, and
spending then recovering the same money cannot count twice. A changed
state, a new bucket or a missing frame starts a fresh visit.

In either mode, optional `within` sets a positive integer limit on the
distance in replay frames between the first and last qualifying payouts.
The boundary counts. Older payouts drop out of the window.

Try this [three-payment check](repo:tests/playtests/reward-stay.json)
on a recorded run. The first check should fail. Run the last two commands
to account for the pickups and check the same recording again.

```sh
mkdir -p out
jq 'del(.rewardLoops) | .fields += ["score","coins","checkpoint","player.floor"]' tests/playtests/reward-discovery.json > out/stay-run.json
./cw test out/stay-run.json --out out/pickup-run
./cw check out/pickup-run tests/playtests/reward-stay.json
jq '.rewardLoops[0].flows = {"coins":10,"gems":50}' tests/playtests/reward-stay.json > out/paid.json
./cw check out/pickup-run out/paid.json
```

The player stays grounded in one zone and earns ten points on frames
83, 101 and 120. The three payouts span exactly 37 frames. Crediting the
coins clears the finding. To test a one-point surplus, set the coin rate
to 9 and `minGain` to 1. Each entry in `failure.trips` now shows a gain of 1.

## Check a recording against new rules

Use `cw check RUN RULES.json` to test a hypothesis without launching the
game. This example deliberately trips the broad score rule on frame 254.
Continue with the second command after the expected `ASSERTION_FAILED`.

```sh
./cw test tests/playtests/reward-discovery.json --out out/pickups
./cw check out/pickups tests/playtests/reward-inventory.json
```

The second check passes because the player has a gem after landing.
Only the new rules contribute to this verdict. The original failure and
recording stay intact. The rules file accepts one or more checks in
`assertions`, `limits`, `progress`, `temporal`, `placements` and `rewardLoops` using the replay plan
syntax. It cannot supply inputs or change the length of the run.

The command verifies the recording hashes and reads the full state trace.
`trace` identifies the trace by SHA-256. `observation` shows the first
failure frame or the final frame on success. On failure, `next.argv`
opens the frame with `cw inspect`. A `MISSING_FIELD` result lists fields
to include in a new recording under `missing`. To make a check permanent,
add it to the source plan and rerun `cw test`.

### Check gameplay over time

A replay plan or a separate `cw check` file can contain a `temporal` array.
Try these rules with the recording from `./cw test tests/playtests/jump.json`.

```json
{
  "temporal": [
    {"op":"response","when":{"field":"level.ticks","equals":127},"then":{"field":"player.jumps","equals":1},"within":1},
    {"op":"sequence","steps":[{"field":"player.jumps","equals":0},{"field":"player.jumps","equals":1}],"by":168},
    {"op":"transitions","field":"player.jumps","allow":[[0,1]]},
    {"op":"dwell","when":{"field":"player.jumps","equals":0},"min":167,"max":167},
    {"op":"cooldown","when":{"field":"player.jumps","equals":1},"spacing":30}
  ]
}
```

Each predicate compares a numeric field using one of `equals`, `atLeast` or
`atMost`. A true predicate on the first observed frame counts as a start.
Use `from` to start a rule later. Times are positive integer replay frames. Plan fields are collected automatically.

- **response** checks for a match on the start frame or through the inclusive
  deadline. A second start leaves the oldest pending deadline in place.
  One match clears all pending starts.
- **sequence** requires every step in order by the specified frame. Gaps are
  fine. Each frame can advance only one step.
- **transitions** allows only the listed changes from one value to another.
  Holding a value always passes. An empty list freezes the initial value.
- **dwell** checks the minimum when the predicate becomes false and fails
  on the first active frame beyond the maximum.
- **cooldown** measures start to start. Holding the predicate true counts once.

A recording can end before a response deadline or during a dwell. Pending
deadlines and unfinished minimum durations then remain unchecked. Use a
sequence to require that an event actually happens before the recording ends.
Failures identify the frame, zero-based rule index and field. A missed
sequence includes the zero-based index of the first missing step.

### Find timing violations during search

Use the same `temporal` rules in a `cw explore` plan. Search begins checking
at `start`, after setup inputs. Each rule accepts an optional `from` frame
that can delay its start further. A sequence's `by` remains an absolute frame.
Use `--validate` to catch impossible sequence deadlines before launching.

```sh
./cw explore tests/explore/jump-response.json --validate
./cw explore tests/explore/jump-response.json --out out/landing
./cw diagnose out/landing/failure --offline
```

The example deliberately allows only two frames to land. The search
returns `LIMIT_VIOLATION` at frame 92. The trigger at 90 and the observed
floor flag identify the failed check. On Linux, add `--timeline --jobs 2`
to the second command with a fresh output directory to try checkpoint
branches. Each branch inherits only the timing history of its own prefix.

The search report's `failure.violation.rule` indexes the search plan.
The saved replay omits sequences with deadlines beyond its final frame.
If the failing rule moves, `failure.recordedRule` gives its replay index.

A goal can be reached before a check finishes. Inspect
`success.pendingTemporal` on the reduced route, or `pendingTemporal` on a
passing replay or offline check. Entries identify unfinished responses,
minimum dwell times, sequences or rules whose start frame lies ahead.
Extend the recording through the reported deadline to check the outcome.
Use `cw check RUN RULES.json --strict` to return `PENDING_TEMPORAL` for
unfinished checks. A response that was never triggered has no pending
deadline. Use a sequence if the trigger itself is required.

## Retest a search result

The following example deliberately forbids any increase in the jump
counter and searches for a jump. The search and final test should fail.
The diagnosis should succeed and show the counter moving from 0 to 1.

```sh
ninja -C build/native platformer3d
./cw explore tests/explore/jump-limit.json --out out/search
./cw diagnose out/search/failure
./cw test out/search/failure/plan.json
```

For a real bug, diagnose the original recording before editing. Then fix
the game and run `cw test` on the same plan. It rebuilds and checks the
rules through the original failure frame. A changed trace is expected
after a fix. Use `cw verify out/search/failure` when you want to locate
the first frame that changed.

Each reduced result has a `recording` directory relative to the search
output. The `failure/` plan preserves the constraints, including a strict
upper bound for an `avoid` threshold. The `replay/` plan also checks the
goal on its original hit frame. Run `./cw replay out/dive/replay` to
compare the successful dive against the original build. Both plans keep
the seed, game settings, commands, resolved paths and concrete inputs.
Standalone projects also get a `suite-plan.json` in each recording. Copy
it into the game's `tests/playtests/` directory under a descriptive name
to keep the regression in `cw verify --all`. This copy resolves the project
from its new location and omits local build and executable paths.

When a game requests Quit during exploration, the attempt records `quit`
with its final frame. The search stops extending that route and keeps
testing siblings. A fixed-length replay that ends early reports
`EARLY_EXIT`. In an interactive Linux timeline, inspect the terminal state
and use `pop` or seek back before trying another branch.

## Search for a way out of a stall

A single input may leave a character waiting for an animation or a menu.
The Platformer3D example finds two routes where every next action leaves
`player.jumps` unchanged. Extending each route by two actions reveals a
jump on frame 40.

```sh
ninja -C build/native platformer3d
./cw explore tests/explore/recovery.json --timeline --jobs 2 --out out/escape
./cw test out/escape/stall-0.json --out out/before-escape
./cw replay out/escape/escape-0
```

To check an existing search, keep its `coverage` fields and add
`"recovery": {"depth": 3, "budget": 48, "required": true}`. Set `sweep`
to true if the search should continue beyond its first success. The
initial search must fully test every one-action extension of a prefix
before the prefix can be flagged. No flagged prefixes means no recovery
trials. Inspect the coverage counts before drawing conclusions.

The extra search tries continuations of two actions first, then three,
up to `depth` (2–64 actions after the prefix). The shared `budget`
(1–10,000 extra trials) rotates between prefixes. Each trial runs the
full route, keeping the original goal, limits and progress deadlines.
A violation anywhere in the trial still fails the search. Fresh playback
confirms every escape through its first goal frame.

On Linux, use `--timeline --jobs 2` to try independent stalled routes
concurrently. Results count in prefix order even if a later simulation
finishes first. Each prefix gets one continuation per round until it
escapes, exhausts its choices or reaches the shared budget. A single
prefix runs on one worker. With a `seeds` array the workers split seeds
and each seed handles its own recoveries serially.

When the active prefixes fit on the available workers, each worker can
retain intermediate action boundaries. A later continuation with the same
inputs can resume at a saved boundary. Check `recoveryWork` in the command
result or the seed's `report.json` for the cost of recovery alone.

| Field | What it counts |
| --- | --- |
| `workers` | Maximum concurrent recovery probes, zero when no route was flagged |
| `trialFrames` | Sum of trial lengths including repeated prefixes, through actual quit frames |
| `savedFrames` | Frames skipped by restoring checkpoints |
| `executedFrames` | Trial frames actually simulated after reuse |
| `verificationFrames` | Additional frames in fresh replays confirming escapes |

The two-worker example runs 120 of 216 recovery frames and verifies two
40-frame escapes. To check a failure, try the same search with no jump
action and longer moves. Both commands below should return
`RECOVERY_EXHAUSTED` after 56 trials. Compare the routes and frame counts
in the two reports. A shorter run time depends on the cost of each tick
and the overhead of making checkpoints.

```sh
./cw explore tests/explore/recovery-exhausted.json --timeline --jobs 1 --out out/stuck-one
./cw explore tests/explore/recovery-exhausted.json --timeline --jobs 2 --diagnose --out out/stuck-two
jq '{recoveryWork,summary:.recovery.summary}' out/stuck-{one,two}/report.json
```

Add `--diagnose` to reproduce a required recovery failure. The review picks
the first exhausted route, or the first incomplete route when none were
exhausted. For a seed batch it reviews the first failing seed in plan
order. It records the prefix in `stall-review` and checks the binary, final
frame and observed fields against the original attempt. This extra run
happens after the search and is separate from `recoveryWork`.

Read `review.stall` for the prefix, concrete actions, trial count, number
of early exits and remaining suffix count. Pass `next.argv` to `cw` to
replay the prefix. For an incomplete route, `review.stall.continuation`
gives the arguments for running its first untested suffix after the prefix.
This checks gameplay without asserting the goal or changing the saved
search. An exhausted result only covers the specified actions and depth.

### Inspect an action at a stall

A game can respond correctly while a search sees no progress. In this
example, the search groups jump counts from zero through nine together
and treats both floor contact values as one state.

```sh
./cw explore tests/explore/hidden-jump.json --diagnose --out out/hidden
./cw why out/hidden/stall-review/action-1 55 --against out/hidden/stall-review/action-0
./cw replay out/hidden/stall-review/action-1
```

The first command exits with `RECOVERY_INCOMPLETE`. Inspect
`review.stall.probes[1]`. Pressing South produces a ground jump at frame
55. The jump count rises from zero to one and `player.floor` drops from
one to zero. By frame 114 the player has landed. Both changes have
`withinBucket: true` because neither field crossed a coverage boundary.
Set both coverage widths to 1 and rerun in a new directory. This removes
the apparent stalls. The five-jump goal still exceeds this search's reach.

For a required recovery failure, diagnosis replays the first eight
one-action branches in plan order, or all branches if fewer. Each
recording verifies the shared prefix, final state and whether coverage
changed against the search. These extra runs are outside the search
budget and `recoveryWork`. Check `omittedActions` for branches left out.

- `first` and `last` bound the action in one-based replay frames.
  `events` uses the same numbering and includes up to 16 input and game
  events. Check `omitted` for additional events and `incomplete` for a
  gap in recorded history.
- `changes` shows each field's first change from the stalled state and
  its final value in `end`. Up to 16 fields appear. `omittedFields`
  counts the rest. A clock can advance under every control.
- Each later branch compares its trace with action zero through the
  shorter branch's last frame. `comparison.firstDifference` is null
  when all measured states and ticks matched. Pass `comparison.why`
  to `cw` to inspect the first difference or, for a match, the first
  action frame. Pass `replay` to reproduce the entire branch.

### Refine coverage after a stall

When a required recovery fails, `--diagnose` reports candidate changes
in `review.stall.refinements`. Each entry gives two action indices, the
first frame where that field differs, both values, the original width
and a proposed width. Only fields that stayed in one bucket throughout
both probes qualify. A clock that advances identically on both branches
provides no evidence for changing its width.

To try the proposals once, run the following command.

```sh
./cw explore tests/explore/hidden-jump.json --diagnose --refine-coverage --out out/refine
```

The **original** search still exits with `RECOVERY_INCOMPLETE`. Inspect
`review.retry` separately. This example narrows the jump and floor widths
to 1, finds four states and zero stalled routes, and returns
`GOAL_NOT_REACHED` for the retry. The five-jump goal is unchanged.
To reproduce that result, use `cw explore out/refine/stall-review/refined.json`.

The search halves each width until the observed values separate. For
integer counts with integer widths it tries 1 before going below 1.
If several probes suggest a change for a field, the widest demonstrated
split wins. Values that would need unsafe bucket indices are skipped.
When no split qualifies, `review.retry.skipped` is `no-separating-width`.

The retry gets its own full search and recovery budgets on the same build,
including every original seed and any setup inputs. A single seed supplies
the evidence in a batch. The retry can visit different routes because
coverage affects search order. Check `review.retry.ok`, `report` and
`config` before adopting the new widths. The engine writes a separate
resolved plan under `stall-review` and leaves the source plan alone.
Use this option without `--against` because changing coverage would
invalidate the baseline comparison.

### Read recovery results

Read `recovery.routes` in `report.json`. Prefixes and suffixes contain
zero-based indices into `actions`. The plan file reproduces the prefix.

| Status | Evidence |
|---|---|
| `recovered` | The escape recording preserves the prefix and reaches the goal. |
| `exhausted` | Every continuation through the configured depth was tried without a safe success. Other inputs or longer routes may still work. |
| `incomplete` | The budget ran out while continuations remained. |

For each incomplete route, `nextSuffix` lists the first untested actions.
Run the prefix and those actions with `./cw test out/escape/continue-1.json`
if `nextPlan` is `continue-1.json`. This runs the inputs without asserting
a successful escape. Increase the recovery budget and repeat the search
to check the goal. The summary's `continuationsPerPrefix` and each unresolved
route's `remaining` are decimal strings so large counts stay exact.

With `required: true`, unresolved prefixes fail the command with
`RECOVERY_EXHAUSTED` or `RECOVERY_INCOMPLETE` even if a different route
succeeded. Exhaustion takes precedence when both occur. Check each route
for its own status. The default is false. Gameplay violations and failure to reach
the overall goal still fail the command.

### Check for loops between states

A character can keep moving between rooms while every door leads back
inside the same group. With `coverage` set, `cw explore` checks for these
loops at action boundaries in the initial search. Each state in a reported
group can reach every other state in that group. At least one route to
each state must have tried every action. Any observed exit, goal, quit or
violation from the group rules it out, even on a partially tested route.
An action that leaves a bucket and returns within one step can also form
a loop. Completely stationary prefixes appear in `stalledRoutes`.

```sh
ninja -C build/native ui_interact
./cw explore tests/explore/cycle.json --out out/cycle
./cw replay out/cycle/escape-0 --decisions
```

In this example, three clicks alternate `check_on` between 1 and 0.
The initial search sees one cycle and no stationary prefixes. The plan
sets `"recovery": {"cycles": true, "depth": 3, "budget": 3, "required": true}`.
Starting from each checkbox state, recovery finds the fourth click at
frame 10. The toggle count was advancing all along. Include `"toggled": 1`
in `coverage` to distinguish those states and the apparent loop disappears.

Read `coverage.cycles` in `report.json`. Each group lists bucket coordinates
in `coverage.fields` order and a fully tested action prefix per bucket.
Each edge gives the destination index `to` within the group and the index
`attempt` into `attempts` that first showed that transition. All indices
start at zero. Different prefixes can lead to the same bucket, so check
the cited attempt's route before replaying a transition.

By default the search reports cycles without spending extra trials.
With `recovery.cycles` enabled, the representative prefixes share the
same budget as stationary prefixes. A shared prefix runs once. The
`cycle` index in each applicable recovery route identifies the original
group. An exhausted search covers only the tested prefixes, input choices
and depth. Hidden state and longer routes may still permit progress.

## Detect stalled gameplay

A changing timer can hide a stuck bot. Add a `progress` array to a replay
or exploration plan to check a specific gameplay change. Unlike the
`stalledRoutes` hint, missing a deadline fails the run.

```json
{
  "progress": [
    {"field":"game.placed", "delta":1, "within":109,
     "when":{"field":"game.winner","equals":-1}}
  ]
}
```

In Hex Board the slowest bot can take 109 frames to cross the board and
place a stone. If a move happens at frame 711, another move at 820 is on
time. A 100-frame deadline would flag that legal turn at frame 811.
Run both seat orders with
`./cw balance tests/playtests/bots.json --jobs 4 --out out/bots`.

Each rule starts at the first active observation (from `start` in exploration).
The field must increase by at least `delta` within the given number of elapsed
replay frames. Use a negative delta to require a decrease. Reaching the
target starts a new window from the observed value. The optional `when`
condition accepts one numeric comparison, `equals`, `atLeast` or `atMost`.
When false it clears the window. Each seed and simulation branch has its
own history, and rewinding restores the window at that checkpoint.

A failure includes the starting frame (`from`), baseline, expected and actual
values and the missed deadline frame. A run that ends before the deadline
can pass without making progress. Add a final assertion or a balance
`finish` condition to require completion.

## Compare difficulty across seeds

Run the same seeds for every variant, including both seat orders in a
multiplayer game. A variant can change inputs, game settings, or the
executable. Two examples use the Arena Game pickup route and a Hex Board
CPU tournament.

```sh
ninja -C build/native arena_game hex_board
./cw balance tests/playtests/pickups.json --jobs 2
./cw balance tests/playtests/bots.json --jobs 4 --out out/bots
./cw run out/bots/variant-0.json
./cw balance tests/playtests/bots.json --against out/bots/balance.json
```

A study uses distinct unsigned 32-bit seeds. Each variant has a name,
a standard CPU plan without a seed, and a win condition. For a game
with its own seed environment variable, set `seedKey` at study level.
Every process receives the engine seed too. Each trial uses a private
save file. File paths in plans resolve beside the study.

```json
{
  "version": 1,
  "seeds": [1, 2, 3, 4],
  "seedKey": "HEX_BOARD_SEED",
  "variants": [{
    "name": "hard second",
    "plan": {
      "version": 1, "app": "hex_board", "frames": 1800,
      "env": {"HEX_BOARD_SEATS": "0,2"}, "fields": ["game.score"]
    },
    "finish": {"field": "game.placed", "equals": 37},
    "win": {"field": "game.winner", "equals": 1},
    "minCompletion": 1
  }]
}
```

The first frame satisfying `finish` decides the result. Without that
condition the last frame decides it. Assertion checks continue through the
entire plan. Win rate uses every seed, including unfinished trials, while
median finish time uses only completed trials. Set `minCompletion`,
`minWinRate` and `maxWinRate` between zero and one to enforce limits.
`vsFirst` counts seeds that switched outcome relative to the first variant.
`distinctTraces` counts distinct sequences of selected fields. A low count
can reflect a deterministic strategy or a seed that the game ignores.

Use `--against` on a new build to detect lost wins or newly unfinished
trials even when aggregate rates stay constant. The comparison requires
matching seeds, objectives and normalized plans except for executable and
build locations. Changed trace counts are informational by default. The report records
binary digests and per-seed outcomes. Each variant has a runnable replay
plan prioritizing a regression, unfinished trial or loss. A failed gameplay
assertion also writes `failure.json`. These measurements describe the
specified inputs and bots. They do not estimate human win rates.

### Measure a jump timing window

How early or late can a player jump and still collect the gem? A
[timing study](repo:tests/playtests/jump-timing.json) moves the press
and release together, keeping the hold duration and the rest of the
route fixed. Each offset plays on the same world seeds.

```sh
ninja -C build/native platformer3d
./cw balance tests/playtests/jump-timing.json --jobs 4 --traces --out out/jump-window
jq '.timing | {original, profiles, boundaries}' out/jump-window/balance.json
./cw replay "$(jq -r '.timing.boundaries[0].miss.recording' out/jump-window/balance.json)"
```

The goal is to have 90 points when the player first reaches Z = −18.
Across both seeds, the winning presses range from frame 161 to 186
inclusive. Moving the press one frame earlier drops the score to 40 at
the target. One frame later than the window gives 80. A later pickup
cannot change the score at the crossing.

| Simulated input timing | Reach the target | Reach it with 90 points |
| --- | ---: | ---: |
| Within two frames of the original press | 100% | 100% |
| Five to ten frames early | 100% | 50% |
| Sixteen to twenty-six frames late | 81.8% | 27.3% |

The three profiles reuse 74 observations. They describe these input
distributions on this route. Human completion rates require player data.

Use `timing` in place of `variants` or `tournament`. Supply a seedless
`plan`, a `win` condition and optional `finish` and `stages` as above.

- Select whole input events with inclusive absolute frames `from` and
  `through`. Each event includes all seats and devices. Include the release
  to preserve the hold. Commands and events outside that range stay fixed.
- Set nonnegative `early` and `late` counts. The study tests every integer
  offset from `-early` to `late`. Include at least one nonzero offset and
  keep the total under or equal to 10,000 seed and offset pairs. The CLI
  rejects an empty selection or a shift that reaches another input event
  or leaves the replay.
- `timing.curve` orders results by offset. Variant zero always uses the
  original input. `windows` lists every contiguous range meeting
  `minWinRate` (default 1). `original` is the range containing offset zero,
  or null. A window touching a sweep endpoint may extend beyond the tested
  offsets. Set `minWindow` to require a minimum inclusive width around zero.
- `boundaries` pairs a win and a miss one frame apart on a common seed at
  each threshold crossing. Run either side's `replay` plan with `cw run`.
  With `--traces`, the engine verifies each side in a fresh process and
  supplies a `recording` for `cw replay`.
- Each optional profile has a unique `name` and inclusive **offsets**
  `from` and `through`. Supply one nonnegative uint32 weight per offset
  in `weights` with a positive sum, or use equal weights by omitting it.
  Every seed has equal weight. For example, `[3,1]` over offsets −8 and −7
  assigns 75% of attempts to the earlier input. Omitting `profiles` gives
  a uniform distribution across the entire sweep.

A profile's `minCompletion` and `minWinRate` gate its weighted rates.
A failed gate or a window narrower than `minWindow` returns
`BALANCE_REGRESSION`. Use `--against` to compare outcomes on the same
offsets across builds. Changing the profile weights alone leaves the
underlying trials comparable.

### Run a bot tournament

By default, a `tournament` in place of `variants` plays every pair of strategies
twice per seed, swapping seats for the second game. This Hex Board study
runs three pairings on eight seeds for 48 games.

```sh
ninja -C build/native hex_board
./cw balance tests/playtests/tournament.json --jobs 4 --traces --out out/league
./cw run out/league/pair-0-seat-0-0.json
./cw run out/league/pair-0-seat-0-1.json
```

On the example seeds, Medium beats Easy 9 games to 7. Seat zero wins
11 of those 16 games. The two replay plans above use the same seed and
swap the players. Seat zero wins both games. Hex Board awards equal
scores to the first seat, so the seat result includes the tie rule.
Hard wins all 32 games it plays. These counts describe this sample.
Use more seeds and inspect the replay plans before changing game rules.

The game must read a comma-separated lineup from the environment variable
named by `seatsKey`. Each bot has a unique `name` and a unique string
`value` without commas. Supply a standard `plan`, a `finish` condition and
a `winner` field reporting the zero-based seat index at the first finish
frame. Games with ties can specify an integer `draw` code outside the
seat range. An unrecognized result at finish fails with `INVALID_OUTCOME`.
The optional study-level `seedKey` must differ from `seatsKey`. The 10,000-game limit
includes all seat orders. Optional `stages` apply to every lineup.

Read `tournament.matchups` in the response. A seed counts for a matchup
only when every seat order finishes with a valid result. A failed gameplay
assertion still fails the study. Each generated variant describes one
lineup from seat zero's perspective. The matchup combines all orders.

| Field | Meaning |
|---|---|
| `wins`, `sweeps` | Games won and seeds won in every order, indexed by `bots`. |
| `seatWins`, `draws` | Wins by seat index and total tied games. |
| `seatGap` | Largest minus smallest seat win count, divided by the number of counted games. Null without a complete seed. |
| `pairedRate`, `incomplete` | Fraction of seeds counted and the excluded seed IDs. |
| `examples` | Replay plans for the first seed of each observed outcome. A `bot-1` sweep belongs to the second bot. A `seat-1` sweep means the second seat won every game for that seed. |

Completed examples check the original finish predicate and winner on
the decision frame. Use `minPairedRate` and `maxSeatGap` between 0 and 1
to enforce limits per matchup. Set `minPairedRate` to 1 to require full
coverage. The seat gap check skips matchups without a complete seed.

A strategy counts as dominant if it has more wins than each opponent in
every lineup they share and all its games finished. Ties
contribute to neither count. Set `rejectDominant` to true to flag this
result. With `--against`, changing a previously finished outcome or losing
a finish also triggers `BALANCE_REGRESSION`. Check `changed` for seed IDs
and `examples.changed` for the first set of old and new results.

#### Compare three or more seats

Set `tournament.seats` to the number of players in each game. The default
is two. For each seed, the tool picks every subset of that size and runs
every permutation. Four bots at three seats produce four matchups of six
games each. The 10,000-game cap allows at most seven seats on one seed.
Use distinct bot values that the game supports.

```sh
./cw balance tests/playtests/three-seats.json --jobs 3 --out out/table
./cw run out/table/table-0-bot-2-0.json
```

In this Hex Board example, Easy, Medium and Hard win 1, 3 and 8 games
respectively. Seats zero, one and two win 7, 3 and 2. Hard wins all six
orders on seed 2. In each matchup with more than two seats, the arrays
in `seatOrders` map seat indices to indices in `bots`. The same order
applies to `examples.*.seats` and `examples.*.plans`. A `mixed` example
has several winning bots and several winning seats without a draw.

Each decisive game gives the winner one win and every other participant
one loss. A draw gives each participant one draw. An unfinished order
excludes all orders for that seed in that matchup, even if the other
games finished. Inspect `incomplete` and replay the corresponding plans.

### Find where players drop out

A round can finish even if the player never collects a coin. Add `stages`
to a balance variant to track intermediate objectives in order. The
following study checks for a spawn, a pickup and three subsequent frames
with a positive score.

```sh
./cw balance tests/playtests/stages.json --jobs 2 --traces --out out/stages
./cw inspect out/stages/variant-0-stage-1 160
./cw balance tests/playtests/stages.json --against out/stages/balance.json
```

Both seeds finish. Only seed 3 collects a coin, on frame 147. It keeps
the coin through frame 150. The pickup stage has 50% retention and the
next stage has 100% retention because only one seed entered it.

Supply 1–64 stages with unique names. Each uses the same numeric `all`
conditions and consecutive `frames` count as an ordered search goal.
For example, a pickup stage could look like this.

```json
{"name":"collect","all":[{"field":"score","atLeast":1}],"minRetention":0.5}
```

Only one stage can finish per frame. Observation includes the first
`finish` frame and stops there, or runs to the end if the round never
finishes. Gameplay assertions still run through the full plan. Stage
results are separate from the win condition.

| Stage result | Meaning |
|---|---|
| `entered`, `reached`, `dropped` | Seeds eligible after the preceding stage, seeds completing this step and seeds whose first miss was here. |
| `reach` | Fraction of all seeds completing this stage. |
| `retention` | Fraction of entrants completing it. Null when nobody entered. |
| `medianFrames` | Median time from the preceding completion, or frame zero for the first step. Null if nobody reached it. |
| `miss` | Representative seed, input plan, decision frame and observed values. With `--traces` a fresh run verifies the trace and stage times and saves a recording. |

Optional `minReach` and `minRetention` accept fractions from 0 to 1.
Falling below a threshold fails with `BALANCE_REGRESSION`. A stage with
no entrants skips its retention check. Use `minReach` to require traffic.
In `balance.json`, each trial's `stageFrames` lists completion frames in order.

A variant with the same stage definitions as the first gets a per-stage
`vsFirst` comparison. It counts seeds gained, lost and reaching the step
in both variants. `medianFrameDelta` is the median difference in arrival
frame for those shared seeds, positive when the variant arrives later.
With `--against`, losing any previously reached stage fails even if another
seed makes up the difference. Inspect the stage's `lost` and `gained` seed
lists. Keep stage names, order and conditions fixed across builds. Rate
thresholds can change.

### Find the first changed frame across seeds

Use a trace baseline to catch a change that disappears before the round
ends. For example, a player could move a frame early and still win on the
same turn. Run the same study before and after editing the game.

```sh
./cw balance tests/playtests/bots.json --jobs 4 --traces --out out/before
# Rebuild the edited game.
ninja -C build/native hex_board
./cw balance tests/playtests/bots.json --jobs 4 --against out/before/balance.json --strict --out out/after
```

Keep the baseline's `traces/` directory next to `balance.json`. There is
one gzip file per variant and seed. For example, inspect tick 100 of
seed 1 in the first variant without unpacking the study.

```sh
node tools/state-trace.mjs out/before/traces/0-1.jsonl.gz --tick 100
```

With a trace baseline, `--against` checks each archived trace against its
recorded digest and outcome. A missing, unreadable or inconsistent trial
returns `ARTIFACT_CHANGED`. Older reports without traces still support
aggregate comparison. Add `--traces` on the comparison run to save its
traces for another study.

Read `variants[i].regression.first` for the earliest change in that
variant. Ties follow seed order. The result includes the seed, frame,
tick pair and a map of changed fields to `[before, after]`. For that seed,
`changedFrames` counts all mismatched frames and `recoveredAt` gives the
first later frame that matched, if any. The full report keeps each
changed seed's `difference` under `groups[i].results`. The generated
`change-i.json` plan checks the original values at the first difference.

Use `--strict` when each observed field and tick must match. It requires
a trace baseline and returns `BALANCE_REGRESSION` for a change, even with
the same win rate. The driver reruns the earliest changed seed per affected
variant and checks that the new trace repeats. A mismatch on repeat
returns `DIVERGED`. Otherwise `regression.first.recording` points to a
failed recording for `cw diagnose` and `cw retest`. After a repair,
retest the recording and run the full strict comparison again. The focused
retest covers the first difference and original assertions. Only the
full comparison checks every observed frame across all seeds.

### Rank changed fields across seeds

A one-frame movement error can precede a much longer scoring error.
For a comparison against archived traces, read
`variants[i].regression.byField`. The first entry has the most changed
frames summed over all seeds. A frame can count toward several fields.
The list is empty if all selected fields and ticks match.

- `affectedSeeds` counts distinct trials with a difference in that field.
- `episodes` counts continuous stretches of mismatched frames. A matching
  frame ends an episode, even if the field diverges again later.
- `longest` identifies the seed and inclusive frame range from `from` to
  `through`. Equal lengths favor the first seed in study order, then the
  earliest start. `expected` and `actual` are the values at that start.
  Simulation tick differences appear under `cw.tick`.

Run `./cw run` with the path in `longest.plan` to check the original
value at the start of the longest episode. The plan keeps the study's
other assertions. A mismatch should fail. Use the resulting recording
with `cw diagnose`, then rerun the full comparison after a repair.
Only the earliest difference per variant gets an automatic confirmation
run under `--strict`. Inspect `groups[i].results[j].difference.byField`
in the saved report for the breakdown on one changed seed.

## Rewind a live simulation on Linux

Rebuild the native game before opening a session. A timeline keeps the
original process and up to 16 nested checkpoints. Each push uses Linux
copy-on-write memory to keep game globals, input edges, scene and physics
state together. The parent sleeps while its child plays the new branch.
Only one process per lane advances. Close standard input to exit.

```sh
./cw timeline tests/playtests/jump.json
```

Send these requests one line at a time. Frame zero is the root, before
game initialization. A push reports the destination state and the first
failed assertion along the path. Each reply has a version and an ok flag.
The session remains interactive after an assertion failure and returns
nonzero on exit if any request failed.

```json
{"op":"push","frame":167}
{"op":"push","frame":200}
{"op":"pop"}
{"op":"push","frame":200,"input":[]}
{"op":"seek","frame":168}
{"op":"inspect"}
```

The first trip to 200 jumps. Pop returns to the live parent at 167.
The empty replacement removes the press and the assertion fails at
168. Seek keeps the current branch's input, drops later checkpoints
and advances from the nearest saved frame if needed. Request frame
numbers refer to updates. Read tick separately for games whose physics
clock differs from the update rate.

### Steer a live game

Use `advance` for many consecutive decisions. From frame zero it saves
the root and creates one child. Further advances move that child in place,
even at depth 16. Use `push` when you need a checkpoint to pop back to.
A replacement input array overwrites the future, preserving held buttons
until the next event. Rebuild older Linux hosts if you get `UNSUPPORTED`.

```json
{"op":"advance","frame":160}
{"op":"push","frame":167}
{"op":"advance","frame":168,"input":[{"frame":168,"buttons":["south"]}]}
{"op":"advance","frame":180}
{"op":"pop"}
```

This returns to frame 160. Use `seek` before popping to revisit an
intermediate frame with the edited inputs. See the
[full race controller](testing.md#find-a-rocket-start-on-five-courses).

### Budget a simulation batch

For parallel alternatives, provide a common prefix frame and an array
of replacement tails. Each lane plays the prefix once. The example
tries three variations of the same jump across two workers.

```sh
./cw simulate tests/playtests/jump.json --cases tests/playtests/jump-cases.json --workers 2 --dry-run
./cw simulate tests/playtests/jump.json --cases tests/playtests/jump-cases.json --workers 2 --max-frames 433
```

Use either `--workers` or `--jobs`. The default is one. The preview
validates the plan and cases without starting the game or writing files.
It reports `jobs` as the smaller of the worker count and the case count.
Omit `--out`, `--traces` and `--strict` during preview.

Here each worker runs the first 167 frames, then the three branches
each run 33 more. That gives 334 `prefixFrames` and 99 `tailFrames`.
The 433 `plannedFrames` save 167 frames compared with three full runs.
With one worker the batch needs 266 frames. More workers repeat the
prefix, so start small when most frames are shared.

`--max-frames` limits total simulated frames, including repeated prefixes.
A batch exactly at the limit runs. When the estimate exceeds the limit,
`SIMULATION_BUDGET` reports `violations` and the highest `maxWorkers`
that can fit. Zero means even one worker exceeds the limit. The CLI
leaves the output path untouched. This budget measures work in update
frames. Use elapsed time from a completed run to compare throughput.

The report preserves case order and hashes the selected fields for
every frame, including the shared prefix. It records the first failure
per case. Run `cw test` on the saved `failure.json` to reproduce the
first failing case independently. Start with a small worker count.
The limit is 32 concurrent lanes. Memory grows with pages modified by
each child. Design for the actual memory budget of the game.

For a timeline, `push`, `seek`, `inspect` and `pop` report any
`pendingTemporal` entries at the selected checkpoint. For a simulation,
`pendingCases` counts branches that reached the end with an unfinished
check and no failure. `firstPending` identifies the lowest such case
index. The directory includes `pending.json`, a standalone replay plan
for that case. Extend its `frames` to observe the remaining deadline.
Use `cw simulate PLAN --cases FILE --strict` to reject pending cases with
`PENDING_TEMPORAL`. A gameplay failure takes precedence.

Use these commands for single-threaded, CPU-only games with no external
side effects. The host disables job workers and the SDL timer thread,
checks Linux /proc before each fork and refuses a multithreaded process.
Files, network state and external services do not rewind. Use fresh
`cw branch` runs for projects that cannot use process snapshots.
A request times out after 30 seconds.

### Reuse simulation checkpoints

On Linux, keep a native game open while an agent tries different inputs after
the same frame. Build the game first. This example sends two batches to one
process and saves each batch in its own directory under a new output path.

```sh
node -e 'const cases = require("./tests/playtests/jump-cases.json")
  console.log(JSON.stringify({id:"first", cases}))
  cases.tails[1][1].frame = 180
  console.log(JSON.stringify({id:"next", cases, maxFrames:99}))' |
  ./cw simulate tests/playtests/jump.json --stdio --workers 2 --traces --out out/reuse-jump
```

The first request runs 433 frames. Each worker plays the 167-frame opening
once, then the workers split three 33-frame branches. The second request
runs 99 frames because both workers rewind to the checkpoint. Check
`reusedWorkers`, `plannedFrames` and `executedFrames` in the reply.

Send one JSON object per line with `cases` containing `prefix` and `tails`,
just like the file for `--cases`. The optional `id` can be a string or safe
integer. Read one JSON reply per request in order. Check each reply's `ok`
and error `code`. A failed request leaves the session open. Close stdin to
release the workers. A clean shutdown returns zero even after failed requests.

- Set `dryRun:true` to preview work against the current pool without changing
  it. A request's `maxFrames` may lower the command's `--max-frames` limit.
  A rejected budget leaves the previous checkpoints intact.
- Set `reset:true` for a fresh run. A different prefix, resolved plan,
  executable digest or asset file metadata also forces a fresh run.
  Keep the build and assets stable during each batch. The session checks
  the adjacent pack and loose asset tree before and after execution.
- Assertion failures preserve the checkpoint. If the game quits early or
  a worker fails, the next run starts fresh. Each `dir` stands alone.
  With `--traces`, use `cw inspect DIR FRAME --case INDEX` even after
  deleting earlier runs or closing the session.

From the engine source checkout, run `node tools/bench-simulation.mjs`
to compare 40 pairs after warmup. Within each pair the driver first resets
both workers, then reuses their checkpoints with identical inputs. The
movement release frame varies across pairs. The benchmark checks recorded
positions, verdicts and trace hashes for agreement. It reports individual
round trips, median and p95 in milliseconds, including output files and
excluding driver startup and subsequent result verification.

### Inspect an interrupted simulation

A game that quits before the requested final frame stops the batch with
`EARLY_EXIT`. Workers finish their current requests. The output directory
contains `early-exit.json` with the terminal tick and selected state fields,
plus `failure.json` with the inputs needed to reproduce the exit. There is
no completed `batch.json`. A quit on the planned final frame is valid.

For example, this Linux exercise tells the game to quit at frame 170.
Use a fresh output directory and a built `platformer3d` executable.

```sh
mkdir -p out
printf '%s\n' '{"version":1,"app":"platformer3d","frames":200,"fields":["player.jumps"],"commands":"@170 quit"}' > out/quit-plan.json
./cw simulate out/quit-plan.json --cases tests/playtests/jump-cases.json --workers 2 --traces --out out/quit-batch
./cw inspect out/quit-batch 167
./cw inspect out/quit-batch 170
./cw run out/quit-batch/failure.json
```

Expect the simulation and the standalone replay to exit with status 1.
The two inspections succeed. With `--traces`, the inspector checks the
entire interrupted path and its terminal state before returning a frame.
Without traces, read the final state from `early-exit.json` or follow
`next.argv` to run the reproduction.

- `phase: "prefix"` means the game quit before or on the shared checkpoint.
  No case index applies. The reproduction contains only the shared input.
- `phase: "tail"` names the lowest zero-based `index` among interrupted
  branches. The reproduction includes that branch's replacement inputs.
- `executedFrames` counts observed updates across workers, including
  repeated prefixes and in-flight branches. `plannedFrames` is the original
  budget estimate. `completedCases` excludes interrupted branches.

### Replay one simulation case

Pick the zero-based `index` from `batch.json`. A batch from `cw simulate`
stores each branch's trace hash. Turn just the selected branch into a full
recording with the same executable.

```sh
./cw simulate tests/playtests/jump.json --cases tests/playtests/jump-cases.json --jobs 2 --out out/jump-options
./cw replay out/jump-options --case 2 --out out/third-jump
./cw inspect out/third-jump 168
```

Replay checks the saved plan and cases against their hashes, keeps the
original inputs through the shared prefix and replaces the rest with the
selected tail. A fresh process records every frame. `comparison.match`
requires the same trace hash, final state and verdict, including pending
timing checks. A faithfully reproduced gameplay failure still returns
`ASSERTION_FAILED`. Use its `next.argv` for offline diagnosis.

- `ARTIFACT_CHANGED` means the saved evidence is inconsistent.
- `BINARY_CHANGED` means the executable differs. Use `--build-dir DIR`
  to select a relocated build with the same executable bytes.
- `DIVERGED` means the new recording disagrees with the simulation.
  Inspect `comparison` and the new recording in `dir`.

Use a simulation batch from v0.233.0 or newer. Older batches lack the
input and executable hashes. Simulation batches record state only, so
`--decisions` is unavailable with `--case`.

### Diagnose and minimize a simulation branch

A simulation batch can reveal a missed input long after the original build
has been replaced. Save traces when you want to compare cases offline.
In this Linux example case 0 jumps a frame late. The simulation deliberately
returns `ASSERTION_FAILED` and saves the batch.

```sh
mkdir -p out
echo '{"prefix":167,"tails":[[{"frame":169,"buttons":["south"]}],[{"frame":168,"buttons":["south"]}]]}' > out/jump-pair.json
./cw simulate tests/playtests/jump.json --cases out/jump-pair.json --traces --out out/pair
```

Compare the failed case to case 1. Both indices start at zero.

```sh
./cw diagnose out/pair --case 0 --offline --against-case 1
```

The comparison stops at the failed check. At frame 168, `firstInput`
shows only the passing branch pressed jump and `firstDifference` shows
`player.jumps` at 0 versus 1. The `onsets` array lists the first observed
change per field. These observations alone cannot establish causality.
Omit `--against-case` for a single branch. A comparison case must pass
with no pending checks.

Offline diagnosis checks both complete trace hashes, endpoints and verdicts,
including frames after the failure. It needs no game executable. The batch
contains state and input records only. Follow `next.argv` to replay a case
with decision history on the original build.

To reduce the failure, use the original binary. This also works for
batches saved without `--traces`.

```sh
./cw minimize out/pair --case 0 --by-control --trials 32 --out out/reduced
./cw diagnose out/reduced/original --offline
./cw run out/reduced/plan.json
```

The command first replays the branch in `original/` and requires a matching
binary, trace, endpoint and verdict. Use `--build-dir DIR` for a relocated
build. Reduction trims the recording to the failure frame, removes inputs
and verifies the failure and observed state again. In this example the
reduced plan still fails at frame 168. Check `complete` to see whether the
final removal sweep finished within the trial limit.

### Find and verify a passing input change

Use the [missed jump batch](#diagnose-and-minimize-a-simulation-branch)
to find a passing case automatically. For a batch with both failed and
completed passing cases, the simulation reply includes `inputRepair.argv`
for the first failure. Run the arguments after `cw`.

```sh
./cw diagnose out/pair --case 0 --offline --against-case auto
./cw explain out/pair --case 0 --by-control --timeline --save-removals --out out/jump-fix
./cw replay out/jump-fix
```

The first command compares saved traces. Its `repair.argv` names the
specific pair. The second command tests edits on the original executable
and works even if the batch was saved without traces. Use `--build-dir DIR`
to locate a relocated build and omit `--timeline` to run each trial in a
fresh process. The saved repair is a new input script. Game code and the
source batch stay unchanged.

With `explain`, omitting `--against-case` selects automatically. Supply a
zero-based index to choose a specific passing case. Candidates must finish
all checks and differ in input by the failed frame. Automatic selection
ranks candidates by the fewest changed input records through that frame,
then the fewest across the full run, then the lowest index. A replacement
at the same frame counts as one change. This ranking counts input records
even when `--by-control` later separates buttons and axes. The
`simulation.selection` field in `explanation.json` records the choice.
`NO_PASS` means no eligible comparison was available.

Both original paths must replay with matching state hashes and verdicts.
The agent then tests subsets of the changes and verifies the final script
twice. A trial with pending timing checks cannot replace a completed pass.
With `--save-removals`, each tested omission from the final sweep has a
recording under `without-N/`. Check `controls` for the resulting failure
or pending deadline. `complete` means every retained edit was tested for
individual removal. It does not establish a globally minimal solution.
Set `--trials 1..64` to limit reduction attempts. Replays, confirmations
and saved removal recordings are additional work.

### Compare simulation branches across builds

Save a baseline before editing the game. On Linux, add `--traces` to
keep the field values needed to locate a difference. Each worker reuses
the same input prefix. The batch stores that prefix once and writes one
compressed trace per tail.

```sh
./cw simulate tests/playtests/jump.json --cases tests/playtests/jump-cases.json --jobs 2 --traces --out out/before-jump
./cw verify out/before-jump --jobs 3 --out out/after-jump
```

`verify` builds once and runs every original branch. It checks the hash
of every frame's selected fields, frame and tick numbers, quit status,
final state, first failure and pending timing checks. Changing the worker
count preserves the zero-based case indices. A changed case returns
`DIVERGED`, even when a later frame restores the original state.
An unchanged gameplay failure still returns `ASSERTION_FAILED`.

For a baseline with at least one gameplay failure, use
`./cw retest BATCH --jobs 2` after editing. Previously passing cases must
still match. A failed case can change, but it must pass all checks, have
no pending timing obligations and reproduce its new result on a fresh
worker. The repeat batch contains only candidate repairs.

Read these fields under `comparison` in the command result or `batch.json`.

| Field | Meaning |
| --- | --- |
| `changed` | All case indices with a different result, including intentional repairs. |
| `match` | Every case matched the baseline. A successful repair can set this to false. |
| `diverged` | Unexpected changes or repairs that failed to repeat. |
| `repaired` | Originally failing cases that passed twice during retest. |
| `unresolved` | Originally failing cases that still fail or have pending checks. |
| `repeat.indices` | Maps each repeat row back to the original case index. |
| `firstDifference` | With traces, the first different frame in the first changed case, prioritizing unexpected changes. Field pairs show baseline and current values. |

Use `--strict` on either command to reject pending checks on any branch.
Without `--traces`, compact batches from v0.233.0 onward still support
case comparison. A comparison of a traced baseline saves traces for the
new batch automatically. Use `next.argv` on a divergence to replay the
affected case from the new build. Use `--build-dir DIR` to select another
configured native build. Simulation batches use native state observations
and do not support `--decisions`, `--dev` or `--tcc`.

### Inspect a simulation batch offline

Use a batch saved with `cw simulate --traces` to investigate a build
after its executable is gone. For example, the three jump variations
above all leave the ground on frame 168. Check the recorded jump counter
on that frame, then try a rule on all branches or just one.

```sh
./cw inspect out/before-jump 168 --case 2
echo '{"assertions":[{"frame":168,"field":"player.jumps","equals":1}]}' > out/jump-rule.json
./cw check out/before-jump out/jump-rule.json
./cw check out/before-jump out/jump-rule.json --case 2 --strict
```

Both commands read the saved files without launching the game or changing
the recording. They check the plan and input hashes, the selected trace
segments, the complete branch hash and the final state. Even an early
inspection checks the rest of that case. A compact batch without saved
traces returns `NO_TRACES`. If you still have its executable, use
`cw replay BATCH --case N` and check the resulting recording.

The rules file uses the same [checks as an individual recording](#check-gameplay-over-time).
`cw check` evaluates the shared prefix once and carries its history into
each selected tail. For three 200-frame cases with a shared 167-frame
prefix, `checkedFrames` is 266. `failedCases` and `pendingIndices` contain
zero-based indices from the original batch. Use `first.failure` for the
earliest failure in the lowest failing case and `next.argv` to inspect it.
Use `--strict` to reject unfinished checks as well.

## Compare a jump with a missed input

The [recording](repo:tests/platformer3d-input.json) starts the game, moves
the player and presses South at frame 168. Make a control that keeps the
earlier inputs and omits that press. Stop both runs at frame 168.

```sh
node -e 'const a=require("./tests/platformer3d-input.json"); console.log(JSON.stringify(a.filter(e=>e.frame<168)))' > out/jump/no-jump.json

CW_TRACE_FIELDS="cw.tick player.jumps" CW_STATE_TRACE=out/jump/jump.jsonl \
  node tools/run-cart.mjs --host native --simulate --app platformer3d \
  --frames 168 --input tests/platformer3d-input.json

CW_TRACE_FIELDS="cw.tick player.jumps" CW_STATE_TRACE=out/jump/no-jump.jsonl \
  node tools/run-cart.mjs --host native --simulate --app platformer3d \
  --frames 168 --input out/jump/no-jump.json

node tools/state-trace.mjs out/jump/jump.jsonl --tick 168
node tools/state-trace.mjs out/jump/jump.jsonl out/jump/no-jump.jsonl
```

The comparison deliberately exits with status 1. The first difference
among the selected fields should be the jump counter.

```json
{"match":false,"frame":168,"tick":[168,168],"fields":{"player.jumps":[1,0]}}
```

A match only covers the fields you recorded. Add position, velocity or a
game-specific counter to narrow down a different bug. For games that use
the host seed, pass the same `--seed` to both runs. For gameplay tied to
music, see [offline audio timing](guide:audio).

## Find the decision behind the result

Native `cw test` and `cw run` enable input history before the first
simulation step. A press delivered on the first step appears at zero-based
frame and tick 0 in the event history. The first completed state is row 1
in the trace. Rebuild older executables with `cw test` before replaying.
Set `CW_TRACE_EVENTS=1` for the same behavior in a native debug build.
Ordinary queued debug commands still start on frame two.

```sh
node tools/reduce-replay.mjs platformer3d tests/platformer3d-input.json 400 '{"player.jumps":1}' out/jump
```

The reducer replays shorter input sequences and verifies the first
matching observation. Inspect `out/jump/input.json` for the reduced input and
`out/jump/events.json` for the decision trace. Look for the device event, the binding from
`pad:south` to `jump`, and the game's `ground jump` decision. In a live
session, enable `why on` before the action, then request `why recent 16`
from the [debug channel](guide:debug-channel). Use `why recent 8 ui`
to check whether the UI consumed the input.

### Follow input through one frame

Use `cw why` on a recorded run. It checks the hashes and reads the saved
events and trace offline. Frame numbers in the command are one-based.

```sh
./cw why out/jump/original 168
./cw why out/jump/miss 168 --against out/jump/original
```

- `input` shows the last script entry at or before the frame. Check
  `inputRecorded` to see whether the script requested it on this frame.
  Look for a matching `device` event to confirm the input system saw a
  press. Apps that skip input initialization can have script entries
  without device events. Held buttons
  persist. A previous wheel or text event is not replayed every tick.
- `held` lists persistent script values after applying that frame's entry.
  Each `since` is the first frame of the current uninterrupted value. For
  example, look up `held["buttons.south"].since` and run `cw why` on
  that frame to inspect the press. Keys use numeric scancodes so aliases
  such as `return` and `enter` share one history. Zero axes, released
  buttons, text and wheel impulses are absent. Mouse and touch positions
  are tracked separately from button and finger presses. The values
  describe script requests before quantization, dead zones and UI routing.
- `actions` groups binding presses, effective edges and gameplay decisions
  by seat and action name. Binding records list IDs of matching device
  events observed on the same frame. Multiple devices can supply the
  same control. An action can span frames or trigger without a new device
  event. See [input history](guide:debug-channel#input-history-and-decisions).
- `ui` names each widget and its recorded handling result. Check successive
  frames for pointer release. A widget can take focus on press and commit
  on release. Both UI and gameplay can handle the same input.
- `events` preserves chronological order and raw zero-based frame and tick
  indices. Use event IDs to find details such as the coordinates of a click.
  `changed` maps each changed trace field to its previous and current value.
  The first frame has no previous snapshot.
- `--against` compares the same frame of two recordings of the same app
  with the same observed fields. Read `comparison.differences` for field
  pairs and `comparison.firstEvent` for the first different event on this
  frame, ignoring event IDs. Check `sameTick` before interpreting a change.

The report retains up to 256 events per frame. A missing history segment
or overflow sets `complete` to false and suppresses the event difference.
The report links observations by frame and name. Use `cw explain` to test
whether changing a particular control changes the outcome.

### Follow a decision across frames

Use `--from` to include the events between a press and an observation.
For example, inspect a jump after the character starts to fall.

```sh
./cw why out/jump/original 200 --from 168
./cw why out/jump/miss 200 --from 160 --against out/jump/original --field player.jumps
```

The ordinary response still describes the end frame. Read `window` for
the inclusive range. A single recording of the example shows a ground
jump at frame 168, a release at 190 and a switch to the fall animation
at 191. The window uses one-based frame numbers. In the raw event list
these appear as frames 167, 189 and 190.

- `window.input` counts explicit script entries, or entries that differ
  between runs. Inspect `first` and `last` to see the requests. A button
  held from before the interval may have no entry. Check `heldAtStart`
  and `referenceHeldAtStart` for the controls at the first frame.
- With `--against`, `window.input.heldDifferences` counts frames with
  different persistent values. It gives the first such frame, the
  controls that differed there and the last affected frame. Matching
  values with different start times count as equal.
- `window.observations` gives the count, first and last change per
  field. It compares the start frame with its predecessor when one
  exists. With `--against`, the count is the number of frames where the
  two recorded values differ, even if they later agree. Unchanged or
  matching fields are absent. Use `--field` to limit observations to one
  field. The separate `history` still covers the run up to the end frame.
- `window.recording` and, with a reference, `window.comparison` count
  saved events by kind and keep the first and last 32 in order. Use
  `omitted` to see how many recorded events were left out of the reply.
  Narrow the interval to inspect the middle or run `cw why` on one frame.
- `window.firstEvent` compares the complete interval in order, ignoring
  event IDs. It includes events omitted from the reply. A recording gap
  touching the interval sets that side's `complete` to false and suppresses
  the first difference. State observations remain available. Check
  `firstTickMismatch` before comparing runs by frame.

With complete recordings, `window.firstByKind` compares events of each
kind in order within the same frame. Removing a device event shifts
subsequent event IDs, so comparisons ignore IDs and preserve them in the
result for inspection. A null side means the event was absent in that
frame. A change in order between different kinds can affect `firstEvent`
while leaving `firstByKind` empty. A gap makes `firstByKind` null.

The window shows sequence and timing. Use `cw explain` to test whether
a control change alters the outcome.

Try an interval after the jump press and before the release.

```sh
./cw why out/jump/miss 189 --from 180 --against out/jump/original
```

Neither run edits the script in these ten frames. The original still
holds the south button from frame 168. Both runs hold the same movement
axis from frame 60. The missed jump enters the fall animation at frame
181. Inspect frame 168 for the earlier gameplay decision.

### Trace a delayed field change

Take the recordings from [the jump example](#run-an-agent-playtest).
Inspect the end of the run and trace the missing jump back to its input.

```sh
./cw why out/jump/original 200 --field player.jumps
./cw why out/jump/miss 200 --field player.jumps --against out/jump/original
```

With one recording, `history.recent` lists the last eight changes to the
field. With two, it lists the last eight intervals in which the recordings
disagree. Each interval includes its first frame, inclusive `through`
frame, both initial values and both ticks. A difference that disappeared
before frame 200 still appears. `history.total` counts all changes or
intervals up to the requested frame. The field must have been recorded.

For the latest change or start of a difference, `history.inputRange`
identifies the most recent consecutive group of scripted input frames
at or before that point. With two recordings only differing entries
count. `history.routes` shows the first and last input frames in that
group and the observation frame, dropping duplicates. In the jump
example the reference has a south button press, a jump binding and
a ground jump decision at frame 168.

A pointer press can go to one widget and the release to another.
Inspect both routes and each side's `complete` flag. Missing event history
can leave a route incomplete while the field trace remains available.
Nearby input is a lead. Test its effect with `cw explain --by-control`
before assigning a cause.

## Try a C edit in the running game

```sh
ninja -C build/native cwhot platformer3d_hot.so platformer3d_edit.so
node tools/iterate.mjs build/native games/platformer3d_hot.so
```

Enter one JSON request per line. Send the first request to step the paused
game, edit a function body in the game, then send the second request.

```json
{"steps":5,"fields":["level.ticks","cw.tick"]}
{"rebuild":true,"steps":1,"fields":["cw.tick"]}
```

A compatible reload advances `cw.tick` from 5 to 6. If compilation fails,
fix the reported source location and repeat the second request. Close
standard input to exit. Restart after incompatible changes to stored state.

Linux GCC and Clang compile gameplay C in the temporary `_edit` module
with optimization disabled. Use `"rebuild":"programs"` to restore the
full module with normal optimization, or check a final edit with the
standalone game. Native TCP debug replies use `TCP_NODELAY` so a small
reply can follow its header immediately.

### Record and replay live edits

In a Linux source checkout, record a CPU session in a fresh directory.
These requests change a property in the live scene, switch to a gameplay
module, then check that the scene kept its position. An interactive agent
can also edit C source between requests.

```sh
ninja -C build/native cwhot hot_demo_hot.so
node tools/iterate.mjs build/native samples/hot_demo_hot.so --record out/spin <<'EOF'
{"steps":2,"expect":{"spin.ticks":3}}
{"commands":["set Level/Box position vec3(1,2,3)"]}
{"rebuild":true,"steps":1,"fields":["spin.speed","spin.angle"]}
{"commands":["get Level/Box position"],"expect":{"spin.ticks":4}}
EOF
node tools/iterate.mjs build/native --replay out/spin
```

Treat the directory as executable code. Replay only trusted sessions.
The receipt detects changed bytes relative to the saved hashes. Anyone
who replaces the directory can also replace those hashes.

The recorder waits for the startup pause after tick one. Use `steps`,
`restart`, `rebuild: true` or `rebuild: "programs"` to control execution.
Use the normal debug commands to edit nodes and reload scenes. A compiler
failure leaves the game unchanged and creates no entry. Failed commands
and failed expectations are recorded. Their outcomes must repeat too.

Each accepted request has a zero-based `index`. The recording stores
the seed, optional input file, pack at each launch, loose asset versions
at each request and loaded native modules. Identical file contents share
one copy. Keep the archive outside the loose asset tree. Nested symlinks
are unsupported. The game uses a temporary save file for the session.

Replay needs the same `cwhot` executable and compatible system libraries.
It verifies file hashes before loading code and runs without a rebuild.
`HOST_CHANGED` means the engine host differs. `ARTIFACT_CHANGED` means
the manifest or a stored file changed. `DIVERGED` identifies the first
request whose replies, selected fields or reload results disagree.
A successful replay reports the number of verified requests, including
any reproduced failures. Elapsed time, reload timing and temporary module
paths are excluded. Avoid commands that return timing or other volatile
data. External services, environment settings specific to the game and
rendered frames are outside this CPU recording.

## Inspect a rendered frame

Build `post_stack` and run the capture on a configured graphics test host.
The room has a tilted camera and a level floor. Use a fresh output directory.

```sh
./cw capture tests/playtests/room.json --gpu both --post Room/Post --views depth,normals,world_normals,velocity --out out/room
./cw probe out/room 960 1010
```

The first command runs the CPU assertions and repeats the input separately
for each backend and view. It verifies the selected state at every frame,
the requested debug mode and the pass that produced it. It saves the color
frame automatically. Each view has a PNG, state dump, trace, log and
pipeline report. The manifest uses relative paths so you can copy the
capture directory to another machine.

### Measure triangle rejection

Build `procedural_lod` and run this on a native WebGPU graphics host.

```sh
./cw capture tests/playtests/meshlet-canyon.json --gpu webgpu --culling --at 12,24,36,48,72,96 --out out/meshlets
jq '.images[] | {frames,culling}' out/meshlets/capture.json
```

Each sampled directory and the final frame have a `capture.json`. The WebGPU
color image records `culling` for the last scene pass. With no indirect draws,
`active` is false and the result omits GPU counts. Otherwise `tested` and
`kept` count triangles before and after all rejection stages. Their difference
is `rejected`. The report also gives draw, tile and empty tile counts.
`depthTested` counts meshlets submitted with hierarchical depth among the
`meshlets` tested. Some frames can see no benefit from depth testing.

The diagnostic blocks for GPU results, so leave it off for timing runs.
It defaults to color alone. Supply `--post` and `--views` for additional
views. With `--gpu both`, GL images omit the readback.

### Verify triangle savings offline

Use the canyon capture above as the candidate. Capture the same walk with
object occlusion alone as the baseline. Keep both directories intact.

```sh
jq '.env.PL_HIZ="0"' tests/playtests/meshlet-canyon.json > out/objects.json
./cw capture out/objects.json --gpu webgpu --culling --at 12,24,36,48,72,96 --out out/objects
./cw budget out/meshlets --against out/objects --culling --min-gain 5
```

Only the capture steps need a GPU. The last command checks gameplay parity
throughout the replay and compares WebGPU color at each requested frame and
the final frame. It checks each saved image hash, matches render counters
to the full trace and reconstructs culling counts from the state dump and
GPU reply. Both runs must test the same number of triangles at each sample.

The check fails if any RGBA pixel changes, any sample keeps more triangles,
or the total fails to improve. A pixel failure includes the first changed
coordinate and a `next.argv` command for `cw probe`. Read `culling.samples`
for each pair of counts and the number of changed pixels. Frames with no
indirect draws in either capture still get a pixel check.

`--min-gain 5` requires at least 5% fewer surviving triangles summed over
the samples. Omit it to require any positive reduction. The baseline needs
at least one surviving triangle. These results describe sampled geometry
work. Measure frame timing separately and sample additional frames to check
for transient artifacts between checkpoints.

### Enforce rendering budgets throughout a replay

Save `{"triangles":500000,"grid_updates":75,"lod_peak_px":4}` as
`limits.json` and add `--limits limits.json` to the capture command above.
Use `--views color` to run only the normal render. Limits are inclusive,
finite, nonnegative maxima. Run `./cw capabilities` for the accepted names
under `capture.metrics`. Each backend must cover every frame of the color
replay. A profiler reset partway through, skipped render or old binary
without counters fails the check with `INCOMPLETE_REPORT`.

Read `images[].work` for the last frame and `images[].peaks.metrics` for
each maximum and its first frame and tick. A budget failure returns
`RENDER_BUDGET` and saves all views plus `violations` in `capture.json`.
Diagnostic passes can add work, so only color runs determine violations.
These are work counts and pixel errors. GPU timings require separate profiling.

### Save the frames that exceed a budget

When the failure frame is unknown, pass `--at violations` with
`--limits FILE`. This example deliberately restricts the lights in
Night Street for three frames. Run on a graphics test host from the
engine checkout. The capture should exit with `RENDER_BUDGET`.

```sh
ninja -C build/native night_street
mkdir -p out
echo '{"lights_dropped":0,"cluster_dropped":0}' > out/lights.json
./cw capture tests/playtests/street-overflow.json --gpu both --post Street/Post --views light_count,object_id --limits out/lights.json --at violations --out out/overflow
./cw hotspots out/overflow/frame-4
```

Read `violationFrames` in `out/overflow/capture.json`. The first cluster
overflow occurs on frame 3, the largest on frame 4. Frame 6 loses whole
lights. By the final frame both counters are back to zero.

The command collects the first breach and earliest maximum for each
violated metric on each backend. It saves the union once per requested
view and backend. Frames 1 and 2 have color evidence only because debug
views start on frame 3. The final frame always lives at the capture root.
If an earlier frame needs saving, each backend repeats its color run with
the selected frames. A change to the gameplay trace or the digest of
rendering work fails the capture with `DIVERGED`. With no violations the
list is empty and no extra color run is needed.

### Catch a dropped light between screenshots

Set `{"lights_dropped":0,"cluster_dropped":0}` in `limits.json` and run

```sh
ninja -C build/native night_street
./cw capture tests/playtests/street.json --gpu both --post Street/Post --views color --limits limits.json --out out/night
```

`lights_dropped` counts whole lights over the scene limit.
`cluster_dropped` counts discarded references in full grid cells.
One light can lose a reference in several cells. Use the first breach
frame with `--at` and [inspect the light map](#inspect-clustered-lighting)
to see where the remaining references land. A grid cell can overflow
even when no visible pixel reads it.

To limit work, set maxima on `clustered_lights`, `cluster_references`,
`cluster_peak`, `shadow_faces` or `shadow_cascades`. The first two count
lights and retained references across all views. The peak is the
largest retained list in any cell. Shadow counts include only redraws
of atlas faces and cascaded sun maps. Older traces can still be checked
against the counters they recorded. Rebuild and capture again to use
new counters.

For [render target budgets](rendering-3d.md#render-target-budgets),
`{"target_bytes":134217728,"target_excess_bytes":0}` checks that each
pipeline retains at most 128 MiB in attachments after trimming and fits
its own configured ceiling. `target_trim_bytes` counts bytes evicted
under pressure across pipelines per frame. Frequent evictions suggest
that effects keep rebuilding scratch images.

For [loaded assets](#limit-texture-and-geometry-memory), try
`{"asset_bytes":33554432,"texture_bytes":29360128,"geometry_bytes":4194304}`.
`cw capture` and `cw budget` check each frame. The three counters can reach
their maxima at different times. Look at the same frame when attributing
a combined peak.

### Recheck a capture offline

Run `./cw budget out/room --limits limits.json` on a saved capture.
It needs the manifest, CPU trace and each color trace. The command
compares gameplay state and verifies separate gameplay and rendering
digests. It leaves the original capture intact. Captures made before
render tracing need to be recorded again.

For example, save the following limits to check geometry on every frame
and lighting after two startup frames.

```json
{"triangles":500000,"grid_updates":{"max":2,"from":3}}
```

Use either a number or an object with `max` and optional inclusive
`from` and `to` frame numbers. Frames start at 1. The default window
covers the whole replay. Every frame still needs valid evidence.
For each violation, `first` gives the first offending frame, tick and
value, `over` counts affected frames, and the top-level frame, tick and
value identify the earliest maximum in that window. For projected error,
both samples include the mesh, chunk and level when available.

To discover changes before choosing a limit, compare two captures directly.

```sh
./cw budget out/current --against out/previous
```

`differences.gl` and `differences.webgpu` list the counters available
in both runs and the ones that changed. For each metric, `increase` and
`decrease` summarize frames and uninterrupted intervals in that direction.
`first` and `peak` include both values and the signed change. Ties keep
the earliest frame. `longest.endedAt` is the first frame outside that
interval, or null if it lasted through the end. A change of direction
ends the interval. Frames count separately even if they share a tick.

This mode reports changes without assigning a pass or fail to their size.
For example, more culled meshes can lower draw calls. Both runs must still
pass the evidence and pairing checks below.

To check the change on each frame against an earlier capture, run the
following with `{"grid_updates":{"maxIncrease":0},"triangles":500000}`
in `limits.json`.

```sh
./cw budget out/current --against out/previous --limits limits.json
```

Both captures must use the same game, seed, commands, inputs, frame
count, image dimensions and backends. The selected gameplay state and
tick must match on every frame. Game environment settings can differ
so you can test a rendering switch. Keep gameplay fields in the plan
to detect unintended changes. Each `maxIncrease` compares candidate
minus baseline on the same frame. A violation includes both values.
An increase can fail even when both runs have identical peaks. Plain
maxima still apply to the candidate alone. Both forms accept windows.

### Inspect the captured pixel

The probe command needs no GPU. Coordinates are zero-based from the top
left. At 1920 × 1080 the example pixel should point upward in world space
and have a positive Z component in view space. Values are approximate
because the images have eight bits per channel. The depth estimate is
distance along the camera axis. Velocity is in texture coordinates and
clips at ±0.025. The probe reports whether a channel reached the limit.
UI drawn over a debug view can obscure its values.

Try `tests/playtests/canyon.json` with `--post Root/Post` and
`--views world_normals,depth,velocity,ao` for a moving camera. The ao and
bloom views require the corresponding source pass to be active. These
captures show separate deterministic runs. They do not measure the cost
of rendering all views in one frame.

### Inspect the material under a pixel

```sh
./cw capture tests/playtests/materials.json --gpu both --post Room/Post --views roughness,metalness,diffuse --out out/materials
./cw probe out/materials 960 993
```

At 1920 × 1080 the example samples the floor. Its bright reflection hides
a dark material. Expect roughly 0.12 roughness, 0.6 metalness and
`diffuseLinear` near `[0.02,0.02,0.024]`. The last value is linear base
color multiplied by one minus metalness. Pure metal therefore has a
black diffuse contribution. Read the raw values from `rgb` to see the
eight-bit quantization.

These views request the GI material buffer even with SSR and SSGI off.
Include the `gibuf` program variants for the materials in your game.
The command checks that the buffer was bound and no draw was skipped.
Only surfaces represented in the half-resolution G-buffer contribute.
Sample away from edges, transparent overlays and the sky.

### Recover a missing diagnostic shader

If a capture skips a draw because the app lacks its shader, `cw capture`
rejects the view with `VIEW_FAILED`. When the pipeline reports missing
states, look at `programs.file`. It contains one state per line, including
draws that used a fallback. The count can therefore exceed `undrawn`.
Use this file to regenerate the program table in a diagnostic build.

```sh
node tools/programs.mjs --table path/to/game.txt --missing out/room/gl-object_id.missing.txt
```

Use the app's own table path. This command updates the table and its
generated sources. Rebuild the app and repeat the original capture in
a fresh directory. Other backends or camera angles can need additional
states. Keep the failed recording for comparison.

### Identify the object at a pixel

```sh
./cw capture tests/playtests/materials.json --gpu both --post Room/Post --views object_id --out out/room
./cw probe out/room 960 993
```

Look for `object.path` equal to `/root/Room/Floor` on each backend.
The probe reports the rendering object's ID, the scene node's UID as a
decimal string, its visible pixel count and the rectangle around those
pixels. Each entry in the object ID view's `objects` array describes one
visible mesh. Compare paths or stable UIDs across runs. Rendering IDs
depend on allocation order and can change between sessions.

To check how much of the gold ball is visible, save the following beside
the `room` directory as `out/framing.json` and run
`./cw visual out/framing.json`.

```json
{
  "version": 1,
  "regions": [
    {"name": "ball", "node": "/root/Room/Gold", "minPixels": 50000, "margin": 24}
  ],
  "frames": [{"frame": 5, "capture": "room", "backend": "gl"}]
}
```

To follow the ball across frames, capture several ticks in one playback
per view and backend. Rebuild the native executable before using `--at`.

```sh
./cw capture tests/playtests/materials.json --gpu both --post Room/Post --views object_id --at 3,4 --out out/sequence-room
./cw probe out/sequence-room/frame-3 1500 675
```

Use increasing integers from 3 through the last frame. The final frame
is always saved at the root. Earlier frames get their own images, state,
pass data and `capture.json` in the directories listed in `samples`.
For the example above, replace the `frames` array in the visual plan with

```json
[
  {"frame": 3, "capture": "sequence-room/frame-3", "backend": "gl"},
  {"frame": 4, "capture": "sequence-room/frame-4", "backend": "gl"},
  {"frame": 5, "capture": "sequence-room", "backend": "gl"}
]
```

Use a separate run for timing because reading back pixels can stall the GPU.
Both `cw probe` and `cw visual` verify recorded image hashes when present.
Include a color and `object_id` view from the same backend.
The checker counts pixels belonging to the node and its descendants,
then uses their combined box for the framing and color checks. It fails
if the node disappears. Color statistics cover the rectangle, including
any background between the visible parts.

For unlit meshes, try the River Canyon replay with
`./cw capture tests/playtests/canyon.json --post Root/Post --gpu both --views object_id --out out/gorge`.
Check `/root/Root/Driftwood0` at frame 24. The capture includes unlit
vertex colors and mapped surfaces even when their geometry has no normals.
If a draw has no matching shader program, the capture fails with
`VIEW_FAILED`. Inspect the named log for the missing state.

The `OBJECT_ID` diagnostic draws opaque Basic, Lambert, Standard and
Physical meshes with compatible surface extensions at render resolution
with the depth test enabled. Use a single camera at native resolution.
The mask excludes overlays and surfaces outside that pass, including
transparent effects. An instanced mesh shares one ID. Black is the
background. Objects without an owning scene node have only a rendering
ID. A rendering ID outside 1–16,777,215 makes the view unavailable.
Regenerate project tables using `gibuf` after upgrading and keep the raw
PNG and pass logs with the capture.

## Identify the material at a pixel

A mesh can use different materials on adjacent triangles. Capture both
IDs to tell which material drew the pixel. Try the two triangles in the
GI room from the repository root.

```sh
./cw capture tests/playtests/material-slots.json --gpu both --post Room/Post --views object_id,material_id --out out/tile
./cw probe out/tile 844 453
./cw probe out/tile 1075 626
```

Both probes hit the same mesh. The first hits Copper in slot 0 and the
second hits Blue enamel in slot 1. If the same material occupies several
slots, `materialSlots` lists all matches on that mesh. The material record
includes authored color, roughness, metalness and map bindings. The same
opaque surface and ID limits as `object_id` apply. Use `mesh_ids materials`
in the debug console to inspect the scene's slot assignments.

Save this as `out/check-tile.json` and run `./cw visual out/check-tile.json`.

```json
{
  "version": 1,
  "frames": [{"frame": 5, "capture": "tile", "backend": "webgpu"}],
  "regions": [
    {"name": "metal", "node": "/root/Room", "material": "Copper", "minPixels": 90000},
    {"name": "paint", "node": "/root/Room", "material": "Blue enamel", "minPixels": 90000}
  ]
}
```

The optional `material` matches an exact name on the node or its descendants.
Only matching visible pixels count toward `minPixels` (default 1). Color
checks use their bounding box. On textured surfaces add `"requireMap": true`
or `"requireNormalMap": true` to flag any selected pixel without the requested
binding. Omit `material` to check every visible surface on the subtree.
These checks verify bindings. Use a reference image to detect wrong texture
content or UVs.

### Check mesh scale

A camera move can hide an import scale error. Capture `--views object_id`
and add `minWorldSize`, `maxWorldSize` or both to a node region. Include
`material_id` to select the copper face from the example above.

```json
{
  "name": "tile",
  "node": "/root/Room",
  "material": "Copper",
  "minWorldSize": [1.49, 1.49, 0.19],
  "maxWorldSize": [1.51, 1.51, 0.21]
}
```

Each visible matching mesh must meet the inclusive limits independently.
The three numbers measure the edges of its local bounding box along X, Y
and Z in world units, including parent transforms. The tile measures
1.5 × 1.5 × 0.2 even though only one triangle uses Copper. Leave room
for floating-point rounding. A partially hidden mesh keeps its full size.

Read `regions[].sizes` for measured dimensions. A failure identifies the
path, object ID, axis, observed size and limit. Run the suggested probe to
see the affected surface. Older captures and meshes without rigid bounds
return `INVALID_CAPTURE`. Use pixel limits for skinned, morphed, batched
or instanced geometry. Shader displacement is outside these bounds.

Use `sizeRatio` to compare proportions when scene units vary. In the same
capture, the copper tile should be about 37.5% as tall as the left wall.

```json
{
  "name": "tile height",
  "node": "/root/Room",
  "material": "Copper",
  "sizeRatio": {
    "axis": "y",
    "reference": "/root/Room/Left",
    "min": 0.37,
    "max": 0.38
  }
}
```

The check divides each matching mesh's length along `axis` by the
reference length along `referenceAxis`, which defaults to the same axis.
Use `x`, `y` or `z` for either local axis. Set at least one inclusive bound.
The exact reference path must identify one visible rigid mesh with a
positive length in each checked frame. The material filter applies only
to the subject. Read `regions[].sizes[].ratio` for the measured fraction
and the reference mesh ID, path, axis and length. Use absolute bounds
alongside the ratio to catch a shared scale error.

### Trace a visual issue to scene pixels

To test the tile above, add `"requireMap": true` to each region. Both
materials use solid colors, so this deliberate failure should identify
the same mesh with different material IDs and slots. Remove the requirement
after the check.

For findings with pixel locations, inspect `issues[].evidence`. Each sample
has full-resolution `x` and `y` coordinates and the current displayed
`rgb`. With a capture, `object_id` adds `objectId` and `path`. A paired
`material_id` adds `materialId`, the optional material name in `material`,
and available `map` and `normalMap` flags. `materialSlots` lists bindings
on that object only. ID zero indicates no indexed surface at the sample.
The masks describe opaque geometry. Transparent effects and postprocessing
can change the final color, so the visible mesh is a starting point for
investigation.

- Missing texture checks identify the first affected pixel in scan order.
- Seams and weak silhouettes show both sides of the strongest jump or
  weakest boundary respectively.
- Repetition findings include three equally spaced points when the same
  signed detail occurs at all three locations. A correlation peak can
  exist without such a triplet. In that case, `pairs` shows two independent
  matches, first at one repeat and then at twice the spacing. The four
  samples in `evidence` follow the same order. Moving patterns include `from` and the
  previous displayed color in `previousRgb` at each point.
- Shimmer, alternating objects and LOD changes include the current colors
  and available IDs at the sampled coordinates.

For further inspection, use `cw probe CAPTURE X Y` with either endpoint.
The first issue includes a ready-to-run `probe` argument list when it has
a capture and a hotspot.

## Explain subject visibility

Use `cw visibility CAPTURE NODE` to separate camera obstruction from
weak contrast at a subject's outline. Start with an object ID capture.
To test a particular obstacle or lighting effect, add a control view.

```sh
./cw capture tests/playtests/obstruction.json --gpu both --post Room/Post \
  --views object_id,occluder_off,light_off,shadow_off,ssgi_off \
  --occluder Room/Gold --light Room/Lamp --at 4 --out out/sight
./cw visibility out/sight /root/Room/Chrome
./cw visibility out/sight/frame-4 /root/Room/Chrome
```

In one GL and WebGPU run, the gold sphere covered 47.24% of the chrome
sphere at frame 5. Disabling the lamp changed the mean luma gap along
the visible outline by less than one display level. Check the camera
position first. Moving the camera also changes the background behind
the subject, so repeat the measurement after the edit.

For each backend, inspect the following fields.

- `state` is `visible` when at least one opaque pixel belongs to the
  subtree. A completely hidden subject revealed by the control is
  `obstructed`. If all indexed meshes in an absent subtree have a
  visibility flag off on themselves or an ancestor, the state is
  `hidden`. Remaining absent subjects are `unobserved`. Check the
  path, framing and transparency before drawing conclusions.
- `box` and `screenFraction` describe visible coverage. The fraction
  uses actual mask pixels. `silhouette.borderPixels` counts pixels
  touching the frame boundary.
- `silhouette.meanLumaGap` averages absolute differences between
  adjacent pixels across the outline in displayed levels from 0 to 255.
  Horizontal and vertical pairs count once each. The calculation excludes
  edges between parts of the subtree and ignores off-screen neighbors.
  `meanMaxChannelGap` uses the largest RGB channel difference for each
  pair. It can reveal color separation at similar brightness.
- `p10LumaGap` is the tenth percentile of those absolute luma differences.
  Sort gaps from smallest to largest and take rank `ceil(edges / 10)`
  starting at one. A bright rim can raise the average while the unlit
  side of a character blends into the background.
- Each lighting control compares the same pixel pairs. A positive
  `gapChangeWhenDisabled` means removing that effect increased separation.
  Values include postprocessing. Without a measurable boundary the gap is
  null. `obstruction` is null without a separate measurable blocker control.
- Pass `probe` to `cw` as an argument array for the first blocked pixel,
  or a weakest boundary pixel when the subject is unobstructed.

### Compare subject visibility across backends

Two images can show the same number of rider pixels with the rider in
different places. Capture both backends with `object_id` and compare
the pixels that belong to the same scene subtree. Use the capture above.

```sh
./cw visibility out/sight /root/Room/Chrome --all --min-iou 0.99
```

For each backend the command resolves the requested path and descendants
using that backend’s mesh index. Object numbers can differ. For matched
replays, `comparison.iou` divides the pixels shared by both masks by the
pixels in either mask. It measures coverage. Colors, lighting and internal
material differences need separate checks. If only one backend sees the
subject, overlap is zero. If both masks are empty, overlap is null.

Set `--min-iou` above zero and at most one to require a visible subject and
a minimum overlap. Both backends and matching trace hashes are required.
A missing subject or low overlap fails with `VISUAL_REGRESSION`.
Look at `comparison.only` for each backend’s unique pixel count. Run a
`comparison.probes` argument list with `cw` to inspect the first such
pixel on both backends. Pick a threshold for the size of the subject.
A single edge pixel can account for a large fraction of a distant object.

Use `--all` at the capture root to check the frames saved with `--at`
and the final frame in time order. Frames 1 and 2 only have color and
appear in `skipped`. Each `timeline` entry includes the state, pixel count
and a command to inspect that sample. On failure, `next.argv` opens
the first failing frame. Unsampled frames remain unchecked.

### Catch a subject shrinking or disappearing

Use an area check when a rider stays visible but the vehicle underneath
can disappear. Compare the hull subtree alone. A count for the parent
can include the rider. Start with a [vehicle capture](testing.md#check-a-vehicle-and-rider-separately)
or any replay with color and object IDs.

```sh
hull=/root/Root/Props/Craft0/Stand0
./cw visibility out/stand-check/capture "$hull" --all --min-pixels 10000 --max-pixel-drop 0.25
```

Each backend is checked independently. You can capture just GL or just
WebGPU. With both, add `--min-iou 0.99` to check whether the masks also
agree on *where* the subject is. No new render is needed to change limits.

- `--min-pixels` requires at least that many visible pixels in each
  mask. Choose a positive integer for your capture resolution. Without
  `--all`, it checks the selected frame and lists failing backends in
  `belowMinimum`.
- `--max-pixel-drop` requires `--all` and at least two diagnostic samples.
  Pick a fraction from zero up to but excluding one. A change from 400
  to 300 pixels passes a limit of 0.25. A change to 299 fails. Growth
  counts as zero loss. After a zero count the fraction is null, so use
  `--min-pixels 1` as well to catch a subject missing from the start.

On failure, check `firstFailure.failures` for the backend and metric.
Run the argument list in `next.argv` with `cw` for the failing frame.
For a drop, also run `inspectPrevious` from that finding to inspect the
prior mask, camera bounds and nearby objects. The report includes later
samples so a one-frame loss followed by recovery is visible.

A drop measures the change between consecutive **saved samples**.
It can reflect a camera cut, a turn or a real occluder. Set thresholds
from a known good replay with the same sample spacing. A slow loss can
pass every relative check and still fail the absolute minimum.

### Diagnose a missing mesh

When a rider appears to float above a missing vehicle, check the hull
node separately. A single pixel of the rider can make the parent
subtree count as visible. Try the same failure with a hidden sphere.

```sh
ninja -C build/native gi_room
./cw capture tests/playtests/hidden-mesh.json --gpu both --post Room/Post \
  --views object_id --out out/hidden
./cw visibility out/hidden /root/Room/Gold
```

Both backends should report `state: "hidden"` with one indexed mesh.
Check `meshes.examples` for the first eight disabled meshes. A source
of `ancestor` means the mesh inherits a hidden parent. A source of
`mesh` means the drawable itself is disabled. In a multi-part model
this can reveal a stale flag on an imported child. A hidden alternate
detail level can be intentional.

`meshes.indexed` counts all matching drawables, including those with
no pixels. Zero means no matching mesh path was recorded. A nonzero
count with `meshes.hidden` equal to zero leaves other causes open,
including clipping, transparent surfaces and camera obstruction.
The [mesh index](debug-channel.md) records end-of-frame flags. A
temporary change during a single render pass can escape this check.

`cw visual` includes the same counts when a node fails `minPixels`.
Follow `next.argv` on the first such failure to inspect both backends
when the capture has both. New captures hash the full index so changes
to invisible entries also fail verification. Older captures omit
`meshes`. Rebuild the app and recapture to obtain the flags.

For a [vehicle and rider example](testing.md#check-a-vehicle-and-rider-separately),
the object-ID, material-ID and overdraw masks include opaque Standard
and Physical meshes with rim lighting. The diagnostic shader drops
the emissive rim term and retains surface parts such as waterline clipping.
Regenerate the diagnostic tables when adding these variants.

Packed masks, light counts and packed velocity still run the app's
render callback. Games can update cameras, animation and mesh visibility
there. Window draws through the engine's 2D batcher are discarded during
that callback to protect the diagnostic pixels. Explicit offscreen targets
still draw. Avoid writing directly to the window with raw GPU calls in
these views.

### Locate a weak section of the outline

A small section of a rider or vehicle can blend into the background even
when the rest of the outline has excellent contrast. Use the object ID
capture above to find the largest connected patch of weak edges.

```sh
./cw visibility out/sight /root/Room/Chrome --all --weak-gap 12
```

Each boundary edge separates a subject pixel from one of its four
neighbors outside the subtree. An edge is weak when **every** red, green
and blue channel changes by less than the threshold (integer 1–255).
Edges sharing a corner belong to the same patch, including around a bend.
Internal mesh boundaries and the screen border are excluded.

Inspect `timeline[].backends.gl.weakOutline` or, on a single frame,
`backends.gl.silhouette.weakOutline`. The report gives the total weak edge
count, number of connected components and `largest` edge count. For the
largest patch it includes the inside pixel bounds `[x,y,width,height]`,
a sample pair and the mean maximum channel difference. A zero count
can also mean the subject disappeared. Check visible pixels separately.

With lighting controls, `restored` counts edges on this same patch that
reach the threshold when the named effect is disabled. A positive
`channelGapChangeWhenDisabled` means the patch gained contrast on average.
In one GL and WebGPU run at frame 4, both measured 44 connected weak edges.
Disabling screen-space global illumination restored 22. Disabling the lamp
restored one. Use the controls to guide a local lighting or material edit
and retest the rest of the scene.

To enforce a limit, save this example as `out/outline.json` beside the
`sight` directory and run `./cw visual out/outline.json`.

```json
{
  "version": 1,
  "frames": [{"frame":4,"backend":"gl","capture":"sight/frame-4"}],
  "regions": [{
    "name":"chrome","node":"/root/Room/Chrome","minPixels":100,
    "weakOutline":{"below":12,"maxConnected":40}
  }]
}
```

This example flags the 44-edge patch and returns a `probe` for one of its
pixels. Set `maxConnected` using a reviewed capture at the same resolution
and camera distance. Add `edgeAgainst` to restrict the boundary to one
neighbor or background ID 0. A missing boundary fails the check.

### Find which object blends into the subject

The overall average can hide opposite changes along two sides of the
same outline. On the GL capture above, switching off the lamp increased
the mean luma gap against the back wall by 3.39 display levels. The gap
against the gold sphere fell by 1.31. Inspect the wall before changing
the lighting for the entire room.

```sh
./cw visibility out/sight /root/Room/Chrome | jq '.backends.gl.neighbors'
./cw probe out/sight 842 474
```

Each entry identifies the adjacent object ID, its path when available,
the count and fraction of visible boundary pairs, and their mean luma
and maximum-channel gaps. The lighting controls measure changes over
those same pairs. Run the entry's `probe` argument array to inspect the
outside pixel of its weakest luma pair in your own capture.

`neighborCount` includes every adjacent ID. The report lists up to
eight, longest border first, with smaller IDs first on ties. ID zero
means the outer pixel has no opaque object ID. Adjacent pixels do not
prove an object blocks the subject. Use the occluder control for that.

Use `edgeAgainst` to require contrast where two specific subtrees meet.
For example, this region tests the chrome sphere against the wall alone.

```json
{"name":"wall","node":"/root/Room/Chrome","edgeAgainst":"/root/Room/Back","minEdgeGap":14}
```

At frame 5 the wall contributed 329 of 934 boundary pairs. Mean luma
gaps were 14.56 on GL and 14.33 on WebGPU. Raising the limit to 15
failed both runs and identified the two pixels across the wall boundary.
Set `edgeAgainst` to the number `0` to test against unassigned pixels.
All four luma and RGB outline limits use the selected pairs, even for
a neighbor outside the top eight. A missing boundary fails the check.
The subject's visible pixel count and bounding box still cover the whole
subtree. Omit `edgeAgainst` to measure the entire outline.

To guard against regressions, set `minEdgeGap` on an object region in
a `cw visual` plan. Add `minEdgeGapP10` to guard the lower end of the
distribution. For example, this region passes a mean gap of 21.5 but
fails if the tenth percentile falls to 5.

```json
{"name":"ball","node":"/root/Room/Chrome","minEdgeGap":20,"minEdgeGapP10":6}
```

For a player wearing a bright jersey, test how well the color stands out
against the scenery. For each boundary pair, take the largest absolute
difference across red, green and blue, in display levels from 0 to 255.
`minChannelGap` checks the mean and `minChannelGapP10` checks the tenth
percentile. The color and luma tests are independent. Two colors can
differ strongly in one channel while looking identical in grayscale.

```json
{"name":"ball","node":"/root/Room/Chrome","minChannelGap":24,"minChannelGapP10":8}
```

Read `silhouette.p10MaxChannelGap` and `silhouette.weakestChannel` in the
visibility report. The latter gives the inside and outside pixels with
the smallest RGB difference. Each lighting control reports
`channelGapChangeWhenDisabled`, the change in the mean when the effect
is off. A positive value suggests that effect reduced color separation.
These are pixel measurements. For readable HUD text use the label
contrast checks.

Choose the floors from approved frames at the same resolution. Combine them with `minPixels` and `maxObstruction` to guard
coverage too. An entirely filled screen has no boundary and fails an
edge requirement. Material and shadow filters require separate regions.

## Measure lighting at a pixel

To find out why a surface looks dark, replay the same inputs with one
lighting setting changed at a time. This example turns off the point
light, then its shadows alone, then screen-space global illumination.

```sh
./cw capture tests/playtests/lighting.json --gpu both --post Room/Post --light Room/Lamp --views light_off,shadow_off,ssgi_off --at 4 --out out/lamp
./cw probe out/lamp 959 595
```

At this pixel in the GI room, disabling the lamp has little effect.
Disabling its shadows makes the pixel much brighter. The shadow already
blocked light from the lamp there. Find other useful pixels in each
image's `effect.hotspot` or open `gl-shadow_off-difference.png`.

| View | Change applied from frame 3 |
| --- | --- |
| `light_off` | Set the selected light's `energy` to zero |
| `shadow_off` | Disable that light's `shadow` property and keep its energy |
| `ssgi_off` | Disable the PostProcess node's SSGI pass, including its occlusion |
| `bloom_off` | Disable the PostProcess node’s bloom pass |
| `caster_off` | Disable `cast_shadow` on the mesh named by `--caster PATH` and capture object IDs |

Supply `--light PATH` when using either of the first two views. For
`ssgi_off` use a preset that actually runs the pass, such as Ultra in
this plan. Capture verifies the original and changed properties at each
sample, checks whether SSGI and bloom ran when requested and compares the gameplay
trace with the CPU recording. A game that resets the setting before
capture can cause `VIEW_FAILED`.

`cw probe` reports `lightingDelta` in displayed RGB levels, original
minus modified. A negative channel means the original is darker. The
difference PNG stores absolute values. `effect` records the peak absolute
channel change and its location, the mean over all channels, and the
count and fraction of pixels with any channel changing by at least 12.
Each comparison includes exposure, reflections, temporal history and
post-processing. Effects can overlap. Do not add these differences to
reconstruct linear lighting.

## Measure camera obstruction

To check whether one object blocks a character, replay a frame with
the suspected blocker hidden. The diagnostic uses object IDs for both
renders, so reflections and changes in brightness do not count as
obstruction. This example moves the gold sphere between the camera
and a chrome sphere in the [GI room](repo:tests/playtests/obstruction.json).

```sh
ninja -C build/native gi_room
./cw capture tests/playtests/obstruction.json --gpu both --post Room/Post --occluder Room/Gold --views occluder_off --out out/blocked
```

Save the following as `out/sight.json`. The capture takes a path relative
to the scene root. Use absolute node paths for the visual check.

```json
{
  "version": 1,
  "frames": [{"frame":5, "capture":"blocked", "backend":"gl"}],
  "regions": [{
    "name":"ball", "node":"/root/Room/Chrome",
    "occluder":"/root/Room/Gold", "maxObstruction":0.25
  }]
}
```

Run `./cw visual out/sight.json`. Expect a failure with about 47% of the
chrome sphere hidden. Run `./cw` with the arguments in `next.argv`.
At the selected pixel, `object` names the gold sphere and `revealed`
names the chrome sphere. Move the gold sphere's X position from 0.65
to 1.8 in a copy of the plan and repeat the capture in a new directory
to clear the view.

The `occluder_off` view automatically includes `object_id`. It sets
`visible` to false on frame 3 for the control replay and checks the
setting at each sample. Use distinct subtrees for subject and blocker.
The denominator is the number of subject pixels visible with the blocker
hidden. Other obstacles and the camera crop still apply. A fully hidden
subject can report 100% obstruction and fail `minPixels` as well. If the
subject remains invisible in the control, there is no denominator and
the check rejects the capture. It also rejects changes to the subject
silhouette outside the blocker. Use opaque meshes recorded in the object
buffer. A transparent overlay or HUD needs a separate visual check.

## Measure bloom spread and lost detail

The `bloom` view shows the intermediate glow buffer. To measure what
reaches the player, capture final color and replay with bloom disabled.
The sampler checks that the pass ran on the original frame and stopped
on the control frame. Keep the same camera, exposure and input.

```sh
ninja -C build/native night_street
./cw capture tests/playtests/street.json --gpu both --post Street/Post --views bloom_off --out out/street-glow
./cw probe out/street-glow 1667 257
```

Save this as `out/glow.json` and run `./cw visual out/glow.json`.
The capture path is relative to the JSON file. Use `"backend":"gl"`
to check the other renderer.

```json
{
  "version": 1,
  "frames": [{"capture":"street-glow","backend":"webgpu","frame":8}],
  "regions": [
    {"name":"street","box":[0,0,1920,1080],"maxBloomSpread":0.05,"maxBloomWashout":0.05}
  ]
}
```

- `maxBloomSpread` limits the fraction of pixels brightened by at least
  16 displayed luma levels out of 255. Inspect `bloom.hotspot` for the
  largest positive lift.
- `maxBloomWashout` limits the fraction of horizontal and vertical neighbor
  pairs that lose at least half their signed contrast. Only pairs with
  at least 24 levels of contrast in the control count. Reversed edges
  count as lost. A region without qualifying edges cannot support this
  check. Inspect `bloom.worst.pixel` and `neighbor` with `cw probe`.
  `before` is the control contrast and `after` is negative for a reversal.

Use either limit independently. A glowing sign can light the pavement
while retaining sharp lettering. Use a box for the surrounding halo.
For a mesh, include `object_id` in the capture and replace `box` with
`node` and an absolute scene path. Both ends of each edge must be on
that node or its descendants.

To measure a single finish on a mesh, capture the material IDs too.

```sh
./cw capture tests/playtests/material-slots.json --gpu both --post Room/Post --views bloom_off,object_id,material_id --out out/tile-glow
```

Save the following as `out/tile-glow.json` and run
`./cw visual out/tile-glow.json`. The fixture deliberately turns up the
glow. The zero limit exposes a brightened pixel on each material.

```json
{
  "version": 1,
  "frames": [{"frame": 5, "capture": "tile-glow", "backend": "webgpu"}],
  "regions": [
    {"name": "metal", "node": "/root/Room", "material": "Copper", "maxBloomSpread": 0},
    {"name": "paint", "node": "/root/Room", "material": "Blue enamel", "maxBloomSpread": 0}
  ]
}
```

The triangles share a mesh and their bounding boxes overlap. Each spread
fraction counts only visible pixels with the requested material name in
the selected subtree. Both ends of a contrast pair must match. Inspect
`issues[].evidence[].materialSlots` to locate the affected binding.

For the street example, try `"commands":"@2 set Street/Post bloom_intensity 1"` in a copy
of the street plan. On the test street at frame 8 this washes out almost every
qualifying edge. The authored intensity of 0.05 retains over 99% of
them. Choose limits for the intended art direction. These measurements
include tone mapping and other effects that follow bloom.

## Check shadow contact

An object can appear to float when its shadow separates from its feet.
Use a mesh with a visible base on a matte receiver. This example places a
gold ball on the floor under a point light. The replay keeps the ball
visible while switching off just its shadow casting.

```sh
ninja -C build/native gi_room
./cw capture tests/playtests/shadow-contact.json --gpu both --post Room/Post --caster Room/Gold --views caster_off --out out/contact
```

The caster path is relative to the tree root. For the visual audit, use
the full paths from the object index. Save this as `out/contact-check.json`.

```json
{
  "version": 1,
  "regions": [{
    "name": "ball",
    "node": "/root/Room/Gold",
    "shadowReceiver": "/root/Room/Floor",
    "maxShadowGap": 3
  }],
  "frames": [{"frame": 5, "backend": "gl", "capture": "contact"}]
}
```

Run `./cw visual out/contact-check.json`. Check the other renderer by
changing `backend` to `webgpu`. Open the control image or use `cw probe`
at `shadowContact.pixel` to inspect the receiver. The grounded ball
should pass. Raise its centre from 0.7 to 1.35 metres in the plan and
capture into a fresh directory to see a gap.

The check starts at the lowest visible caster pixel in each column
within the bottom quarter of the mesh box. It measures the smallest
eight-direction pixel gap to a shadow on the receiver or its children.
Touching pixels have gap zero. A shadow pixel must brighten by at least
`minShadowDelta` displayed luma levels when the caster is disabled
(default 8, range 1 to 255). At least five pixels in its 3 by 3
neighbourhood including the centre must meet that test on the receiver.
Missing contact evidence fails separately from an excessive gap.

This is a screen-space check. A hidden base, a glossy floor, a weak
shadow or a camera looking straight down can make the result misleading.
Review the images before changing geometry or shadow bias. A mesh can
cast shadows from multiple lights. Use `shadow_off` to isolate one light.

Capture rejects scene commands scheduled past the final frame. Plain
commands run in sequence starting at frame 2. Prefix several commands
with `@2` to apply them together before the frame 3 control.

### Detect unexpected self-shadowing

On a flat surface, a shadow map can darken the very surface that wrote
the depth. This can appear as stripes or speckles known as shadow acne.
Repeat the capture above with `--caster Room/Floor` into `out/floor`.
Set the capture path in the visual check to `floor` and use this region.

```json
{"name":"floor","node":"/root/Room/Floor","maxSelfShadow":0.01}
```

The report includes `selfShadow.pixels`, the visible mesh pixel count
(`total`), the affected fraction, peak luma change and its coordinates.
The check flags a fraction over 1% in this example. Only pixels of the
named mesh brightening by at least `minShadowDelta` count. Check that the
scene actually casts shadows before interpreting a zero. Self-shadowing
is often intentional on concave meshes. Use a flat test surface and
inspect the hotspot before adjusting `shadow_bias`. Recheck contact after
changing bias because clearing acne can separate a shadow from its caster.

## Find opaque overdraw

Use the overdraw view to locate stacked geometry. It uses the same
opaque surfaces as the object mask, disables depth testing and depth
writes, and adds one count for each fragment. The scene keeps its
normal material settings after the draw. This measures potential
overlap before depth rejection. It excludes transparent effects and
cannot predict GPU time or how many fragments survive early depth tests.

```sh
./cw capture tests/playtests/canyon.json --gpu both --post Root/Post --views object_id,overdraw --at 3 --out out/coverage
./cw probe out/coverage 1117 652
```

Read `overdraw` in each backend's probe result. The PNG runs from green
to red as layers accumulate. The blue byte stores the count directly,
with 255 meaning at least 255. Black marks an empty pixel. Each overdraw
image in `capture.json` includes `fragments`, `covered` pixels, `peak`,
the first peak pixel in `hotspot`, and the `mean` across all pixels,
including empty ones. If `saturated` is positive, the total, peak and
mean are lower bounds.

To set a limit, save this plan as `out/coverage-check.json` and run
`./cw visual out/coverage-check.json`.

```json
{
  "version": 1,
  "frames": [
    {"frame": 3, "capture": "coverage/frame-3", "backend": "gl"},
    {"frame": 24, "capture": "coverage", "backend": "gl"}
  ],
  "regions": [
    {"name": "channel", "box": [0, 0, 1920, 1080], "maxOverdraw": 128},
    {"name": "log", "node": "/root/Root/Driftwood0", "maxOverdraw": 128}
  ]
}
```

`maxOverdraw` accepts integers from 0 to 254. A failure includes
the frame, region, observed peak, limit and hotspot in full-frame
coordinates. Use `cw probe` there to identify the frontmost mesh.
A node selects its visible bounding rectangle, including other surfaces
in that rectangle. For fixed rectangles alone, `--views overdraw` is
enough. Use a single camera at native resolution.

## Rank visible meshes by screen work

Capture `object_id` with `overdraw`, `light_count` or both. Use the capture
directory for the last frame or a specific saved frame for an earlier one.

```sh
./cw hotspots out/coverage
./cw hotspots out/coverage/frame-3
```

For each renderer, `extraLayers` sums opaque fragments beyond the first
at each pixel. A pixel at the 255-layer limit contributes 254 extra layers.
If `saturated` is positive, the total is a lower bound. `lightCandidates`
sums the local light list lengths over the same screen.

Use `region.box` to investigate concentrated work across several meshes.
The tool slides a 64 by 64 pixel window one pixel at a time and returns
the rectangle with the greatest total, including background. Each side
shrinks to fit a smaller capture. Ties favor the topmost window and then
the leftmost. The box is `[x,y,width,height]` in full-frame coordinates.
Read `region.total` and `region.mean` for the sum and per-pixel average
inside it. With no work for that metric, `region` is null.

To compare a particular pixel with its surroundings, run the following
command on the same capture.

```sh
./cw probe out/coverage 675 533
```

For each renderer, `overdraw` counts all opaque layers at the pixel.
Read `extraLayers.mean` for the average number beyond the first across
the surrounding window. `extraLayers.saturated` counts pixels that reached
the layer limit. With the `light_count` view, compare `lightCount` at
the pixel with `lightCandidates.mean` nearby. Both metrics include the
window's `box` and `total`. The window moves inward near screen edges.
Probing works without an object mask. Discover the views for each metric
in `cw capabilities` under `probe.region.metrics`.

The `top` array lists up to eight visible mesh IDs by total. Only pixels
in that mesh's actual mask count, including separate visible patches.
`mean` divides the total by all visible pixels of that mesh. `hotspot`
gives the first pixel at its peak. Pass those coordinates to `cw probe`
to inspect the other recorded views. `background` counts work at pixels
without an ID and `other` counts work outside the top eight meshes.

A mesh identifies the frontmost surface at those pixels. Hidden geometry
can contribute extra layers behind it. Several instance groups may share
one scene node. Use the mesh ID to distinguish them within this frame.
Check GPU timings before drawing conclusions about performance.

## Inspect clustered lighting

`light_count` shows how many local lights the clustered shader would
consider at the visible scene depth. Each pixel reads the list length
from the current camera's lighting grid. This includes lights that the
shader may later reject by range, cone or surface normal. It excludes
forward lights and the sun. An unlit surface can still occupy a crowded
cell. Use GPU timings to measure the actual shading cost.

```sh
ninja -C build/native night_street
./cw capture tests/playtests/street.json --gpu both --post Street/Post --views light_count,object_id --at 3 --out out/street
./cw hotspots out/street
./cw probe out/street 976 493
```

Use one camera and clustered lighting. A missing grid fails the
capture. The blue byte gives the candidate count, also available as
`lightCount` in each backend's probe result. Zero can mean empty
background or a cell with no lights. The capture manifest reports
`lightCount.peak`, the first peak pixel in `hotspot`, and the sum and
mean across the frame as `candidates` and `mean`. The accompanying
`lighting` record describes the entire grid. Check `overflowed` and
`overflow_dropped` before interpreting a low visible peak. A cell at
its capacity discards additional references.

Save this as `out/street-check.json` and run `./cw visual out/street-check.json`.
The second frame checks the same view after the camera moves.

```json
{
  "version": 1,
  "frames": [
    {"frame": 3, "capture": "street/frame-3", "backend": "webgpu"},
    {"frame": 8, "capture": "street", "backend": "webgpu"}
  ],
  "regions": [{"name": "road", "box": [0, 0, 1920, 1080], "maxLightCount": 60}]
}
```

Choose a `maxLightCount` between 0 and 255. A breach reports the
observed peak and full-frame pixel coordinates. Include `object_id`
in the capture to follow a node's bounding rectangle or `overdraw`
to check geometry overlap in the same region.

## Check screenshot quality and motion

Run `./cw visual shots.json` on aligned RGB or RGBA PNG captures from the
same replay and camera. Paths resolve beside the manifest. Keep output
resolution fixed. For a screenshot gallery, compare the image actually
shown at its display size against an approved reference at that size.

```json
{
  "version": 1,
  "regions": [{"name": "City label", "box": [220, 110, 128, 32]}],
  "frames": [
    {"frame": 40, "actual": "new/40.png", "reference": "approved/40.png"},
    {"frame": 41, "actual": "new/41.png", "reference": "approved/41.png"}
  ]
}
```

Boxes use left, top, width and height in pixels from the top left. Omit
regions for the whole screen. RGB should already be composited. A change
in resolution fails the comparison. The report includes edge sharpness
(sum of squared luma steps divided by total absolute steps), contrast
(95th minus 5th percentile luma), mean RGB channel range and fraction of
near-black or near-white pixels. The first three flag losses over 20%
plus two levels on a 0–255 scale. The clipping limit is five additional
percentage points. Crop closely around small text to catch local changes.

Consecutive pairs also check for pixels retaining the previous reference
colour during motion and abrupt changes where the reference stays still.
Mark the first frame after a camera cut with `"cut": true` to skip that
transition. Gaps skip it automatically. These are heuristics. Confirm
flagged regions visually, especially when changing lighting or motion blur.
A failed check exits with status 1 and includes the affected frame, region,
observed value and threshold in the JSON result.

### Check a moving subject

Give a region a name and put its screen bounds in each frame's `boxes`.
Use rectangles measured from the rendered image or exported by the game.
For a 3D scene, [use an object ID capture](#identify-the-object-at-a-pixel)
to derive the box directly from a node path. Omit the region's default `box` to require coordinates
on every frame.

```json
{
  "version": 1,
  "regions": [
    {"name": "rider", "margin": 24, "minHeight": 0.18,
     "minContrast": 70, "minSaturation": 35, "minSharpness": 18, "maxClipped": 0.05}
  ],
  "frames": [
    {"frame": 40, "actual": "40.png", "boxes": {"rider": [340, 260, 120, 220]}},
    {"frame": 41, "actual": "41.png", "boxes": {"rider": [365, 258, 120, 220]}}
  ]
}
```

`margin` counts pixels from the nearest screen edge. `minHeight` is the
fraction of screen height occupied by the box. The contrast, saturation
and sharpness floors use the 0–255 measurements above. `maxClipped` is a
fraction from zero to one. Choose limits from approved shots at each
zoom level. A dark night scene may need different limits from a sunlit
race. These checks work without a reference. When you include one, the
same box applies to both images and the relative checks still run.

### Find shimmer and clipped tones

Use a fixed camera and a tight box around a surface that should stay
steady. For example, check a railing after the camera settles.

```json
{
  "version": 1,
  "regions": [
    {"name": "railing", "box": [120, 150, 240, 80],
     "maxShimmer": 0.002, "maxCrushed": 0.01, "maxHighlights": 0.03}
  ],
  "frames": [
    {"frame": 41, "actual": "41.png"},
    {"frame": 42, "actual": "42.png"},
    {"frame": 43, "actual": "43.png"},
    {"frame": 44, "actual": "44.png"}
  ]
}
```

Each limit is a fraction of the region. A pixel counts as shimmering
when the same RGB channel rises, falls and rises again, or the reverse,
by at least 12 levels on each step. With references, the check measures
changes in the difference from the approved image. This lets intentional
flashes pass if the reference contains them. Without references, flashing
lights, animated water and moving detail may trigger the check.

If a capture repeats frames, set `"flickerHold": 1` on the region to
allow one unchanged frame between successive changes. For example,
A B B A A B triggers the check on frame 6. With the default of zero,
only consecutive changes count. The limit accepts integers from 0 to
15 and applies independently to each channel and pixel. An unchanged
frame never triggers a new finding. Include enough frames to cover the
pattern you expect. With up to two repeats per change, capture at least
eight frames to observe three changes separated by two repeats each.

The report gives the first and last frame, pixel count, fraction and the
bounding box of the affected pixels in the last image. The first eight
matching pixels appear in `samples` as exact [x, y] coordinates. Region boxes can
follow a translating subject. A cut, gap, size change, change of capture
backend or replay trace, or switch between
reference and unpaired frames resets the sequence. Each region with
`maxShimmer` needs at least one four-frame window.

For a shimmer or object flicker finding, read
`issues[].sequence.observations` to follow the first affected pixel.
The four entries identify its starting frame and the three transitions.
Each entry gives the frame and its own image coordinates. For a moving
box these coordinates follow the box. The region's `from` can be earlier
if a different pixel started flickering first.

For screenshots, the entries name the image and any reference. For scene
captures, pass each `probe` argument array to `cw` to inspect the surface
at that frame. In the held pose test, inspecting the pixel at (1490, 665)
on frames 4, 5, 7 and 9 shows the gold ball, the wall, the ball and the
wall again. Object checks include the object ID for each observation.
Shimmer checks report the channel and signed final change in `sequence.delta`.
When using a reference, this change is measured after subtracting the
reference channel's change.

`maxCrushed` limits the fraction with luma at or below 1 on the 0–255
scale. `maxHighlights` limits the fraction at or above 254. Use
`maxClipped` to bound their sum. These are measurements of the displayed
image. Use a region that excludes intentionally black bars or white UI.

### Inspect visible detail levels

A distant part of a long wall may use fewer triangles than the part beside
the camera. Build `procedural_lod` and capture the walk up to the canyon rim.

```sh
./cw capture tests/playtests/lod-canyon.json --gpu both --post World/Post --views lod --at 48,300,301,306 --out out/canyon
jq '.images[] | select(.view=="lod") | {backend,shot,legend}' out/canyon/capture.json
```

Open `gl-lod.png` or `webgpu-lod.png`. Cyan means level 0, the finest
geometry, and green means level 1. The legend gives the RGB value and
visible pixel count for every level present. Black marks pixels outside
the object mask. Gray marks visible objects without a recorded level.
`cw capabilities capture` lists the palette in level order.

The CLI automatically captures `object_id` and colors that mask from the
mesh index. There is no separate LOD render pass. Each chunk has its own
rendering ID, even when several share one node. The map covers the camera
view and excludes separate shadow detail choices. `cw probe` reports
`lod.level` and a status of `known`, `unknown` or `background`. Both
`probe` and `visual` verify the map and legend against the recorded mask
and mesh index.

Save this check as `out/check-canyon.json` and run
`./cw visual out/check-canyon.json`.

```json
{
  "version": 1,
  "frames": [{"frame": 312, "backend": "webgpu", "capture": "canyon"}],
  "regions": [{"name": "east wall", "node": "/root/World/WallE", "maxLodLevel": 1}]
}
```

The region's `lodLevels` groups visible pixels by detail level. Set
`maxLodLevel` to 0 to flag every coarser chunk on the rim. Follow the
suggested probe to inspect the first offending mesh. The limit also works
with an existing `object_id` capture and a single frame. A visible mesh
without a recorded level produces `MISSING_LOD`. Use a node without a
material or shadow filter. For a change between frames, use `maxLodPop`.

### Check motion vectors against visible objects

If a moving subject leaves a trail, check whether its motion vectors
point back to the previous silhouette. Capture consecutive frames of
one replay with both diagnostic views. The sample moves a gold ball
diagonally and then reverses direction.

```sh
./cw capture tests/playtests/velocity-audit.json --gpu both --post Room/Post --views object_id,velocity --at 4,5,6 --out out/ball
```

Save this as `out/check-ball.json` and run `./cw visual out/check-ball.json`.
Change all three backend values to `webgpu` to inspect the second run.

```json
{
  "version": 1,
  "regions": [{"name": "ball", "node": "/root/Room/Gold", "maxVelocityMismatch": 0.02}],
  "frames": [
    {"frame": 4, "backend": "gl", "capture": "ball/frame-4"},
    {"frame": 5, "backend": "gl", "capture": "ball/frame-5"},
    {"frame": 6, "backend": "gl", "capture": "ball"}
  ]
}
```

For each visible pixel in the subtree, the check follows its vector
backward and looks for the same object ID within one pixel on either
axis. `velocity.fraction` is the number of misses divided by the number
compared. The report counts saturated vectors (`clipped`), projections
outside the image (`outside`) and pixels lacking a matching mesh identity
(`unmatched`) separately and excludes them from the fraction. A plan
with no comparable pixels for the region fails with
`MISSING_VELOCITY_WINDOW`. Mark cuts with `"cut": true` on the first
frame after each cut.

The 2% limit fits this unobstructed example. Run the capture again in a
fresh directory with `CW_TEST_VELOCITY_OBJECTS=0` to leave only camera
motion. With that control, about 9–10% of the ball's pixels miss at
1920 × 1080. Inspect `issues[].samples` for the current pixel, projected
previous position and object IDs. Use the first issue's `probe` arguments
to inspect the current surface. Disocclusion can produce real misses,
and motion entirely inside a silhouette can escape detection. Use
reference frames to check the final image for ghosting.

#### Check color after reprojection

A vector can land inside the correct silhouette but on the wrong
part of a moving surface. To check the appearance of those pixels,
use this region in the ball example above.

```json
{"name":"ball","node":"/root/Room/Gold","maxVelocityMismatch":0.02,
 "minVelocityCoverage":0.95,"maxReprojectedChange":0.05}
```

For each matching pixel, `cw visual` searches the same three-by-three
neighborhood in the previous frame. Only pixels of the same object
qualify. The closest color minimizes the largest absolute difference
among the three 8-bit RGB channels. A difference above 16 counts as a
change. The limit applies to `velocity.color.fraction`, the share of
matched pixels that changed. A pair without any matched pixels cannot
pass the color check. Silhouette misses and excluded vectors have
separate limits. Samples include the current RGB, matched RGB and
previous pixel coordinates. Use the issue's `probe` to inspect the
current surface.

At 1080p on GL and WebGPU, about 0.8% of matched ball pixels changed.
With camera motion alone about 29% changed. Set `maxVelocityMismatch`
to 1 to isolate the color check on this control. Run
`node tests/gate.mjs velocity-audit` on a graphics host to compare both.

Calibrate the limit on approved gameplay. Reflections, animated lighting,
transparency and motion blur can change the appearance of a correctly
tracked surface. A uniform material can hide incorrect motion. This
check runs on captured images and adds no rendering passes.

#### Fast motion and coverage

A fast turn can saturate the display view. Its red and green channels
cover only ±2.5% of the image dimensions. For a jump or a chase camera,
capture `velocity_packed` alongside `object_id`. This view stores 12 bits
per axis and can represent motion across the full image. UI and debug
overlays are excluded. If both velocity views are present, `cw visual`
uses the packed version.

```sh
./cw capture tests/playtests/velocity-fast.json --gpu both --post Room/Post --views object_id,velocity_packed --at 4,5,6 --out out/fast
```

Use the plan above with `fast` in place of `ball` in each capture path.
Add `"minVelocityCoverage": 0.9` beside `maxVelocityMismatch` in the
region. The first limit requires at least 90% of visible pixels to have
a comparable vector on each eligible pair. The second limits the share
of those vectors that miss. A frame with no usable vectors fails the
coverage check even if another pair passed. Inspect `velocity.coverage`,
`velocity.clipped`, `velocity.outside` and `velocity.unmatched` to
distinguish saturated motion from a subject entering the frame.

On frame 6 the ball moves left and up. At its center, `cw probe` reports
`packedVelocityUV` near `[-0.148, 0.144]`. Positive Y points up. Check
`packedVelocityAtLimit` before trusting the magnitude. Repeat in a fresh
directory with `--views object_id,velocity` to see the coverage failure.
The display view clips both axes at the center of the ball.

### Measure LOD popping

Capture consecutive frames with `object_id` to compare a mesh immediately
before and after its level of detail changes. Keep the camera, light and
pose fixed while changing the error budget to isolate the effect.

```sh
./cw capture tests/playtests/lod-switch.json --gpu both --post Room/Post --views object_id --at 3,4,5,6,7 --out out/sphere
```

Save this plan as `out/check-sphere.json`. Run `./cw visual out/check-sphere.json`
to see the two deliberate regressions on frames 5 and 7. The gold ball
switches from level 0 to 3 and back. About 34% of its pixels change in
this example. Set the limit to 1 to inspect the measurements without
rejecting the switch.

```json
{
  "version": 1,
  "regions": [{"name": "ball", "node": "/root/Room/Gold", "maxLodPop": 0.1}],
  "frames": [
    {"frame": 3, "backend": "gl", "capture": "sphere/frame-3"},
    {"frame": 4, "backend": "gl", "capture": "sphere/frame-4"},
    {"frame": 5, "backend": "gl", "capture": "sphere/frame-5"},
    {"frame": 6, "backend": "gl", "capture": "sphere/frame-6"},
    {"frame": 7, "backend": "gl", "capture": "sphere"}
  ]
}
```

The limit applies separately to each visible mesh under the node.
`lod.compared` counts matched meshes with known levels. `lod.changes`
lists switches. A pixel counts once if it enters or leaves the mask
(`silhouette`) or stays inside and changes by at least 12 in any displayed
RGB channel (`color`). The denominator is the union of both masks.
Movement, lighting changes and occlusion can also affect this measure.

Use consecutive frames from one replay and backend without a cut.
The check needs at least one matched pair with known levels. A stable
level passes with an empty changes list. Use `minPixels` for disappearance.
Material filters cannot be combined with this check. Batched and custom
draws without recorded levels are skipped. Regenerate old captures with
a current binary to include per-mesh levels.

### Find alternating surfaces

When two meshes nearly share a plane, the depth test can alternate
between them. To investigate possible z-fighting, hold the camera and
geometry still and capture four consecutive frames with `--views object_id`.
For example, use `--at 5,6,7,8` on an eight-frame plan with `--out out/wall`.
Save this check next to the capture as `out/wall-check.json`.

```json
{
  "version": 1,
  "regions": [{"name": "wall", "box": [1490, 665, 20, 20], "maxObjectFlicker": 0}],
  "frames": [
    {"frame": 5, "backend": "gl", "capture": "wall/frame-5"},
    {"frame": 6, "backend": "gl", "capture": "wall/frame-6"},
    {"frame": 7, "backend": "gl", "capture": "wall/frame-7"},
    {"frame": 8, "backend": "gl", "capture": "wall"}
  ]
}
```

Run `./cw visual out/wall-check.json`. The limit is the fraction of
pixels in the box where two distinct opaque object IDs alternate A-B-A-B.
Background pixels are excluded from the count. The report includes up to
eight pixel coordinates, both IDs and the scene paths when available.
This also works for identical surface colors. Set `flickerHold` to allow
up to 15 repeated frames between changes of object ID. The default is
zero. A background pixel breaks the sequence. Use `maxShimmer` alongside
it to check whether color changes are visible.

A cut, gap, different backend or trace, or a change in resolution or box
resets the window. A moving edge can trigger this check. Inspect the two
meshes before adjusting depth or moving geometry. A steady overlap or
two triangles in the same mesh can escape this test.

### Check a subject against a moving background

A wake can still appear after a boat disappears. For a screenshot-only
test, pick a distinctive colour on the hull and a box clear of the rider
and HUD. Save a plan like this one next to the captures and run
`./cw visual hull.json`.

```json
{
  "version": 1,
  "regions": [{
    "name": "hull", "box": [810, 704, 300, 205],
    "presence": {"rgb": [164, 41, 33], "tolerance": 55, "minPixels": 1000}
  }],
  "frames": [
    {"frame": 6, "actual": "start.png"},
    {"frame": 15, "actual": "turn.png", "boxes": {"hull": [760, 690, 320, 220]}}
  ]
}
```

Use opaque captures at their original size. Each channel must be within
the specified tolerance, inclusive. `presence.matches` gives the count
and `presence.bounds` encloses the matching pixels in full-image coordinates
or is null when none match. A failure reports the frame, search box,
observed count and required minimum. The optional per-frame box follows
the subject. Run `./cw capabilities visual` for the rule under
`details.presence`.

Choose thresholds with a known-good frame and a control without the
subject. A similarly coloured background can fool this check. Use a node
and its visible pixel count when object IDs are available. For a 1080p
benchmark, the [motion check](testing.md#check-that-a-subject-stays-visible)
accepts the same `presence` settings.

### Check labels and map markers

Supply tight text boxes and optional marker centres in screenshot pixels.
Use `expectedLabels` for the names that should be present. Each frame can
override either list when the camera or visible labels change.

```json
{
  "version": 1,
  "expectedLabels": ["Summit", "Valley"],
  "labels": [
    {"name": "Summit", "box": [160, 120, 104, 28], "marker": [149, 133]},
    {"name": "Valley", "box": [400, 330, 90, 28], "marker": [500, 345]}
  ],
  "frames": [{"frame": 120, "actual": "map.png"}]
}
```

A label-only audit needs no reference. Boxes must be at least 10 × 10.
The check ignores three pixels at the sides and two above and below to
avoid counting a sharp border as text. It flags sharpness below 66 or a
contrast ratio below 4.5 using the 5th and 95th percentiles of linear RGB
luminance. These are screening thresholds. Background detail can hide a
blurred word or skew the contrast. The audit checks supplied names and
geometry without reading the words in the screenshot. Check boxes at the
final display size and verify flagged labels visually.

The report also identifies cropped and overlapping labels, offscreen
markers, markers further than one label height from their own box, and
markers under any label. An empty frame-level `labels` list with a nonempty
expected list reports all expected labels as missing.

### Check marker pixels

A city can have the right coordinates even when the renderer drops its dot.
Run `./cw visual plan.json` with a composited PNG or P6 PPM at display size.
The following plan checks a dark orange center against a lighter rim five
pixels away. No reference screenshot is needed.

```json
{
  "version": 1,
  "frames": [{"frame": 1, "actual": "map.png"}],
  "markers": [
    {"name": "Dublin", "center": [516, 333], "radius": 5, "coreRadius": 1,
     "polarity": "dark", "rgb": [200, 90, 15], "tolerance": 45}
  ]
}
```

Use a nonempty list with unique names and integer pixel centers. A frame's
`markers` replaces the plan list when the camera moves. For a labeled dot,
replace the standalone list with this `labels` entry to also check placement
and text quality. A bare `marker` keeps the geometry checks alone.

```json
{"name": "Dublin", "box": [425, 318, 79, 30], "marker": [516, 333],
 "markerCheck": {"radius": 5, "coreRadius": 1, "polarity": "dark"}}
```

Choose a `radius` from 2 to 128 pixels that lands on the outline or surrounding
background. The check compares median linear luminance inside `coreRadius`
(default 0, the center pixel, always smaller than `radius`) with the median
in each of eight sectors of a one-pixel ring. All sampled pixels must be opaque.
By default six sectors (`minSectors`) must reach a 3 to 1 contrast ratio
(`minContrast`). Choose `dark` or `light` for the core. The default `either`
uses whichever direction passes more sectors without combining opposites.
Optional `rgb` checks the exact center in 8-bit sRGB with a per-channel
`tolerance` of 32 by default.

Inspect `frames[].markers` or `frames[].labels[].markerMetrics` for
`visibleSectors` and the eight directional ratios clockwise from the right.
Low contrast findings include evidence from the core and weakest sector.
Clipped and offscreen markers also fail. A high-contrast background feature
can mimic a dot, so inspect the screenshot if the shape matters.

Both forms work in the annotation file for `cw capture --labels`. A file
with just `markers` skips the black and white text passes. See
`./cw capabilities visual` for the `markers` and `markerCheck` schemas.
Run the [Lampline gallery check](repo:tests/lampline-markers.mjs) with
`node tests/lampline-markers.mjs ../cartwheel-boardgames` from the engine
checkout. It reads the pinned v0.13.0 commit from local Git history and
uses ImageMagick with WebP support (`MAGICK=magick` for ImageMagick 7).
It checks all seven maps and the Europe labels on both GL and WebGPU.

### Isolate text over detailed backgrounds

Use `cw capture --labels` when map lines, scenery or a sharp border can
mask blurry text. Build the native game first. This example uses the
text size sample at 1920 × 1080. The label file contains `labels` and
optionally `expectedLabels` in the format above.

```sh
ninja -C build/native text_size
./cw capture tests/playtests/text-ink.json --gpu both \
  --labels tests/playtests/text-labels.json --out out/text-review
./cw visual out/text-review/gl-labels.json
./cw visual out/text-review/webgpu-labels.json
```

Use a fresh directory and at least two frames. This mode works without a
3D scene or PostProcess node. It captures the last frame and checks that
the CPU replay and each render agree on the plan's fields. It runs three
times per backend, once normally and twice with the glyph fill forced to
black and white. Layout, opacity, outlines and shadows stay unchanged.
Follow each `audits[].next.argv` to check the resulting images.

For existing controls, supply an `ink` object with `black` and `white`
image paths on the frame alongside `actual`. All three images must have
identical dimensions and matching content outside the fill. Use the
same scaling and filtering on all three to check the final display size.

Inside each label box, the white minus black luma difference isolates
glyph edges. The sharpness floor remains 66. The audit counts core pixels
with a difference of at least 160 and samples outward up to three pixels
to find surrounding pixels at or below 16. The median contrast of those
pairs in the normal image must reach 4.5. Inspect `ink.corePixels`,
`ink.edgeSamples` and `ink.peak` when investigating a failure. A zero peak
means the controls found no fill. A positive peak below 160 means the fill
is weak. Thin or intentionally translucent text can fail this check.

Use one box per label. These controls cover the 2D text renderer. Baked
texture lettering and custom mesh fonts need their own matching controls.
Review flagged captures for motion, exposure changes or overlapping
letters before attributing a failure to the font.

### Find a faint digit in a bright score

A single digit can blend into the scenery while the rest of a score keeps
its median contrast high. Add `strokeCheck` to a label with black and white
text controls. The [text size example](repo:tests/playtests/text-labels.json)
above enables this for the title and score.

```json
{"name": "score", "box": [19, 21, 230, 48],
 "strokeCheck": {"minEdges": 12, "minContrast": 4.5}}
```

The audit groups core pixels that touch along an edge or a corner. Each
group with at least `minEdges` foreground and background pairs must reach
`minContrast` at its median. An empty object uses the defaults shown.
If no group has enough samples, the check fails. Smaller groups are skipped
when others qualify. The whole label still has to pass its own checks.

Look at `ink.strokes` on the label for component, checked and failed counts.
The weakest component includes its box, contrast ratio and a sample pair at
the median. A `low stroke contrast` finding includes the actual pixel colors
at that pair. Use `./cw capabilities visual` for the `strokeCheck` schema.

Touching letters can share one component. A dotted letter can have two.
A digit absent from both controls has no core to measure. Use a separate
box for each required digit or compare with [approved lettering](#find-missing-or-clipped-lettering).

### Find missing or clipped lettering

When an object covers part of a sign, the surviving strokes can stay
sharp and bright. Use `glyphCheck` with an approved screenshot to catch
missing parts of letters, even if the renderer also hides them in the
black and white controls. This works on signs painted into 3D scenes as
well as HUD text.

Save aligned PNGs of the same camera, frame, resolution and wording.
Pick a fill color from inside a letter in the approved frame and fit the
box around text of that color. Run `./cw visual marquee.json` with a plan
like this one.

```json
{
  "version": 1,
  "frames": [
    {"frame": 2646, "actual": "ride.png", "reference": "approved.png"}
  ],
  "labels": [
    {"name": "performer", "box": [895, 462, 299, 49],
     "glyphCheck": {"color": [240, 235, 228], "tolerance": 40,
                    "radius": 1, "minPixels": 12, "minCoverage": 0.9}}
  ]
}
```

Only `color` is required inside `glyphCheck`. The other values above are
the defaults. Each RGB channel must be within `tolerance` of the target
in both images. Matching pixels in the reference form groups connected
along edges or corners. Each group of at least `minPixels` needs a match
for at least `minCoverage` of its pixels. The search extends `radius`
pixels in each direction within the box. Set it to zero for exact
alignment. The audit fails if no reference group qualifies.

In `frames[].labels[].glyphs`, inspect the weakest group’s box, coverage
and missing pixel count. A `lost glyph coverage` issue pairs a missing
pixel’s `referenceRgb` with the actual color in `evidence`. For scene
captures, use the suggested probe to identify the visible surface there.
Sharpness, contrast and frame quality still have independent checks.

Choose a fill distinct from the background. Similar colors in the
background can mask missing strokes. Touching letters may form one group.
Use separate boxes for different colors or different words, and update
the reference when the wording or camera changes. This check compares
visible shapes without recognizing text or rejecting extra letters.

### Locate texture seams

Use `./cw visual joints.json` to find isolated horizontal, vertical or diagonal
cracks and mismatched texture edges. No reference frame is required.

```json
{
  "version": 1,
  "regions": [{"name": "stone", "box": [40, 280, 640, 320], "seams": true}],
  "frames": [{"frame": 60, "actual": "path-60.png"}]
}
```

Set `seams` on the manifest for a full-screen scan or on a region at least
32 pixels on each side. The strongest candidate per region appears in
`seam`. A `possible seam` issue includes a `box` around the edge and a
`hotspot` on the right or lower side of the strongest jump. Horizontal
and vertical boxes are two pixels thick. For `axis: "diagonal"`, use
`line` to draw the segment between its two `[x, y]` endpoints in the
original image. With a scene capture the first issue can also provide a
pixel probe command.

The scan checks windows up to 128 pixels long. At least 90% of the window
must jump by 16 or more in an RGB channel and at least three times the
average adjacent variation on each flank. `support` is the fraction that
qualifies. `score` averages the largest absolute channel change per pixel
across the window, counting misses as zero. A one-pixel return to a similar
color suggests a crack. A jump that changes direction along the join
suggests mismatched texture edges.

Use tight boxes for shorter seams. Leave four pixels on each side of
the join. The diagonal scan fits a straight line through connected edge
pixels and bridges gaps of up to three pixels. Curved, heavily interrupted
or nearly axis-aligned seams and uniform color steps can escape detection.
Intentional thin lines can trigger it, so keep HUD rules and wires out of
the selected area. Combine with `tiling` to check for repeated detail.

### Find repeating scenery

Run `./cw visual terrain.json` on full-resolution shots from a moving
camera at gameplay scale and wide zoom. Choose boxes that isolate water,
foam, grass, rocks or ground. Keep intentional grids and HUD elements out.

```json
{
  "version": 1,
  "motifScales": [1, 2, 3, 4],
  "regions": [{"name": "river", "box": [320, 450, 800, 300], "tiling": true, "motionTiling": true, "motifs": true, "motionMotifs": true}],
  "frames": [
    {"frame": 60, "actual": "river-60.png"},
    {"frame": 61, "actual": "river-61.png"}
  ]
}
```

Pass the full sequence in one manifest so the static and moving scans
can reuse FFT plans across frames. The scans work at original pixel
resolution. On one Linux host, four 1080p forest frames with two
960 × 920 regions each took a median 2.68 seconds for the static and
moving repetition checks, down from 3.39 seconds over five paired runs.
These times exclude PNG decoding, motif matching and startup.

Set `motifs` on the manifest or a region to find repeated details even
when their spacing varies. This check needs only the actual image. It
looks for three non-overlapping patches inside the same region. By default
each patch is 25 × 25 pixels.
For example, try it on a bank of rocks or a field of grass with a few
distinctive tufts. Leave room around the details in your selection.

The first match reports `possible repeated motif`. Check `boxes` for
the three patch bounds and `evidence` for their center pixels. A capture
with ID maps can identify the objects and material slots at those pixels.
The check handles quarter turns and reflections. Each entry in
`transforms` maps pixel offsets from the first center to offsets from
the corresponding center. With `[a,b,c,d]`, sample the other patch at
`(centerX + a*dx + b*dy, centerY + c*dx + d*dy)`. For example,
`[0,-1,1,0]` indicates a clockwise quarter turn in screen coordinates.
The first entry is always the identity `[1,0,0,1]`.

Use `motifScales` with `motifs` or `motionMotifs` to compare copies at
different sizes. Supply an increasing list of integer pixel spacings from
1 to 4, either on the manifest or per region. The default is `[1]`. Each
spacing samples a 25 × 25 grid. The four footprints measure 25, 49, 73
and 97 pixels per side. The largest must fit in the region. For example,
`[1, 2, 3]` can find one rock repeated at twice and three times its original
size. Spacings 2 and 3 can also match copies with a 1.5× size ratio.

When a larger spacing contributes, the issue includes `scales` in the
same order as `points`. Multiply each transformed grid offset by the
corresponding spacing before adding it to the center pixel. Check the
full-resolution boxes. The scan rejects coarse samples whose immediate
neighbors vary almost as much as pixels a full step apart. This reduces
matches caused by unrelated detail between sampled pixels.

The score is the lowest RGB gradient correlation among the three pairs,
measured at both one and two grid steps. Each must reach 0.94. The check
allows brightness shifts and discounts isolated straight edges.
Repeated icons and deliberate architectural features can also match.
Weak texture, other angles, intermediate scales, partial occlusion and differences
in perspective can hide copies. Inspect the scene in motion and at
multiple zoom levels even when the scan passes.

Set `tiling` on the manifest for a whole-screen scan or on individual
regions at least 24 pixels per side. You can omit the reference when all
regions check static or moving patterns. With a reference, even a pattern
shared by both images can fail. Ghosting and popping checks still require
references for both frames.

Set `motionTiling` on the manifest or on a region to check for a repeating
layer hidden by stationary detail. This scan subtracts signed RGB detail
between successive actual captures before measuring repetition. Use both
checks together because purely static patterns disappear in the difference.
For each camera angle, record adjacent ticks and a few wider intervals.
Start a new sequence with `"cut": true` on its first frame. Within a
sequence, keep the resolution fixed. At least one pair must remain.

Set `motionMotifs` on the manifest or a region to check for three
copies of the same animation at irregular intervals. This finds effects
such as synchronized foam bursts against different areas of a rocky
bed. It applies the 25 × 25 motif check to signed RGB changes between
frames, preserving the difference between brightening and fading. A
`possible repeated moving motif` issue gives the previous frame in
`from`, the three boxes, transforms and pixel evidence from both frames.
Inspect `regions[].motionMotif.motif` for the match or `null`. Cuts reset
the comparison. Use a fixed camera where possible because moving
backgrounds can hide the effect. A shared flash or a deliberate animation
can also match.

Inspect `regions[].motionRepetition.from` for the earlier tick and
`motionRepetition.peak` for the repeated offset and affected box. The
offset describes the spacing of copies within the changed pixels. It does
not measure camera velocity. A moving sloped edge can produce periodic
stair steps. The motion scan discounts matches with over 80% of their
positive correlation in a single narrow band parallel to the offset
(at most 12 pixels wide). Check thin trails manually.

Inspect `regions[].repetition` for the displacement in pixels (`dx`, `dy`,
positive right and down). The scan looks for sharp peaks in RGB detail,
including diagonal offsets, then checks the original pixels at one and
two repeats. A score of 0.4 or higher on both flags possible tiling.
A null result means no strong candidate survived. The first pass uses up
to the centre 1024 × 1024 pixels for proposals and scores the whole region.
If that score is below the threshold, the scan checks overlapping windows
across the region at native resolution. The default size is 256 × 256. Inspect
`repetition.box` for the strongest tested area in absolute screenshot
coordinates `[left, top, width, height]`. Perspective, sparse details and
changing wave shapes can hide repeats. Review the sequence in motion and
use smaller boxes around suspect areas.

To inspect a large capture for widely spaced copies, set `tilingWindows`
on the manifest or a region. For example, this checks a pair of wide shots
for repeating waves in the image and in the changes between frames.

```json
{
  "version": 1,
  "tiling": true,
  "motionTiling": true,
  "tilingWindows": [256, 512, 1024],
  "frames": [
    {"frame": 39, "actual": "wide-39.png"},
    {"frame": 40, "actual": "wide-40.png"}
  ]
}
```

Choose increasing sizes from 128, 256, 512 and 1024 pixels. A regional
list replaces the manifest list. Each window must fit two repeats with
room to compare the copies. For a 151-pixel spacing, try 512. A small
window can isolate a patch of repeated grass surrounded by unrelated
detail. Larger windows cost more analysis time. The scan tries the
whole region first, then small grids, then each requested size until a match reaches
the threshold. A window that covers the entire region adds no work.
On a rectified plane, the sizes refer to pixels in the rectified grid.

### Find small checkerboard patches

A small alternating patch on a distant hillside can disappear when the
image is resized. Save lossless frames at native resolution. To scan a
ridge in a pair of 1920 × 1080 screenshots, save this as `ridge.json` and
run `cw visual ridge.json`.

```json
{
  "version": 1,
  "regions": [
    {"name": "ridge", "box": [128, 240, 1664, 352], "tiling": true, "motionTiling": true}
  ],
  "frames": [
    {"frame": 120, "actual": "ridge-120.png"},
    {"frame": 121, "actual": "ridge-121.png"}
  ]
}
```

When the whole-region correlation misses, the checker examines raw RGB
samples for alternating rows and columns. It tries integer spacings of
1 through 8 pixels. A match requires all 64 samples of an 8 × 8 grid to
alternate in one channel with a gap of at least 12 between the two sets.
Motion checks use signed channel changes so a static grid cancels out.

Look for `grid` on a tiling issue. It reports sample spacing in pixels
(`cell`), the matching channel and the minimum separation (`contrast`).
For this check a score of 1 means all 64 samples passed. The first three
evidence pixels show one phase, followed by a horizontal and a vertical
neighbour in the other phase. The box covers the sampled extent.
Use the hotspot to probe the surface. Intentional dithering can trigger
this check. Irregular or rotated checks can escape it. Review the same
area in motion and from a wider camera angle.

### Check tiling in perspective

For a flat surface viewed at an angle, add `tilingPlane` to a region
with `tiling`, `motionTiling` or both. Choose the four projected corners
of a rectangle on the surface. Use absolute screenshot pixels clockwise
from the far left, proceeding to far right, near right and near left.
Run `./cw visual plan.json` on a sequence from a fixed camera.

```json
{
  "version": 1,
  "regions": [{
    "name": "sea",
    "box": [0, 0, 1920, 1080],
    "tiling": true,
    "motionTiling": true,
    "tilingPlane": {
      "corners": [[501,650],[800,650],[634,1040],[26,1040]],
      "size": [450,380]
    }
  }],
  "frames": [{"frame":39,"actual":"39.png"},{"frame":40,"actual":"40.png"}]
}
```

Use a convex quadrilateral inside the region, with edges at least
12 pixels long and each opposite vertex at least 12 pixels from the
edge line. Set `size` to the scan width and height in pixels. Choose
24 to 1024 samples per axis, with spacing no finer than half a source
pixel on either bounding edge. Start near the average length of the
two corresponding edges.

The scan uses bilinear sampling to undo perspective before looking for
repeats. Only the two tiling checks use this grid. Add a separate
region without `tilingPlane` to keep the ordinary screen scan too.
In `repetition` and `motionRepetition.peak`, `dx`, `dy` and `plane.box`
refer to the straightened grid. The outer `box`, `points` and
`plane.polygon` locate the match in the original screenshot for
inspection. A steep angle can hide fine details and interpolation
can introduce artifacts. Check the original frames before editing art.
### Follow a surface through camera motion

Use `tilingPlane.tracked` when a camera moves over the ground or water.
Track the same four world positions in the same order through every
frame. Supply their projected pixel coordinates in each frame's `planes`
object under the region name. Keep the grid size fixed and omit
`tilingPlane.corners`. This example moves the patch 29 pixels right and
9 down between captures.

```json
{
  "version": 1,
  "regions": [{
    "name": "pool",
    "box": [0,0,340,200],
    "motionTiling": true,
    "tilingPlane": {"tracked": true, "size": [256,144]}
  }],
  "frames": [
    {"frame":12,"actual":"pan-12.png","planes":{"pool":[[12,16],[267,16],[267,159],[12,159]]}},
    {"frame":15,"actual":"pan-15.png","planes":{"pool":[[41,25],[296,25],[296,168],[41,168]]}}
  ]
}
```

Run `./cw visual plan.json`. Each frame is straightened with its own
projection before the motion scan subtracts the two images. The issue's
`evidence[].previousPoint` gives the matching pixel in the earlier frame,
where `previousRgb` is sampled. Use `plane.previousCorners` and
`plane.corners` to inspect alignment. A camera cut skips the comparison
across the cut. The next pair can still be checked.

Use `cw_camera3d_world_to_screen` to project fixed world positions.
Keep all four points inside the image and region throughout the sequence.
Footage with strong parallax or wave displacement may need a smaller
patch or a separate screen-space check.

To repeat the ocean check on a graphics host, build the native
`water_open_sea` sample and run `node tests/water-motion.mjs`. It captures
ticks 39–41 on GL and WebGPU from four cameras. The boat and wide views show the route. The fixed waterline camera can go underwater, while the fourth follows the swell 65 cm above the surface. The test
checks for frozen frames, tiling at 256, 512 and 1024 pixels, motifs at all four spacings, moving patterns and
seams at 1920 × 1080. The boat and wide views also check a patch of
sea in perspective and a tracked patch on the mean water plane.
See `sea.uv` in the sample's debug state for normalized corners. Review the
eight sequences with their plans and reports under `out/gate/water-motion/`.

## Compare build performance

On a graphics test host, measure the same scene in two build trees.
Use distinct directory names and keep the camera, replay, quality,
resolution and machine fixed. The example alternates two native builds
five times for each backend.

```sh
node tools/perf-frame.mjs --apps terrain_detail --hosts native --gpus gl,webgpu \
  --builds baseline,build --runs 5 --window 180 --gpu-timers --json perf.json
echo '{"p95":16.67,"p99":20}' > limits.json
./cw optimize perf.json --against baseline --limits limits.json
```

Each measured frame runs from its start to the next frame start.
For example, `--end 40 --window 24` measures frames 16 through 39.
Frame 40 closes the last interval. Choose a window from 1 to 2048 and
an end frame greater than the window. The Chromium player waits for the
profiler before starting the interval. It counts frames in the player loop
and includes GPU timestamps submitted during that interval even when the
readback finishes later.

The comparison rebuilds each summary row from its clean run, including
the app, host, backend, build and rounded timings. A changed row, a
short sample or inconsistent end frames return `INCOMPLETE_REPORT`.
Rerun older Chromium measurements that lack exact frame boundaries.
To exercise the collection and comparison together on a graphics test
host, build the native and cart versions of `water_open_sea` and run
`node tests/perf-frame.mjs`.

The comparison runs offline. It requires three or more complete rounds in
the same build order. It reports medians and the median of candidate
minus baseline for each pair. Negative deltas mean less time or fewer
draws or triangles. Each app, host and backend gets its own selection.
Among builds meeting every limit, the lowest median p95 wins, then p99,
then the baseline. Check the number of faster runs before acting on a
small difference. The command leaves the game and build settings unchanged.

The following limits are optional upper bounds on medians. Times use milliseconds
(`wall`, `p95`, `p99`, `gpu_ms`, `sim`, `update`, `render`, `present`).
Counts are `draws` and `tris`. Missing required metrics and incomplete
runs fail the comparison. If every build misses a budget in any case,
the command returns `PERFORMANCE_BUDGET` with per-build violations.

### Reject isolated stalls

### Check every run against a percentile budget

The `p95` and `p99` limits check the median across runs. One slow run
can pass both checks. Use `maxRunP95Ms` and `maxRunP99Ms` to require each
run to meet its own limit, including repeat runs of the reference build.

```sh
echo '{"maxRunP95Ms":16.7,"maxRunP99Ms":20}' > tails.json
./cw optimize timings.json --against build --target 780m --limits tails.json
```

Inspect `cases[].measurements[].stalls.worstRun.p95` and `.p99` for the
one-based run, frame ID and interval in milliseconds. Each percentile
uses the sorted interval at zero-based index `floor(q * count)`, with
`q` equal to 0.95 or 0.99. Ties use the first run and first occurrence
in that run. A window of 100 or fewer frames makes this p99 the maximum.
The check uses the original intervals before rounding and requires them
in every run. An interval equal to the limit passes.

Use ordered frame samples to catch a hitch even if median p95 passes.
Save these limits in `budgets.json` and pass `--limits budgets.json`
to `cw optimize` or set `limits` for each matrix entry.

```json
{"wall":16.7,"peakFrameMs":40,"maxConsecutiveOverBudget":2}
```

This rejects a build if any frame exceeds 40 ms or if three consecutive
frames exceed 16.7 ms in one run. The streak threshold uses the effective
`wall` limit, defaulting to the device budget or 16.7 ms without a target.
An interval exactly at the threshold ends the streak. Each run starts
with a fresh count.

In `cases[].measurements[].stalls`, `peak` gives the one-based run, frame
number and duration of the largest interval. `over` counts all missed
frames. `longest` gives the run, start, end and count of the longest
streak or null if every frame met budget. Only the measured window is
covered. Include the loading transition in that window to measure it.

The profiler saves `intervals` from native `perf samples` or Chromium
frame starts. The optimizer checks them against the recorded average,
percentiles and maximum. Older reports without samples still support
median limits. Rebuild the game with sample support and collect fresh
reports to enforce either stall limit.

### Check frame pacing across runs

Use `cw optimize --limits FILE` with ordered intervals. Each measurement's
`pacing` object includes evidence for these optional limits. Comparisons stay
within one scene, host and backend. A budget violation disqualifies the build.

| Limit | What it catches |
| --- | --- |
| `maxMissesPerFrame` | How many runs exceeded the wall budget at the same frame. Set to 1 to catch a repeat. |
| `maxExcessMs` | Largest sum of time above the wall budget in any single run. Fast frames give no credit. |
| `maxFrameSwingMs` | Largest absolute duration change between adjacent frames in a run. |
| `maxFrameRegressionMs` | Largest positive median of candidate minus reference durations, pairing the same frame and run number. |
| `maxBrowserGapMs` | Largest Chromium interval minus time inside the game call. Requires Chromium call timings. |

For example, this file allows one isolated miss per frame and 30 ms of
cumulative excess in a run.

```json
{"wall":16.7,"maxMissesPerFrame":1,"maxExcessMs":30,"maxFrameSwingMs":15,"maxFrameRegressionMs":4}
```

Inspect `misses` and `regressions` for the top five frames in each ranking.
`swing`, `excess` and browser `gap` identify the worst run. The wall budget
defaults to 16.7 ms and a hardware target can tighten it. Measure identical
binaries first to estimate timing noise before setting a regression threshold.

### Explain the slowest measured frame

With a matching engine and profiler, inspect the worst interval for each
build in the [comparison](#compare-build-performance).

```sh
./cw optimize timings.json --against baseline --visual views/visual.json > comparison.json
jq '.cases[] | .measurements[] | {build,peak:.stalls.peak}' comparison.json
```

`peak.explanation` includes [phase times and render work](debug-channel.md#inspect-one-completed-frame)
from that frame. Use `phase` and `suggestion` to choose a follow-up check.
`unmeasuredMs` is engine wall time outside the six phase marks. For
example, if rendering dominates, compare draw calls, triangles and
shadow work at the same tick. Use a GPU trace to separate GPU execution
from CPU submission.

Chromium selects the slowest browser interval. Its `host.callMs` measures
the synchronous game call and `host.betweenCallsMs` measures the gap until
the next call. The engine's own `engineMs` can differ because it samples
at a different point in that interval. The two clocks cover overlapping
work. Adding the two breakdowns would double count it. Earlier profiles
without a detail sample still report the peak frame and duration.

### Limit render target memory

Add `"peakTargetBytes": 134217728` to the same limits file to allow up
to 128 MiB for the largest pipeline attachment set. Each measurement's
`targetPeak` gives the run, frame and bytes of the largest peak across
all measured windows. A single violation can rule out a build. Use
[`pipeline memory`](rendering-3d.md#render-target-budgets) to inspect
the attachments. Other pipelines, model textures, buffers and driver
allocations can consume additional memory.

Run a game built with v0.231.0 or later to collect the peak. Every
interval in the window must have a corresponding rendered frame.
The optimizer rejects missing peaks when this limit is requested.

### Limit texture and geometry memory

Use `peakAssetBytes` for a ceiling on the combined payload of textures
and glTF geometry loaded through the resource system. Build the
[glTF example](repo:samples/gltf_scene/main.c) in each build tree.
This example allows 32 MiB after the initial loads.

```sh
node tools/perf-frame.mjs --apps gltf_scene --hosts native --gpus gl,webgpu \
  --builds baseline,build --runs 3 --window 24 --end 40 --json scene.json
echo '{"peakAssetBytes":33554432}' > memory.json
./cw optimize scene.json --against baseline --limits memory.json
```

Each measurement's `assetPeak` gives the run, frame, total `bytes` and
the `textures` and `geometry` portions on that frame. Even one frame over
budget rules out a build. The first occurrence wins ties. `perf N` reports
`asset_peak` over the last N completed intervals. If the peak is missing,
outside the window or inconsistent with the two portions, collect fresh
reports before applying this limit.

- Textures include the loader's upload estimates for standalone images and
  private glTF textures. Several models borrowing one external texture
  share its charge. A separate upload for a different sampler counts again.
- Geometry includes glTF vertex attributes, indices and generated LOD
  indices. Scene instances share the model's payload.
- The sample is taken at render end. Cached and deferred releases count
  until unload. A temporary allocation released before the sample can
  escape it. Procedural meshes, third-party GPU allocations, driver overhead
  and CPU staging buffers are outside this estimate. Check pipeline
  attachments separately with [`peakTargetBytes`](#limit-render-target-memory).

### Find the largest assets at a memory peak

Inspect `assetPeak.largest` from the comparison above. It gives the four
largest owners at the peak, sorted by descending bytes and then by UTF-8
path. Each entry splits its total into `textures` and `geometry`.
`ownerCount` includes all owners with positive charges. `otherBytes`
sums the owners outside the list. If the build exceeds the limit,
`bytesOver` gives the reduction needed at that frame.

```sh
./cw optimize scene.json --against baseline --limits memory.json > comparison.json
jq '.cases[] | .measurements[] | {build, assetPeak}' comparison.json
```

For example, a 24 MiB limit on a 29,087,528 byte scene means finding
3,921,704 bytes of savings. If `models/WaterBottle.glb` contributes
22,369,728 texture bytes and 168,354 geometry bytes, inspect its images
first. Simplifying that model's geometry alone cannot close the gap.
Rebuild and remeasure the whole window after changing its textures.

The owner list is a snapshot. A hot reload or unload leaves earlier
frames intact. Use `perf frame N` for one completed interval,
`perf peaks` for `metrics.asset_bytes.largest` since reset, or
`stalls.peak.explanation.assets` for the slowest interval in a comparison.
The slowest frame and the highest memory use may occur at different times.
Older reports without owner lists retain their byte totals.

### Check a hardware target

Use `cw capabilities` to read `optimize.targets`. Choose the machine
before collecting measurements. The target checks the renderer name
reported by the driver, independently of any test lane label. It also
requests the output size and preset. It cannot select a different GPU.

```sh
node tools/perf-frame.mjs --apps water_open_sea --hosts native --gpus gl,webgpu \
  --target rx7600 --builds baseline,build --runs 5 --window 300 --end 480 \
  --visual-dir views --match-state water.tick --json timings.json
./cw optimize timings.json --against baseline --target rx7600 \
  --visual views/visual.json --min-gain 5
```

| Target | Reported device | Output | Preset |
| --- | --- | --- | --- |
| `610m` | Radeon 610M | 1280 × 720 | High by default |
| `780m` | Radeon 780M | 1600 × 900 | High by default |
| `890m` | Radeon 890M | 1920 × 1080 | High by default |
| `rx7600` | Radeon RX 7600 | 1920 × 1080 | Ultra |
| `rx7600mxt` | Radeon RX 7600M XT | 1920 × 1080 | Ultra |
| `rx7900xtx` | Radeon RX 7900 XTX | 2560 × 1440 | Ultra |
| `steammachine` | AMD Steam Machine | 1920 × 1080 | Ultra |

On integrated GPUs, use `--quality verylow|low|medium|high|ultra` on
the profiler to choose a fixed preset. Each target caps the median
of run means and the median of run p95 times at 16.7 ms, except for the
610M where both caps are 33.3 ms. A limits file
can tighten either cap and add a p99 limit. For Chromium omit the visual
arguments and allow at least three warmup frames. Give shaders and
assets time to settle before drawing conclusions from a short run.

Each clean run records the renderer and final debug fields in `display`.
The viewport measures the output picture. Internal passes can use
different resolutions. The optimizer checks every run and any matched
capture against that case's display. `TARGET_MISMATCH` includes the
row, expected target, failed field and observed display. Collect fresh
reports for older runs missing these fields. Measurements with recorded
GPU errors, skipped draws or simulation mode fail even without a target.

### Choose one build across GPUs

Run the profiler command above on each device with its own `--target`.
Use identical native executables or carts and the same build directory
names. Transfer each report and its capture directory together. For
example, save this as `matrix.json` beside two directories named after
the targets.

```json
{
  "version": 1,
  "targets": [
    {"target":"780m","report":"780m/timings.json","visual":"780m/views/visual.json"},
    {"target":"rx7600","report":"rx7600/timings.json","visual":"rx7600/views/visual.json"}
  ]
}
```

```sh
./cw capabilities optimize
./cw optimize matrix.json --matrix --against baseline --min-gain 5
```

Each entry accepts an optional `limits` file. Paths resolve relative to
the matrix. Use two or more distinct targets. For timing alone, omit
`visual` and collect every report without `--visual-dir`. Match apps,
hosts, backends, frame windows, run counts, build order, capture frames
and state fields across targets. Each target checks its images against
its own reference at that device's resolution and quality. Screenshots must
match the output dimensions. Reference ticks and explicit `--match-state`
fields must agree across devices. Pick gameplay fields independent of
resolution and preset.

The profiler hashes each target executable or cart before launch, outside
the timed window. The matrix rejects missing hashes and reports
`BINARY_CHANGED` if the same app, host and build differ between runs or
machines. Keep external assets, drivers and settings recorded separately.
Use a separate matrix for each binary platform.

To require the same measurements everywhere, add a top-level
`"requiredEvidence": ["intervals","targetMemory","assetMemory","visual"]`
alongside `targets`. Omit this list for comparisons that only need
the timing summaries. Read `details.matrix.requiredEvidence` from
`cw capabilities optimize` for the available names.

| Name | Evidence checked for each build and case |
| --- | --- |
| `intervals` | Ordered frame durations matching the timing summary for every run |
| `peakDetail` | An explanation of the slowest frame from recorded phase timings |
| `targetMemory` | Peak render target bytes and frame within the measured window |
| `assetMemory` | Peak asset bytes with texture and geometry subtotals |
| `visual` | Screenshot and gameplay state comparisons at the device's resolution |

Read `evidence` for one row per target. Each row counts build and case
pairs. For two builds of one game on GL and WebGPU, `total` is four.
If `counts.assetMemory` is three, one pair lacks measurements. A measured
zero bytes counts. The two memory peaks can occur on different frames
and cover only the resources tracked by the engine.

When a required measurement is absent, `INCOMPLETE_REPORT` names
`matrixTarget` and the `first` affected app, host, backend and build.
Collect the measurements in `first.missing` and rerun the comparison.
The counts describe coverage. A measured build can still fail its
performance limits or visual checks.

Only builds that pass every case on every target qualify. For each build,
`candidates[].worst` identifies the case with the largest median p95
divided by the device frame budget. The smallest such ratio wins, with
ties favoring the baseline. A tighter limits file can exclude a build
without changing the denominator. Inspect `reports` for individual
measurements. If different machines require mutually exclusive choices,
`selected` is null and `PERFORMANCE_BUDGET` lists the violations by
build, device and case. Use `--min-gain` to avoid switching on timing noise.

### Require a visible match and a repeatable speedup

Use a new directory for visual evidence. For native runs, the profiler
can replay the last two ticks in separate processes after all timed
rounds. It saves full-resolution screenshots and debug state for each
build, app and backend. Screenshot readback stays outside the timers.

```sh
node tools/perf-frame.mjs --apps terrain_detail --hosts native --gpus gl,webgpu \
  --builds baseline,build --runs 5 --window 180 --visual-dir views --json perf.json
./cw optimize perf.json --against baseline --visual views/visual.json --min-gain 5
```

For a game with additional state to compare, include the fields by name.
For example, profile Open Sea and check its water simulation partway
through playback as well as on the last two frames.

```sh
node tools/perf-frame.mjs --apps water_open_sea --hosts native --gpus gl,webgpu \
  --builds baseline,build --runs 3 --end 40 --window 24 --visual-dir sea \
  --visual-at 12,24 --match-state water.tick --json sea.json
./cw optimize sea.json --against baseline --visual sea/visual.json
```

`--visual-at` adds increasing frame numbers to the last two frames.
`--match-state` adds comma-separated debug fields to the defaults
`cw.tick`, `cw.view`, `cw.quality`, `cw.quality_mode` and `cw.quality_rung`.
The optimizer compares each selected value exactly, including arrays.
Use deterministic fields available in every sampled frame. A mismatch
disqualifies that candidate even when the images match. Inspect
`visual.issues` for the frame, field and both values.

Reports recorded with `--visual-dir` require `--visual`. Keep each PNG
next to its `.png.json` state file. The report records separate SHA-256
hashes for both files for each build, app, host, backend and frame.
Older native reports with only PNG hashes still check the images.
A missing case or frame stops the comparison.
Keep builds and assets unchanged throughout profiling. Use deterministic
inputs, including any game-specific environment settings.

The generated manifest compares the full frame against the same tick of
the reference build. To check specific regions, add `regions`, `labels`
or `expectedLabels` to each case as in [the visual audit](#find-repeating-scenery).
Supplying regions replaces the default full-frame region. Include a
screen-sized box too if you want both. The same boxes apply to each build.

For existing reports or Chromium runs, supply a version 1 manifest with
one case per measured app, host and backend. Use paths relative to the
manifest. The example shows one case with an aligned player region and
a separate patch of water.

```json
{
  "version": 1,
  "cases": [{
    "app": "arena", "host": "native", "gpu": "gl",
    "regions": [
      {"name": "player", "box": [240, 110, 64, 96], "maxChanged": 0.03},
      {"name": "water", "box": [40, 250, 400, 96], "tiling": true, "motionTiling": true}
    ],
    "frames": [
      {"frame": 59, "shots": {"baseline": "a59.png", "build": "b59.png"}},
      {"frame": 60, "shots": {"baseline": "a60.png", "build": "b60.png"}}
    ]
  }]
}
```

`maxChanged` also works with `cw visual` and a reference. It limits the
fraction of pixels where any RGB channel differs by more than 16 out
of 255. Use a tight box around a required subject. This check detects
changes at a fixed location and does not identify objects. When providing
external shots, verify their origin yourself. The optimizer records their
hashes but cannot link them to earlier timings.

Inspect `cases[].measurements[].visual.issues` before accepting a change.
Builds with any visual issues are ineligible. Absolute checks such as
label contrast and repetition apply to the baseline too. If no build
qualifies with visual checks enabled, the command returns
`OPTIMIZATION_FAILED`. Verify gameplay separately.

The optional `--min-gain 5` keeps a qualifying baseline unless another
build lowers median p95 by at least 5% and achieves that reduction in a
strict majority of paired rounds. Set the percentage above zero and at
most 100. When the baseline itself fails a budget or visual check, the
optimizer still ranks eligible alternatives. Choose the percentage based on observed
run-to-run variation.

## Choose the next check

| Question | Check |
|---|---|
| Can an agent find a route without a recording? | Give [the explorer](repo:tools/explore.mjs) an input vocabulary and a numeric goal. See the four example plans in [Testing](guide:testing). |
| Does the same input work in a cart? | Use the Arena Game seeded pickup check or the [River Canyon](repo:samples/river_canyon/README.md) dive and snag checks in [Testing](guide:testing). |
| Is the player visible and the HUD readable? | Capture a rendered frame on the target backend. Check subject bounds, text contrast and texture repetition with [the visual audit](repo:tools/visual_audit.py). |
| Do peers recover from late input? | Compare rollback against local simulation in the [networking tests](guide:networking). |

CPU simulation skips rendering. Keep gameplay transitions in update code
so they also run when there is no render callback. Use rendered tests to
check pixels, graphics errors and presentation timing.
