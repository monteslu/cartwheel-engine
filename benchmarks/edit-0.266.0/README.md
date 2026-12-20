# How long does one edit take?

We changed the pickup game's starting X position, held right for one tick
and checked the resulting frame, position, timer and score. Each row shows
60 edits after one warmup on Linux x64 with a Ryzen AI 9 HX 370, Node
24.16.0 and TinyCC 0.9.27. Times are milliseconds to the first verified
simulation tick. Setup and rendering are outside this measurement.

| Report | Cartwheel Engine median | p95 | Max | Under 100 ms | Peer median | Peer p95 |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| [SDK, fresh](paired44.json) | 79.37 | 89.88 | 91.33 | 60/60 | Godot 4.4 at 79.18 | 101.82 |
| [SDK, fresh](pairedThree.json) | 81.47 | 89.05 | 94.84 | 60/60 | Three.js r187 at 52.85 | 65.65 |
| [Source, fresh](source44.json) | 92.01 | 99.25 | 103.90 | 57/60 | Godot 4.4 at 76.11 | 89.32 |
| [SDK, persistent](session.json) | 33.77 | 36.58 | 39.21 | 60/60 | — | — |
| [Source, persistent](sourceSession.json) | 48.37 | 51.24 | 51.97 | 60/60 | — | — |

Fresh pairs alternate launch order. The SDK to Godot first-tick ratio
had a 95% bootstrap interval of 0.9362–1.0003, so this run establishes
no clear winner. Direct Three.js in Node was faster on this fixture.
Process shutdown is measured separately in the fresh reports.
Persistent sessions keep the Cartwheel driver open. The SDK and checkout
runs took place separately, so load can affect differences between rows.
These timings say nothing about frame rate or time to finish a game feature.

## Reproduce

Use a clean v0.266.0 checkout with dependencies installed and the matching
[Linux x64 SDK](https://github.com/monteslu/cartwheel-engine/releases/tag/v0.266.0)
extracted. Set SDK to the extracted directory and GODOT_BIN to the official
Godot 4.4 stable executable. Put tcc on PATH and install three 0.187.0
in the [Three.js fixture location](../../docs/guides/testing.md#compare-direct-threejs).
Use new output directories each time.

```sh
unset DISPLAY WAYLAND_DISPLAY XAUTHORITY
node tools/agent-edit.mjs out/source44 60 --dev --tcc
node tools/agent-edit.mjs out/sourceSession 60 --session --tcc
node tools/agent-edit.mjs out/paired44 60 --dev --tcc --sdk "$SDK"
node tools/agent-edit.mjs out/pairedThree 60 --dev --tcc --sdk "$SDK" --three
node tools/agent-edit.mjs out/session 60 --session --tcc --sdk "$SDK"
```

From the repository root containing these reports, run
`node benchmarks/edit-0.266.0/check.mjs` to verify the recorded edits,
tick results, timing summaries and paired intervals without rebuilding.
