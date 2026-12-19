# Source edit to verified first tick

We changed a starting position in C and Rust and checked the first tick in a
fresh process. Each run alternates launch order across 60 pairs after one
untimed pair. Times include rebuilding the changed code and startup. Each
process must also exit successfully. These measurements cover a tiny CPU
fixture without rendering. They cannot predict whole game builds or how
quickly an agent will solve a task.

| Run | Cartwheel median / p95 (ms) | Bevy median / p95 (ms) |
| --- | ---: | ---: |
| [First](measured.json) | 75.2 / 84.9 | 298.5 / 322.4 |
| [Repeat](isolated.json) | 73.6 / 80.7 | 291.3 / 311.5 |

Both ran on the same Linux x64 desktop with an AMD Ryzen AI 9 HX 370.
Local workflow tests were finishing during the first run. We waited for
those tests to exit before repeating. Neither run had exclusive CPU access.
A two-pair smoke test preceded the measurements.

The runner at commit `81fd8b8b` used Cartwheel SDK 0.242.0 with TinyCC
0.9.27 and Bevy 0.20.1 with incremental Cargo dev builds on Rust 1.100.0.
Use fresh output paths for each run. Keep dependency fetching outside
the measurement.

```sh
cargo fetch --locked --manifest-path tests/agent-bevy/Cargo.toml
node tools/agent-edit.mjs out/bevy-edit 60 --dev --tcc --bevy --sdk "$SDK"
node benchmarks/edit-0.242.0/check.mjs
```

The last command independently checks the two committed reports against
the fixture source hashes, lockfile, expected tick, launch order and timing
summaries. It also recomputes the paired bootstrap intervals.
