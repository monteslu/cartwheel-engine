# Warm gameplay edits in v0.241.0

On December 19, 2026 we timed 60 edits per pairing on an AMD Ryzen AI 9
HX 370 running Linux x64. Each edit moved the pickup game's starting X
coordinate by one unit. The player held right for one tick. The runner
verified frame number, position, countdown and score on every run.

## Fresh processes

Times below are milliseconds from the completed source write to the first
verified tick. Each pair used the same coordinate. After one unscored warmup
per engine, launch order alternated for 30 rounds in each direction.

| Peer and raw data | Cartwheel median / p95 | Peer median / p95 | Cartwheel total time ÷ peer total time (95% interval) |
| --- | ---: | ---: | ---: |
| [Godot 4.4](paired44.json) | 76.66 / 86.56 | 76.01 / 98.62 | 0.985 (0.956–1.013) |
| [Godot 4.8](paired48.json) | 78.77 / 83.98 | 168.68 / 195.74 | 0.464 (0.453–0.474) |
| [Three.js r187](pairedThree.json) | 77.12 / 87.26 | 50.86 / 61.23 | 1.522 (1.471–1.575) |

Cartwheel Engine and Godot 4.4 had similar first-tick times. Cartwheel
used about 54% less time than Godot 4.8 and 52% more than direct Three.js
on this edit. The intervals come from 10,000 bootstrap samples of whole
pairs within each launch order. They describe run variation on this
machine. They cannot explain the difference between Godot versions.

The [persistent Cartwheel driver](session.json) had a median of **33.59 ms**
and p95 of **35.43 ms**. That experiment kept Node running and started a
new native game process for each edit. There was no persistent peer in
that run.

## Scope

This is a CPU-only edit test. Cartwheel compiled C with TinyCC 0.9.27.
Godot loaded GDScript headlessly. Three.js created the scene in Node.js
24.16.0. Each process loaded its own test harness. The first tick avoids
both pickups, so differences in how the fixtures handle repeated contact
do not affect the expected result. The harness waited for clean shutdown
and reported exit times separately. For example, Godot 4.4 exited after a
median 1,124.89 ms, well after the first result was available.

No agent generated code during these runs. They measure neither full task
completion nor rendering, hot reload or token efficiency.

## Reproduce

Use [the v0.241.0 Linux x64 SDK](https://github.com/monteslu/cartwheel-engine/releases/tag/v0.241.0)
and set `SDK` to its extracted directory. Put TinyCC, Ninja, CMake and Node.js
on PATH. From the engine root, use revision
`d253c7797827cc4db94f02f68482b09ffea6f5d6` for Godot and the persistent
driver. Set `GODOT44` and `GODOT48` to the respective executables.

```sh
GODOT_BIN="$GODOT44" node tools/agent-edit.mjs out/paired44 60 --dev --tcc --sdk "$SDK"
GODOT_BIN="$GODOT48" node tools/agent-edit.mjs out/paired48 60 --dev --tcc --sdk "$SDK"
node tools/agent-edit.mjs out/session 60 --session --tcc --sdk "$SDK"
```

Use revision `422d95d4c8d4b38756aa43752340e1162d59d35f` for Three.js.
Point `THREE_JS_DIR` to the extracted `three@0.187.0` package.

```sh
node tools/agent-edit.mjs out/pairedThree 60 --three --dev --tcc --sdk "$SDK"
```

Each command needs a new output directory. Keep its `report.json` and logs.
Run `node benchmarks/edit-0.241.0/check.mjs` in the checkout containing
these reports to check source hashes, observations, launch order, timing
summaries and paired intervals offline.
