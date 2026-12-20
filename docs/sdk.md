# Prebuilt engine SDKs

Every release (`v*` tag) attaches one SDK per target, built by
`.github/workflows/sdk.yml`. A game builds against the SDK for its engine
version and compiles only its own code: the engine, three.c, Box2D, Box3D,
the audio codecs, SDL2 and the rest come prebuilt.

| SDK | Built on | Contents beyond the static libraries |
|---|---|---|
| `cartwheel-sdk-<v>-linux-x64` | Ubuntu x64, clang + lld against the Debian bullseye sysroot | `bin/cwpack`, `bin/cwfit`, `bin/cwpreview`, native-dawn (`libwebgpu_dawn.so`) |
| `cartwheel-sdk-<v>-linux-arm64` | Ubuntu arm64, the same toolchain built for arm64 hosts | `bin/cwpack`, `bin/cwfit`, `bin/cwpreview`, native-dawn |
| `cartwheel-sdk-<v>-windows-x64` | Ubuntu x64, llvm-mingw (UCRT) | `bin/cwpack.exe`, `bin/cwfit.exe`, `bin/cwpreview.exe`, native-dawn (`webgpu_dawn.dll`, `dxcompiler.dll`, `dxil.dll`), ANGLE (D3D11) |
| `cartwheel-sdk-<v>-macos-arm64` | macOS arm64, Xcode's clang | `bin/cwpack`, `bin/cwfit`, `bin/cwpreview`, native-dawn (`libwebgpu_dawn.dylib`), ANGLE (Metal) |
| `cartwheel-sdk-<v>-macos-x64` | macOS x64 (Intel), Xcode's clang | `bin/cwpack`, `bin/cwfit`, `bin/cwpreview`, native-dawn (`libwebgpu_dawn.dylib`), ANGLE (Metal) |
| `cartwheel-sdk-<v>-android-arm64` | Ubuntu x64, Android NDK 27.2 (API 24) | native-dawn (`libwebgpu_dawn.so`), SDL2's Java activity |
| `cartwheel-sdk-<v>-cart-wgpu` | Ubuntu x64, wasi-sdk (wasm32-wasip1-threads) | carts (the dual GL + WebGPU cart): the emdawnwebgpu port, wasmcart-pack and the import checker |

The native SDKs come as Release builds and, with `-debug` in the name, Debug
builds. Each tarball has a `.sha256` beside it: thirteen SDKs, 26 files per
release. There is one cart SDK: a game ships one cart, the dual one, which
runs with WebGPU on WebGPU hosts and with GL on GL hosts (releases up to
v0.18.0 also carried an older `cart` SDK).

Inside each SDK:

- `lib/`: the static libraries; `lib/cmake/cartwheel/`: the CMake package
  (`find_package(cartwheel CONFIG)`), with every library as an imported target
  under the name the engine's own build uses.
- `include/`, `deps/*/include`: the headers those targets expose.
- `cmake/`: `cw_add_app` and its helpers (the same files the engine builds
  with), and the target's toolchain file (`cmake/export/<target>.cmake`, or
  `cmake/cart.cmake`).
