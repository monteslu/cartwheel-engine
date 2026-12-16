# Playtesting and replay

A player presses jump and nothing happens. Did the input reach the game?
Did the player leave the ground a tick too early? Start by finding the first
tick where the observed outcome changes. This walkthrough uses Platformer3D
and a recording with a ground jump at tick 168.

## Build a native test game

Use the [Linux development requirements](guide:getting-started) and Node.js
24. Run these commands from the engine checkout. The trace, replay reduction
and live editing tools here are in the source repository.

```sh
scripts/fetch-deps.sh
cmake -S . -B build/native -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C build/native platformer3d
mkdir -p out/jump
```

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