- `tools/`: in desktop SDKs `cwexport` (packaging), `programs.mjs`, `run-cart.mjs`,
  `check-text.mjs` (the text size check over a game's screens, guide: testing) and
  three.c's generator (`deps/three.c/tools`) for program tables; in cart SDKs
  the import checker and asset stager the cart link runs; in both,
  `check-art.mjs` (a built cart's title and launcher art against wasmcart's
  SPEC).
- `scripts/fetch-deps.sh` and `scripts/deps.lock`: fetch the pinned toolchain
  into the SDK (`--only export/llvm-mingw,export/sysroot-linux-x64`, or
  `--only wasi-sdk,binaryen` for carts).
- `manifest.json`: the engine version and commit, the build type, the pinned
  toolchain (llvm-mingw, sysroot, NDK, Xcode or wasi-sdk), the compiler, the
  dependency revisions, native-dawn's and ANGLE's versions, the libraries and
  `runtime`: the shared libraries a game runs with, which exports copy beside
  the executable.

The release page includes the matching section of the tagged changelog
when present, followed by GitHub's generated notes. Put the version and date
in the changelog before tagging so changes pushed directly to main are visible.

Release builders use GNU tar and gzip on Linux. On macOS the archive
writer uses the Python 3 standard library. Both preserve executable bits
and links and fix entry times and owners. Run `python3 tests/sdk-archive.py`
from the source checkout to check the macOS writer on either platform.

## Development hosts

A game is developed (built natively, run, built as a cart and checked) on
each of these, with the SDKs of one release and the toolchains their
`scripts/fetch-deps.sh` fetches, every one pinned by sha256 in
`scripts/deps.lock`:

| Host | Native SDK | Native compiler | Cart toolchain |
|---|---|---|---|
| Linux x64 | `linux-x64` | the system's C compiler | wasi-sdk 33 and Binaryen 123, x86_64 Linux builds |
| Linux arm64 | `linux-arm64` | the system's C compiler | the same, arm64 Linux builds |
| macOS arm64 (Apple silicon) | `macos-arm64` | Xcode's clang | the same, arm64 macOS builds |
| macOS x64 (Intel) | `macos-x64` | Xcode's clang | the same, x86_64 macOS builds |
| Windows x64 (10 or later) | `windows-x64` | llvm-mingw (UCRT), the Windows build of the release the SDK was built with (`--only export/llvm-mingw`), through `cmake/export/windows-x64.cmake` | the same, x86_64 Windows builds |

On Windows the scripts run in Git Bash (Git for Windows). The Windows SDK's
libraries are built by llvm-mingw's clang against libc++ and mingw-w64's UCRT
runtime, so only that toolchain links them: MSVC's C++ library and its
name mangling are a different ABI. Each NAME@<os>-<arch> line in the lock
(`wasi-sdk@windows-x86_64`, `export/llvm-mingw@windows-x86_64`, ...) replaces
NAME on that kind of host.

The cart SDK's libraries are ThinLTO bitcode from one clang; every host's
wasi-sdk is the same release (the same clang commit), so each reads it. The
same game builds the same `.wasc`, byte for byte, on every host and in any
directory: a cart's link drops the producers section (wasi-sdk's Windows build
names its clang `22.1.0`, the others `22.1.0-wasi-sdk`) and ThinLTO's
`.llvm.<module hash>` name suffixes (the hash covers each source file's
absolute path) from the module (`tools/wasm-normalize.mjs`), and every entry of
the archive gets one fixed time and mode (`tools/lib/wasc-normalize.mjs`).
The archive's entries are deflated by Node's zlib, so the same Node release
gives the same bytes. The release workflow builds a sample with art on each host from
that release's SDKs, runs it headless, and fails when the hosts' carts differ
(`scripts/sdk-host-check.sh`, `.github/workflows/sdk.yml` jobs `hosts` and
`hosts-agree`).

## Match an SDK to the source

Use the release tag in the [engine releases](https://github.com/monteslu/cartwheel-engine/releases)
and verify the archive against its companion checksum before unpacking.
For example, to fetch the Linux x64 release build with the GitHub CLI on Linux:

```sh
version=0.279.0
archive="cartwheel-sdk-$version-linux-x64.tar.gz"
gh release download "v$version" --repo monteslu/cartwheel-engine --pattern "$archive" --pattern "$archive.sha256"
sha256sum -c "$archive.sha256"
```

Check the commit in `manifest.json` when reproducing a problem from an
installed SDK. Use the matching engine tag for source-only tools such as the editor. Desktop SDKs include the playtest explorer.
See [Playtesting and replay](guide:playtesting) for a native example.

## Versions

An engine release's SDKs never change once published: the release workflow
refuses to upload an SDK the release already has, so a fix is a new version
(a new tag), never a replaced file. A game pins a version and each SDK's
sha256 (cartwheel-examples' `scripts/deps.lock` does), and builds the same
forever. Each SDK's `manifest.json` names the engine commit it was built
from.

Unpack a new SDK into a fresh directory (remove the old one first), as
cartwheel-examples' `scripts/fetch-deps.sh` does. The package then re-runs
the game's configure and, since the SDK's identity is in every compile line,
recompiles every object built against the old one, even though the archive
keeps file times older than those objects. Games on SDKs up to v0.18.0 need a
clean build after an SDK bump.

## Create a game with a desktop SDK

From v0.259.1, start with the SDK for your [development host](#development-hosts).
You need Node.js 24, CMake 3.20 or newer, Ninja and a native C and C++
compiler. Use Git Bash on Windows and Terminal on macOS or Linux. Run
these commands in a writable folder with a fresh `cw-sdk` directory
containing the unpacked SDK. Check that `cw-sdk/manifest.json` is there.

- **Windows x64** uses LLVM-MinGW. Fetch it once with
  `bash cw-sdk/scripts/fetch-deps.sh --only export/llvm-mingw`.
- **macOS on Apple silicon or Intel** uses the Xcode command line tools.
  Run `xcode-select --install` if needed.
- **Linux x64 or ARM64** uses the system compiler. For example, install
  `build-essential` on Ubuntu.

```sh
SDK="$PWD/cw-sdk"
node "$SDK/tools/cw.mjs" capabilities new
node "$SDK/tools/cw.mjs" new launch-pad --template platformer_3d
cd launch-pad
node "$SDK/tools/cw.mjs" test
```

Read `last.state` in the JSON result. The player jumps once and collects
at least one gem in 300 ticks. Edit `src/main.c` or `main.cwscene`, then
repeat the test. Run the binary named by `game_exe` in `project.cwproj`
to play. Use `empty_2d`, `empty_3d` or `platformer_2d` for other starters.
A new project includes a [replay plan](guide:playtesting#create-and-verify-a-project)
and keeps the engine libraries prebuilt. The first build configures Ninja
in `.cwbuild/sdk-<target>`. Source builds use `.cwbuild/native`.
Keep the SDK outside the project. Build only trusted projects.

From v0.274.0, new projects also include an editable
[search plan](guide:playtesting#search-a-new-project). From `launch-pad`,
run the following to discover a route and replay the reduced inputs.

```sh
node "$SDK/tools/cw.mjs" explore explore.json --objective "jump and land" --diagnose --minimize --out out/landing
node "$SDK/tools/cw.mjs" replay out/landing/replay
```

### Package the game as a cartridge

Unpack the matching `cart-wgpu` SDK beside `cw-sdk` in a directory called
`cart-wgpu`. To use another path, set `CW_SDK_CART_WGPU` to that SDK's
absolute path. From the game directory above, run the following.

```sh
export CW_SDK_CART_WGPU="$PWD/../cart-wgpu"
bash "$CW_SDK_CART_WGPU/scripts/fetch-deps.sh" --only wasi-sdk,binaryen
node "$SDK/tools/cw.mjs" package --preset cart --version 1.0.0 --out out/cart
node "$SDK/tools/cw.mjs" verify out/cart
node "$SDK/tools/cw.mjs" publish out/cart --repo example/launch-pad --tag v1.0.0 --dry-run
```

The cartridge is in `out/cart/packages/cart/`. Use a new output directory
on each run. The dry run lists the files and hashes without contacting
GitHub. To publish, follow the [release steps](guide:playtesting#package-and-check-a-build).

`verify --all` repeats each project playtest, audits the assets and
validates every configured export. `package --all` builds those exports.
Install the [export tools](guide:export) for each preset first.
The macOS export creates an Apple silicon bundle, including when developing
on an Intel Mac. Supply the macOS ARM64 SDK for that preset. Web page
export requires the engine source checkout.

## Building a game against an SDK

```cmake
cmake_minimum_required(VERSION 3.20)
project(mygame C CXX)
find_package(cartwheel REQUIRED CONFIG)
cw_add_app(mygame SOURCES main.c PACK ${CMAKE_CURRENT_SOURCE_DIR}/assets/roots.txt)
```

```sh
# this machine (Linux x64 here; on Windows in Git Bash add -DCMAKE_TOOLCHAIN_FILE=<sdk>/windows-x64/cmake/export/windows-x64.cmake)
cmake -S . -B build/native -G Ninja -DCMAKE_BUILD_TYPE=Release -Dcartwheel_DIR=<sdk>/linux-x64/lib/cmake/cartwheel
# any target with its toolchain (here Windows from Linux; CW_EXPORT_DEPS: where llvm-mingw is)
cmake -S . -B build/windows-x64 -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_TOOLCHAIN_FILE=<sdk>/windows-x64/cmake/export/windows-x64.cmake \
  -Dcartwheel_DIR=<sdk>/windows-x64/lib/cmake/cartwheel \
  -DCW_CWPACK=<sdk>/linux-x64/bin/cwpack -DCW_EXPORT_DEPS=<sdk>/linux-x64/deps/export
# carts (wasi-sdk fetched into the cart SDK)
cmake -S . -B build/cart-wgpu -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_TOOLCHAIN_FILE=<sdk>/cart-wgpu/cmake/cart.cmake \
  -Dcartwheel_DIR=<sdk>/cart-wgpu/lib/cmake/cartwheel -DCW_CWPACK=<sdk>/linux-x64/bin/cwpack
```

Cart SDKs carry the libraries twice: ThinLTO bitcode (`lib/`, for release
carts: whole-program inlining, then wasm-opt) and plain objects
(`lib/nolto/`). `-DCW_CART_DEV=ON` links dev carts from the second, with no
ThinLTO and no wasm-opt: a games-only cart builds in seconds instead of a
minute, with the same simulation (BikeMesa's and Pugball's replays give the
same state hashes as release carts); release builds leave it off.

The package checks what it can: the build must target the SDK's system, a
cart SDK's libraries (ThinLTO bitcode) need the exact clang that wrote them
(the pinned wasi-sdk), and flags that would break the cross-platform
determinism contract (`-ffast-math`, `-Ofast`, `-ffp-contract=fast` or `on`,
the unsafe-math family) are an error. The determinism flags
(`-ffp-contract=off -fno-fast-math`) apply to every target in the directory
that finds the package.

In an export build (a toolchain file) each app gets the shared libraries it
runs with copied beside it, and an rpath of `$ORIGIN` (Linux) or
`@executable_path/../Frameworks` and `@executable_path` (macOS), so the build
tree's binaries run as shipped.

## Run a spatial relay

Every SDK includes the relay and its load tests. Use Node 24 on the
development host. The first command checks a temporary loopback relay
and exits. The second serves a local room until you stop it.

```sh
node "$SDK/tools/bench-world.mjs" 64 4 --compact --delta --recover
node "$SDK/tools/cwrelay.mjs" --world --delta --slots 64
```

Connect to `ws://127.0.0.1:47731/arena?batch=2` and call
`cw_net_world_unpack` on each message. The sample uses plain WebSockets
and trusts client updates. Keep it on a trusted network.

Desktop SDKs include [`cw netbench`](guides/networking.md#run-multiplayer-checks-from-a-plan).
Run `"$SDK/cw" capabilities netbench` for the plan schema, or
`"$SDK/cw" netbench netbench.json --out out/network` to save measurements.

Run `node "$SDK/tools/bench-arena.mjs" 32 24` to
[check the pickup race](guides/networking.md#check-movement-and-scoring-under-load).
After each move the driver verifies positions, scores and visible neighbors.
Add [performance limits](guides/networking.md#limit-pickup-race-costs) to
check simulation cost, acknowledgement time and relay memory in CI.

Measure [authoritative input under sustained load](guides/networking.md#measure-authoritative-input-under-sustained-load)
with `node "$SDK/tools/bench-authority.mjs" 128 180 --compact --rate 30`.
The benchmark starts its own local relay and checks every accepted update.
Add `--workers 4` to [split the clients across threads](guides/networking.md#split-simulated-clients-across-threads)
in the same room.

Use [regional deployment](guides/networking.md#deploy-and-select-a-regional-relay)
with `tools/relay-select.mjs` and the optional Linux user service in
`deploy/cartwheel-relay@.service`.

## Preview a packed model

Desktop builds starting with v0.183.0 include `bin/cwpreview`. Use
[`--turntable`](guides/resources.md#inspect-a-model-from-every-side) to
render the packed model on GL or WebGPU with the SDK's bundled runtime.
Starting with v0.192.0, add `--limits limits.json` to enforce preview
budgets. Compare `turntable.ktx2Target` and `turntable.load.resourceBytes`
when checking texture costs across devices.

## Fit a ragdoll in a desktop SDK

Desktop packages starting with v0.182.0 include the native fitter.
For v0.181.0 and earlier, use the [source checkout](guides/animation.md#fit-capsules-from-a-skinned-model)
for this command. From a game directory with `SDK` set to the installed
desktop package, pass the packed resource path from your manifest.

```sh
node "$SDK/tools/cw.mjs" assets roots.txt --ragdoll models/Hero.glb --parts 8 --out out/hero-fit
```

The result includes a capsule preview, a JSON report and an editable
`ragdoll.h`. Keep the SDK's runtime libraries in their original directories.

## Import scan meshes

Starting with v0.189.0, run `"$SDK/cw" scan model.ply --out out/model`
with a desktop SDK. [Prepare a PLY surface](guides/resources.md#import-a-reconstructed-scan)
and check its orientation and scale in a turntable preview. The optional
WebTransport experiment runs from a source checkout.

## Verify asset sources and inspect screen regions

Starting with v0.188.0, desktop SDKs can
[check reviewed asset records](guides/resources.md#track-asset-sources-and-licenses)
with `"$SDK/cw" assets roots.txt --provenance provenance.json`.
Use [hotspots and probe](guides/playtesting.md#rank-visible-meshes-by-screen-work)
to compare concentrated overdraw and local light counts across a capture.

## Trace a missed action

Desktop SDKs from v0.221.0 include [frame explanations](guides/playtesting.md#follow-input-through-one-frame).
Run `cw why RUN FRAME` to see the recorded device events, bindings and UI
responses alongside gameplay decisions. Use `--against OTHER_RUN` to see
where two recordings differ on that frame.

## Check earlier winning routes

Desktop SDKs from v0.220.0 can [validate replay plans](guides/playtesting.md#validate-a-replay-plan)
with `cw validate` before configuring the game build.

Desktop SDKs from v0.219.0 can [remove unused material resources](guides/resources.md#remove-unused-material-resources)
and [compare all 12 model views](guides/resources.md#inspect-a-model-from-every-side)
with `cw assets --turntable MODEL --against DIR`.

Desktop SDKs from v0.218.0 can [find repeated scenery](guides/playtesting.md#find-repeating-scenery)
with `cw visual` and [reduce rotation keys](guides/resources.md#reduce-linear-keyframes)
when packing glTF animations.

Desktop SDKs from v0.217.0 include [multiplayer input search](guides/networking.md#search-alternative-multiplayer-inputs)
and replay branching. Use `cw netsearch` with a native game that supports
the replay debug commands.

Desktop SDKs from v0.216.0 include [rollback diagnostics](guides/networking.md#find-the-first-rollback-difference)
and [offline multiplayer replay](guides/networking.md#replay-a-multiplayer-session-offline).
Use `cw desync` and `cw netreplay` on traces from the matching engine.

Desktop SDKs from v0.215.0 can [audit animation clips](guides/resources.md#inspect-animation-clips),
reduce linear keyframes and [check skin weights](guides/resources.md#check-and-reduce-skin-weights)
using the bundled `cw assets` and `cwpack`.

Desktop SDKs from v0.214.0 can [replay baseline inputs](guides/playtesting.md#replay-baseline-inputs-during-a-search)
on the current build during a seeded search. Run
`"$SDK/cw" explore search.json --against before/report.json --replay-baseline`.
Check `comparison.replays.lost` even when the planner found an alternative.

## Inspect visual defects

Desktop SDKs from v0.213.0 can [locate texture seams](guides/playtesting.md#locate-texture-seams)
and [report scene pixels](guides/playtesting.md#trace-a-visual-issue-to-scene-pixels)
with `"$SDK/cw" visual manifest.json`. The audit works offline with existing
screenshots or scene captures.

## Check hardware targets and frame timing

Desktop SDKs from v0.212.0 include
[`cw timing`](guides/profiling.md#explain-a-slow-frame).
Run `"$SDK/cw" timing trace.json worst` to analyze an existing {{name}}
profile trace offline. Use a build with the profiler enabled to record it.

Starting with v0.187.0, desktop SDKs support
[`cw optimize --target`](guides/playtesting.md#check-a-hardware-target).
Collect the measurements with `tools/perf-frame.mjs` in the matching
source checkout. Refresh the web host when rebuilding browser profiles
to pick up the fix for unused WebGPU timestamp indices.

With v0.231.0, [choose a build across GPUs](guides/playtesting.md#choose-one-build-across-gpus)
with `"$SDK/cw" optimize matrix.json --matrix --against baseline`. Rebuild
the game before collecting render target peaks and use the matching
profiler for binary hashes and ordered frame times.

Starting with v0.186.0 send [`perf samples 300`](guides/debug-channel.md#record-frame-intervals)
to a running debug build to record 300 consecutive frame intervals.
The [extended benchmark](guides/testing.md#run-the-extended-agent-benchmark)
and its example projects run from the matching source checkout.

## Inspect camera obstruction in an SDK game

Starting with v0.185.0 use `"$SDK/cw" capture PLAN --post PATH --gpu both --occluder NODE --views occluder_off --out out/sight`.
Choose the scene path of an opaque foreground mesh for `NODE`. Compare
[the two object masks](guides/playtesting.md#measure-camera-obstruction)
with `"$SDK/cw" visual MANIFEST`.

## Inspect bloom in an SDK game

Use `"$SDK/cw" capture PLAN --post PATH --gpu both --views bloom_off --out out/glow`
with an active bloom pass. [Check the displayed image](guides/playtesting.md#measure-bloom-spread-and-lost-detail)
with `"$SDK/cw" visual MANIFEST` on the captured machine or offline.

## Inspect shadows in an SDK game

Starting with v0.184.0, desktop SDKs can capture one mesh with its shadow
casting disabled and compare the result against normal rendering.
Use [shadow contact checks](guides/playtesting.md#check-shadow-contact)
to test a gap on a receiver or [measure unexpected self-shadowing](guides/playtesting.md#detect-unexpected-self-shadowing)
on a flat mesh. The examples use the engine checkout’s GI room. Substitute
your game plan, post-process path, mesh and receiver when using the SDK.

## Playtest an SDK game

Desktop SDKs starting with v0.159.1 include `cw`. Set `SDK` to the absolute path
of the unpacked native SDK and use Node.js 24. From the game directory,
configure CMake as above and replace `mygame` with your `cw_add_app` target.

```sh
"$SDK/cw" capabilities
"$SDK/cw" docs cw_node_new
echo '{"version":1,"app":"mygame","frames":30,"assertions":[{"frame":30,"field":"cw.tick","equals":30}]}' > smoke.json
"$SDK/cw" test smoke.json
```

Linux SDKs from v0.165.0 include the prebuilt `bin/cwhot` host. Configure
with Ninja on the matching Linux architecture. For a game without plugins,
run these commands from the same directory as the smoke test.

```sh
"$SDK/cw" dev smoke.json --out out/first-edit
"$SDK/cw" verify out/first-edit
```

The first command builds a gameplay module and any changed packed assets.
The second builds the executable and checks the recording against it.
Use the same SDK for CMake configuration and playback. Keep the CLI open
with `dev smoke.json --stdio` for repeated edits, or pass `--dev` to
`explore` and `retest`. Linux x64 supports `--tcc` for gameplay C when
TinyCC is on PATH. Use `test` for plugins or other desktop SDKs.

In Linux SDKs from v0.224.0, run
`"$SDK/cw" explore PLAN --timeline --jobs 4 --attempts 100` to
[try actions in parallel](guides/playtesting.md#try-actions-in-parallel).
For plans with a seed list the workers split the seeds.
Use [`explore PLAN --validate`](guides/playtesting.md#check-a-search-before-building)
to check timing before running. Add [`--diagnose --minimize`](guides/playtesting.md#diagnose-a-search-in-one-command)
to a search to explain missed goals.

In desktop SDKs from v0.222.0, add
`--diagnose --minimize` to a native test to
[inspect and reduce its first failure](guides/playtesting.md#diagnose-and-reduce-a-test-failure)
without rebuilding the game. From v0.225.0, add
[`--repair-input --by-control`](guides/playtesting.md#find-a-passing-input-change)
to `test PLAN --cases FILE` to isolate a passing change in the controls.
Use [world size limits](guides/playtesting.md#check-mesh-scale) on an
`object_id` capture to flag rigid meshes imported at the wrong scale.

Use `"$SDK/cw" diagnose FAILED_RUN --offline --against PASSING_RUN` to
compare saved inputs, decisions and game state across builds. Omit
`--against PASSING_RUN` to inspect the failure alone. Desktop SDKs can
also read source-project recordings with `inspect` and `drift`.
Use [`"$SDK/cw" stance RUN CONFIG`](guides/animation.md#measure-foot-sliding-in-a-recording)
to check planted feet from a recording and a JSON travel budget.
On Linux, use `"$SDK/cw" retest FAILED_RUN --build-dir build/native --dev`
to test a repair against your own configured Ninja build.

Pass the returned `dir` to `"$SDK/cw" replay DIR`. Use
`"$SDK/cw" drift DIR LEFT RIGHT` to compare two recorded numeric fields.
Replace `LEFT` and `RIGHT` with their debug names. The CLI defaults to
`build/native` and writes recordings under `out/playtests` in the current
directory. To check a recorded failure from another workspace after a fix,
run `"$SDK/cw" retest FAILED_RUN --build-dir build/native`. The CLI rebuilds
the same target using this CMake tree and runs the original checks twice
if the first pass succeeds. For other layouts, set `build` and optionally `exe` relative to
the plan. Use `"$SDK/cw" test smoke.json --cases cases.json --jobs 2` for a batch,
where `cases.json` contains overrides such as `[{}, {"seed": 2}]`.
Pass the returned directory to `verify` for exact trace comparison or
`retest` to check failed scenarios and guard passing ones.
Starting with v0.194.0, add `--decisions` to `verify`, `replay` or `retest`
to [check recorded decisions](guide:playtesting#verify-recorded-decisions).
Keep `decisions.jsonl` with long recordings when copying them between machines.
From v0.195.0, use `"$SDK/cw" check RUN RULES.json` to
[try new checks offline](guide:playtesting#check-a-recording-against-new-rules).
Use [balance stages](guide:playtesting#find-where-players-drop-out) to follow
the same objectives across many recorded seeds.
With v0.162.0 or later, use `"$SDK/cw" explore search.json` to
[find an ordered sequence](guide:playtesting#search-for-an-ordered-sequence)
in the built game. Starting with v0.193.0, inspect `attempts[].goalGaps`
for [multi-field goals](guide:playtesting#compare-several-goal-fields).
Use `partial.progress` and the saved replay to
[inspect a missed stage](guide:playtesting#inspect-a-missed-stage).
Run `node "$SDK/tools/verify-exploration.mjs" DIR` on
a GL and WebGPU test host with the returned search directory and the
same executable and assets. It compares gameplay fields on every frame.
With v0.163.0 or later, save a compressed baseline with
`"$SDK/cw" balance study.json --traces --out out/before`. After rebuilding,
run `"$SDK/cw" balance study.json --against out/before/balance.json --strict`
to [check for gameplay changes across seeds](guide:playtesting#find-the-first-changed-frame-across-seeds).
Pass the first changed recording to `"$SDK/cw" retest` after a fix.
On Windows use Git Bash or `node "$SDK/tools/cw.mjs"`.
For SDKs through v0.258.0, use the engine source tree for `cw new`,
`cw package`, `cw publish`, `cw verify --all` and plans with a `project`
field. Live editing through `cw dev` requires Linux.

## Packaging

`node <host sdk>/tools/cwexport.mjs --project <dir> --preset <name>` exports a
project as the engine's own tree does (docs/export.md), with each target's
SDK found beside the host's (`<dir>/linux-x64`, `<dir>/windows-x64`, ...;
`CW_SDK_WINDOWS_X64=<dir>` and so on name others). `--build <dir>` packages
from a tree already configured and built for that platform.

## What an SDK does not carry

- The editor and its plugins' project editors (`<app>_editor`), the hot-reload
  host on platforms other than Linux, and three.c's runtime program builder.
  Use a source checkout for the editor and runtime program builder.
- The web export's player (wasmcart's web host): the web export runs from the
  engine's checkout.
